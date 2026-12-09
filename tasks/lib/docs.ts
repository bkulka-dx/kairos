// Docs (client-safe): the library of documents Tasks tracks, each linked to any number of tasks, tickets, accounts and people.
//
// A doc is a Confluence page, Google Doc, Slides deck or Sheet, or Slack canvas, file or channel. Two ways in:
//   - Notes: pages in the 📓 Notes space, mirrored by the notes sync (lib/notes.ts). They have a `kind` (meeting, account, person,
//     daily log). The sync owns their title, summary and dates, and links them automatically.
//   - Added by URL (the Docs page, a "Linked docs" section, add_doc): lib/docsServer.ts reads the title, last-modified time, owner and
//     content (Slides: outline and speaker notes; Sheets: tab names and the first rows) through the claude.ai connectors.
//
// What a doc *is* is its `app` (the type); `kind` is only what a note is *for*. The labels "Deck", "Sheet"… come from the app.
//
// Links live on the doc only; a task's (ticket's, account's, person's) linked docs are computed from them, so they can't drift.
// `auto` links are the ones a sync made (a note's account, people and meeting; task refs like T-259 mentioned in the doc). A sync
// replaces only auto links, so links added by hand survive every re-sync. Removing an auto link by hand records it in `unlinked`,
// so the sync doesn't add it back.
import { DOC_APPS, NOTE_KINDS, parseDocUrl, type DocApp, type Note, type NoteKind } from "notes";
import type { DocMeta } from "notes/server";
import { descendants, type State, type Task } from "./model";

export type LinkType = "task" | "ticket" | "account" | "person";
export const LINK_TYPES: LinkType[] = ["task", "ticket", "account", "person"];
export type DocLink = { type: LinkType; id: string; auto?: true };
export type SlideOutline = { title: string; notes?: string };
export type SheetTab = { name: string; rows?: string[][] };

export type Doc = {
  id: string; app: DocApp;
  ref: string; // the document's id in its app (Confluence page id, Drive file id, Slack file id, Slack channel id)
  url: string; title: string; site?: string; // site: Confluence host
  kind?: NoteKind; // only pages in the 📓 Notes space
  date?: string | null; // YYYY-MM-DD the note is about
  version?: number; updated?: string; // version (Confluence) and last modified (ISO)
  owner?: string; summary?: string;
  outline?: SlideOutline[]; // Slides
  sheets?: SheetTab[]; // Sheets
  links: DocLink[];
  unlinked?: string[]; // "type:id" of auto links removed by hand
  created: number; synced?: number; // synced: last read from its app
  error?: string; // why the last read failed
};

/** What the UI calls each type. */
export const DOC_TYPES: Record<DocApp, { label: string; short: string; plural: string }> = {
  confluence: { label: "Confluence page", short: "Page", plural: "Pages" },
  gdoc: { label: "Google Doc", short: "Doc", plural: "Docs" },
  gslides: { label: "Google Slides", short: "Deck", plural: "Decks" },
  gsheet: { label: "Google Sheet", short: "Sheet", plural: "Sheets" },
  canvas: { label: "Slack canvas", short: "Canvas", plural: "Canvases" },
  slackfile: { label: "Slack file", short: "File", plural: "Files" },
  slackchannel: { label: "Slack channel", short: "Channel", plural: "Channels" },
};
export const LINK_LABELS: Record<LinkType, string> = { task: "Task", ticket: "Ticket", account: "Account", person: "Person" };
export { DOC_APPS, NOTE_KINDS, parseDocUrl, type DocApp, type NoteKind };

export const isNote = (d: Doc) => !!d.kind;
/** What `updated` means for this doc: a channel's is its latest message. */
export const updatedWord = (d: Pick<Doc, "app">) => (d.app === "slackchannel" ? "active" : "edited");
/** "Meeting note", "Deck", "Sheet"… */
export const docLabel = (d: Doc) => (d.kind ? `${NOTE_KINDS[d.kind]} note` : DOC_TYPES[d.app].short);
const lk = (l: Pick<DocLink, "type" | "id">) => `${l.type}:${l.id}`;

// ---------- links ----------
export type DocsBy = { task?: string; ticket?: string; account?: string; person?: string };
export const linkedTo = (d: Doc, by: DocsBy) => d.links.some((l) => by[l.type] === l.id);
/** Docs linked to any of these; notes first by date, newest first. */
export function docsFor(S: Pick<State, "docs">, by: DocsBy): Doc[] {
  return (S.docs ?? []).filter((d) => linkedTo(d, by)).sort(byRecent);
}
export const byRecent = (a: Doc, b: Doc) => (b.date ?? b.updated ?? "").localeCompare(a.date ?? a.updated ?? "") || b.created - a.created;
/**
 * Sublinks: docs linked to a task's subtasks (any depth) but not to the task itself, newest first, each with the subtasks it's
 * linked from. Empty when the task has no subtasks or they link nothing new.
 */
export function subLinks(S: Pick<State, "docs" | "tasks">, taskId: string): { doc: Doc; from: Task[] }[] {
  const subs = new Set(descendants(S.tasks, taskId));
  if (!subs.size) return [];
  const byId = new Map(S.tasks.map((t) => [t.id, t]));
  return (S.docs ?? [])
    .filter((d) => !d.links.some((l) => l.type === "task" && l.id === taskId))
    .map((doc) => ({ doc, from: [...new Set(doc.links.filter((l) => l.type === "task" && subs.has(l.id)).map((l) => l.id))].flatMap((id) => byId.get(id) ?? []) }))
    .filter((x) => x.from.length)
    .sort((a, b) => byRecent(a.doc, b.doc));
}

/** Add a link by hand (an existing auto link becomes a hand one, so a sync won't drop it). */
export function link(d: Doc, l: Pick<DocLink, "type" | "id">): Doc {
  const others = d.links.filter((x) => lk(x) !== lk(l));
  const unlinked = d.unlinked?.filter((x) => x !== lk(l));
  return { ...d, links: [...others, { type: l.type, id: l.id }], unlinked: unlinked?.length ? unlinked : undefined };
}
/** Remove a link. An auto link is remembered, so the sync doesn't add it back. */
export function unlink(d: Doc, l: Pick<DocLink, "type" | "id">): Doc {
  const had = d.links.find((x) => lk(x) === lk(l));
  if (!had) return d;
  return { ...d, links: d.links.filter((x) => x !== had), ...(had.auto && { unlinked: [...new Set([...(d.unlinked ?? []), lk(l)])] }) };
}
/** Replace a doc's auto links with what a sync found. Hand links stay; links removed by hand stay removed. */
export function setAutoLinks(d: Doc, auto: Pick<DocLink, "type" | "id">[]): Doc {
  const hand = d.links.filter((x) => !x.auto);
  const taken = new Set([...hand.map(lk), ...(d.unlinked ?? [])]);
  const out = [...hand];
  for (const a of auto) if (!taken.has(lk(a))) { taken.add(lk(a)); out.push({ type: a.type, id: a.id, auto: true }); }
  return { ...d, links: out };
}
/** Drop links to things that no longer exist. */
export function pruneLinks(S: State, d: Doc): Doc {
  const has: Record<LinkType, Set<string>> = {
    task: new Set(S.tasks.map((x) => x.id)), ticket: new Set(S.tickets.map((x) => x.id)),
    account: new Set(S.accounts.map((x) => x.id)), person: new Set(S.people.map((x) => x.id)),
  };
  const links = d.links.filter((l) => has[l.type].has(l.id));
  return links.length === d.links.length ? d : { ...d, links };
}

/** Task refs (T-259) mentioned in some text that are real tasks: their ids. */
export function taskRefs(S: Pick<State, "tasks">, text: string): string[] {
  const nums = new Set([...text.matchAll(/(?<![\w-])T-(\d{1,6})(?!\d)/g)].map((m) => Number(m[1])));
  if (!nums.size) return [];
  return S.tasks.filter((t) => t.num != null && nums.has(t.num)).map((t) => t.id);
}
/** Everything searchable about a doc, as one string. */
export const docText = (d: Doc) => [
  d.title, d.summary, d.owner, ...(d.outline ?? []).flatMap((s) => [s.title, s.notes]),
  ...(d.sheets ?? []).flatMap((s) => [s.name, ...(s.rows ?? []).flat()]),
].filter(Boolean).join(" ");

// ---------- creating, finding ----------
/** A new doc from a link. Throws with a readable message when it isn't a link Tasks can read. */
export function newDoc(url: string, links: Pick<DocLink, "type" | "id">[] = [], now = Date.now()): Doc {
  const r = parseDocUrl(url);
  if (!r) throw new Error(`Not a document link Tasks can read (Confluence page, Google Doc, Slides or Sheet, Slack canvas, file or channel): ${url}`);
  return { id: uid(), app: r.app, ref: r.id, url: r.url, title: "", ...(r.site && { site: r.site }), links: links.map((l) => ({ type: l.type, id: l.id })), created: now };
}
/** The doc for this link, if it's already in the library. */
export function docByUrl(S: Pick<State, "docs">, url: string): Doc | undefined {
  const r = parseDocUrl(url);
  return r ? (S.docs ?? []).find((d) => d.app === r.app && d.ref === r.id) : undefined;
}
export function findDoc(S: Pick<State, "docs">, ref: string): Doc {
  const r = ref.trim(), low = r.toLowerCase();
  const d = (S.docs ?? []).find((x) => x.id === r || x.ref === r || x.url === r) ?? docByUrl(S, r) ?? (S.docs ?? []).find((x) => x.title.toLowerCase() === low);
  if (!d) throw new Error(`No doc "${ref}". Use list_docs to find one, or add_doc to add it.`);
  return d;
}
export const updDoc = (S: State, id: string, f: (d: Doc) => Doc): State => ({ ...S, docs: (S.docs ?? []).map((d) => (d.id === id ? f(d) : d)) });
export const removeDoc = (S: State, id: string): State => ({ ...S, docs: (S.docs ?? []).filter((d) => d.id !== id) });
export const displayTitle = (d: Doc) => d.title || `${DOC_TYPES[d.app].label} ${d.ref.slice(0, 8)}`;

/** Apply a read to a doc. What a read (lib/docsServer.ts) found: title, modified, owner, summary, outline or tabs; task refs it mentions become auto links. */
export function applyMeta(S: State, d: Doc, m: DocMeta, now = Date.now()): Doc {
  if (m.error && !m.title && !m.markdown && !m.sheets) return { ...d, error: m.error, synced: now };
  const next: Doc = {
    ...d, title: m.title || d.title, ...(m.modified && { updated: m.modified }), ...(m.version != null && { version: m.version }),
    ...(m.owner && { owner: m.owner }), ...(m.summary && { summary: m.summary }),
    ...(m.outline && { outline: m.outline }), ...(m.sheets && { sheets: m.sheets }), synced: now, error: m.error,
  };
  if (next.kind) return next; // a note: the notes sync owns its links
  const text = [next.title, next.summary, m.markdown, ...(m.outline ?? []).flatMap((s) => [s.title, s.notes]), ...(m.sheets ?? []).flatMap((s) => (s.rows ?? []).flat())].join("\n");
  return setAutoLinks(next, taskRefs(S, text).map((id) => ({ type: "task" as const, id })));
}

// ---------- migration ----------
/** A mirrored note (the old State.notes) as a doc: same id, so questions and ghost tasks that point at it still resolve. */
export function noteToDoc(n: Note): Doc {
  const site = (() => { try { return new URL(n.url).hostname; } catch { return undefined; } })();
  const links: DocLink[] = [
    ...(n.accountId ? [{ type: "account" as const, id: n.accountId, auto: true as const }] : []),
    ...(n.people ?? []).map((id) => ({ type: "person" as const, id, auto: true as const })),
    ...(n.taskId ? [{ type: "task" as const, id: n.taskId, auto: true as const }] : []),
  ];
  return {
    id: n.id, app: "confluence", ref: n.pageId, url: n.url, title: n.title, ...(site && { site }), kind: n.kind, date: n.date ?? null,
    ...(n.version != null && { version: n.version }), ...(n.updated && { updated: n.updated }), ...(n.summary && { summary: n.summary }),
    links, created: n.created, synced: n.synced,
  };
}

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
