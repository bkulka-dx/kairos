// What the Confluence connector's tools returned, captured from tool results so the model's answers can be checked against it.
//
// The connector's search ignores `expand`, so results carry no version or ancestors. Agents search each section separately
// (ancestor = <section id>), and the section a page was listed under is its kind. Changes are spotted by the search's
// lastModified; getConfluenceContent adds the version number.
import { NOTE_KIND_LIST, type NoteKind } from "../index";
import { walk } from "./agent";
import type { NotesConfig } from "./config";
import { readConfluence } from "./docformat";

export const TOOL = (name: string) => `mcp__claude_ai_Atlassian_Rovo_v2__${name}`;
export const SEARCH = TOOL("searchConfluence"), READ = TOOL("getConfluenceContent");
export const CREATE = TOOL("createConfluenceContent"), UPDATE = TOOL("updateConfluenceContent"), EXEC_READ = TOOL("executeRead");

export type Page = { id: string; title: string; kind?: NoteKind; version?: number; updated?: string; webui?: string };
export type Seen = {
  pages: Map<string, Page>;
  listed: Set<string>; // pages a section search returned
  totals: Map<NoteKind, number>; // each section search's totalSize
  counts: Map<NoteKind, Set<string>>; // pages each section search returned
  bodies: Map<string, string>; // page id → its body as read (markdown), to check quoted anchors
};
export const newSeen = (): Seen => ({ pages: new Map(), listed: new Set(), totals: new Map(), counts: new Map(), bodies: new Map() });

/** Which section a search was for, from its CQL (ancestor = <section id>). */
export function searchKind(input: unknown, sections: NotesConfig["sections"]): NoteKind | null {
  const cql = String((input as { cql?: unknown })?.cql ?? "");
  const m = cql.match(/\bancestor\s*=\s*"?(\d+)"?/i);
  if (!m) return null;
  return (Object.entries(sections).find(([, id]) => id === m[1])?.[0] as NoteKind | undefined) ?? null;
}

/** Record the pages in one tool result. `kind` is set for a section search. */
export function capturePages(out: Seen, output: unknown, kind: NoteKind | null, fromSearch: boolean) {
  walk(output, (o, parent) => {
    if (fromSearch && kind && typeof o.totalSize === "number") out.totals.set(kind, Math.max(out.totals.get(kind) ?? 0, o.totalSize));
    const id = typeof o.id === "string" || typeof o.id === "number" ? String(o.id) : "";
    if (!/^\d+$/.test(id) || typeof o.title !== "string" || (o.type !== "page" && o.contentType !== "page")) return;
    const prev = out.pages.get(id);
    const meta = o.metadata as { version?: { number?: number; createdAt?: string } } | undefined;
    const v = (o.version ?? meta?.version) as { number?: number; createdAt?: string } | undefined;
    const links = o._links as { webui?: string } | undefined;
    const lastModified = typeof parent?.lastModified === "string" ? parent.lastModified : undefined; // search result wrapper
    out.pages.set(id, {
      id, title: o.title,
      kind: (fromSearch && kind) || prev?.kind,
      version: (typeof v?.number === "number" ? v.number : undefined) ?? prev?.version,
      updated: lastModified ?? prev?.updated ?? v?.createdAt,
      webui: (typeof links?.webui === "string" ? links.webui : typeof o.webUrl === "string" ? o.webUrl : undefined) ?? prev?.webui,
    });
    if (fromSearch && kind) {
      out.listed.add(id);
      if (!out.counts.has(kind)) out.counts.set(kind, new Set());
      out.counts.get(kind)!.add(id);
    }
  });
}

/** Hook a Seen up to an agent's tool results. */
export function captureFor(seen: Seen, c: NotesConfig) {
  return (tool: string, input: unknown, output: unknown) => {
    if (tool === SEARCH) capturePages(seen, output, searchKind(input, c.sections), true);
    else if (tool === READ || tool === CREATE || tool === UPDATE) {
      capturePages(seen, output, null, false);
      const id = String((input as { content_id?: unknown; contentId?: unknown })?.content_id ?? (input as { contentId?: unknown })?.contentId ?? "");
      const body = tool === READ ? readConfluence(output)?.markdown : undefined;
      if (/^\d+$/.test(id) && body) seen.bodies.set(id, body);
    }
  };
}

/** Every configured section was searched (an empty section is fine), and whether each search returned all its results. */
export function listing(seen: Seen, c: NotesConfig) {
  const kinds = NOTE_KIND_LIST.filter((k) => c.sections[k]);
  const missing = kinds.filter((k) => !seen.totals.has(k));
  const complete = !missing.length && kinds.every((k) => (seen.counts.get(k)?.size ?? 0) >= seen.totals.get(k)!);
  return { missing, complete };
}

export const sectionSearches = (c: NotesConfig) => NOTE_KIND_LIST.filter((k) => c.sections[k])
  .map((k) => ({ section: k, cql: `ancestor = ${c.sections[k]} AND type = page ORDER BY lastmodified DESC` }));

/** The page's Confluence link: the web UI path when the tools gave one, else the viewpage URL. */
export const linkOf = (c: NotesConfig, p: Page) =>
  p.webui && /^\/spaces\/[^\s"<>]+$/.test(p.webui) ? `https://${c.site}/wiki${p.webui}` : `https://${c.site}/wiki/pages/viewpage.action?pageId=${p.id}`;

const hostOf = (s: unknown) => String(s ?? "").replace(/^https?:\/\//, "").replace(/\/.*$/, "").toLowerCase();
/** A cloudId pointing at the configured site (hostname or URL). UUIDs are refused: we only know the site by name. */
export const sameSite = (c: NotesConfig, cloudId: unknown) => hostOf(cloudId) === c.site.toLowerCase();
