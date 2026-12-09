// Mentions: tags what rendered (already sanitized) HTML refers to, so components/HoverCards.tsx can show a card for it on
// hover. Links get `data-hover` on the <a>: a ref: link, a tracked doc, a ticket's URL, or any other web link. Text gets a
// <span class="mention" data-hover="kind:id">: task refs (T-42), ticket keys (SUP-123), people and account names, and DX
// glossary terms (lib/dxGlossary.ts). Text in links, code and buttons is left alone. Entities are tagged at every mention,
// glossary terms only at the first.
import { parseRef } from "benbot";
import { docByUrl } from "./docs";
import { DX_GLOSSARY, type GlossaryTerm } from "./dxGlossary";
import type { State } from "./model";

export type MentionKind = "gloss" | "person" | "account" | "task" | "ticket" | "doc" | "link";
export const MENTION_KINDS: MentionKind[] = ["gloss", "person", "account", "task", "ticket", "doc", "link"];

type Alias = { text: string; exact: boolean; kind: MentionKind; id: string };
export type Index = { re: RegExp; find: (m: string) => Alias | undefined; tasks: Map<number, string> };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const unesc = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+");
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ");
const TICKET_KEY = /^[A-Z][A-Z0-9]+-\d+$/;
/** Text inside these is never tagged. */
const SKIP = new Set(["a", "code", "pre", "abbr", "script", "style", "button", "kbd"]);

export type Src = Pick<State, "people" | "accounts" | "tasks" | "tickets"> & Partial<Pick<State, "docs">>;

export function buildIndex(S: Src, glossary: GlossaryTerm[]): Index {
  const aliases: Alias[] = [
    // Entities first, so a name that's also a glossary word is the entity.
    ...S.people.filter((p) => p.name.trim().length >= 4 && /\s/.test(p.name.trim())).map((p) => ({ text: p.name.trim(), exact: true, kind: "person" as const, id: p.id })),
    ...S.accounts.filter((a) => a.name.trim().length >= 3).map((a) => ({ text: a.name.trim(), exact: true, kind: "account" as const, id: a.id })),
    ...S.tickets.filter((t) => TICKET_KEY.test(t.key)).map((t) => ({ text: t.key, exact: true, kind: "ticket" as const, id: t.id })),
    ...glossary.flatMap((g) => g.match.map((text) => ({ text, exact: /[A-Z]{2}/.test(text) && text === text.toUpperCase(), kind: "gloss" as const, id: g.id }))),
  ].sort((a, b) => b.text.length - a.text.length); // longest first: "DX Core 4" over "Core 4", "Jane Doe Smith" over "Jane Doe"
  const byText = new Map<string, Alias[]>();
  for (const a of aliases) { const k = norm(a.text); byText.set(k, [...(byText.get(k) ?? []), a]); }
  const alts = [...new Set(aliases.map((a) => reEsc(a.text)))];
  const re = new RegExp(`(?<![\\w-])(?:T-\\d{1,6}${alts.length ? "|" + alts.join("|") : ""})(?![\\w-])`, "gi");
  const find = (m: string) => byText.get(norm(m))?.find((a) => !a.exact || m.replace(/\s+/g, " ") === a.text.replace(/\s+/g, " "));
  const tasks = new Map(S.tasks.filter((t) => t.num != null).map((t) => [t.num!, t.id]));
  return { re, find, tasks };
}

/** What a link points at: "kind:id" (a link to anything else is "link:"), or null for links that aren't web or app links. */
export function linkTarget(S: Src, href: string): string | null {
  const ref = parseRef(href);
  if (ref) return (MENTION_KINDS as string[]).includes(ref.type) ? `${ref.type}:${ref.id}` : null;
  if (!/^https?:\/\//i.test(href)) return null;
  const doc = S.docs ? docByUrl({ docs: S.docs }, href) : undefined;
  if (doc) return `doc:${doc.id}`;
  const tk = S.tickets.find((t) => t.url && t.url === href);
  if (tk) return `ticket:${tk.id}`;
  return "link:";
}

/** Tag mentions in `html` for hover cards. */
export function tagMentions(html: string, S: Src, glossary: GlossaryTerm[] = DX_GLOSSARY): string {
  if (!html) return html;
  const ix = buildIndex(S, glossary);
  const glossed = new Set<string>();
  const stack: string[] = [];
  let skipping = 0;
  const span = (kind: MentionKind, id: string, text: string) => `<span class="mention mention-${kind}" tabindex="0" data-hover="${kind}:${esc(id)}">${text}</span>`;

  return html.split(/(<[^>]*>)/).map((part) => {
    if (part.startsWith("<")) {
      const m = part.match(/^<(\/?)([a-zA-Z][\w-]*)/);
      if (!m || /\/>$/.test(part)) return part;
      const tag = m[2].toLowerCase();
      if (m[1]) {
        const i = stack.lastIndexOf(tag);
        if (i >= 0) for (const t of stack.splice(i)) if (SKIP.has(t)) skipping--;
        return part;
      }
      stack.push(tag);
      if (SKIP.has(tag)) skipping++;
      if (tag === "a") {
        const href = part.match(/\shref="([^"]*)"/)?.[1];
        const target = href ? linkTarget(S, unesc(href)) : null;
        // The card replaces the plain tooltip a title would show.
        if (target) return part.replace(/\stitle="[^"]*"/, "").replace(/^<a/, `<a data-hover="${esc(target)}"`);
      }
      return part;
    }
    if (skipping || !part.trim()) return part;
    return part.replace(ix.re, (m) => {
      const t = /^T-(\d+)$/.exec(m);
      if (t) { const id = ix.tasks.get(Number(t[1])); return id && m.startsWith("T") ? span("task", id, m) : m; }
      const a = ix.find(m);
      if (!a) return m;
      if (a.kind === "gloss") { if (glossed.has(a.id)) return m; glossed.add(a.id); }
      return span(a.kind, a.id, m);
    });
  }).join("");
}

export type MentionHit = { start: number; end: number; kind: MentionKind; id: string };

/**
 * Matches in plain text (no HTML tags), for lib/mentionDecorations.ts: the live editor fields (task description,
 * comments) can't run `tagMentions` on an HTML string, so they decorate the rendered text directly instead. Callers
 * already exclude code/pre text when building `text` (see textRuns there), so there's no SKIP walk here.
 */
export function findMentions(text: string, ix: Index): MentionHit[] {
  const hits: MentionHit[] = [];
  const glossed = new Set<string>();
  for (const m of text.matchAll(ix.re)) {
    const raw = m[0], start = m.index ?? 0, end = start + raw.length;
    const t = /^T-(\d+)$/.exec(raw);
    if (t) { const id = ix.tasks.get(Number(t[1])); if (id && raw.startsWith("T")) hits.push({ start, end, kind: "task", id }); continue; }
    const a = ix.find(raw);
    if (!a) continue;
    if (a.kind === "gloss") { if (glossed.has(a.id)) continue; glossed.add(a.id); }
    hits.push({ start, end, kind: a.kind, id: a.id });
  }
  return hits;
}

/** "person:abc" → { kind: "person", id: "abc" }. */
export function parseHover(v: string | null | undefined): { kind: MentionKind; id: string } | null {
  const i = v?.indexOf(":") ?? -1;
  if (!v || i < 0) return null;
  const kind = v.slice(0, i) as MentionKind;
  return MENTION_KINDS.includes(kind) ? { kind, id: v.slice(i + 1) } : null;
}
