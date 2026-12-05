// Document formats for synced notes (pure, no I/O): what each app's read tool returns → Markdown, and Markdown → what each app's
// write tool takes. Markdown is the common format. Exported for tests.
import { createHash } from "node:crypto";
import type { DocApp } from "../index";
import { walk } from "./agent";

/** Most characters a synced note carries. Longer sources aren't synced (they'd be cut off). */
export const MAX_CONTENT = 100_000;

/** Normalize content for comparing versions: line endings, trailing spaces, runs of blank lines, invisible characters. */
export const normalize = (s: string) => s.replace(/\r\n?/g, "\n").replace(/[​ ]/g, (c) => (c === " " ? " " : ""))
  .split("\n").map((l) => l.replace(/\s+$/, "")).join("\n").replace(/\n{3,}/g, "\n\n").trim();
export const hashOf = (s: string) => createHash("sha256").update(normalize(s)).digest("hex").slice(0, 16);

// ---------- reading tool output ----------
export type Read = { markdown: string; title?: string; extra: Record<string, unknown> };
const str = (v: unknown) => (typeof v === "string" ? v : undefined);

/** The first object in a tool result that satisfies `pick`. */
function find(output: unknown, pick: (o: Record<string, unknown>) => boolean): Record<string, unknown> | undefined {
  let hit: Record<string, unknown> | undefined;
  walk(output, (o) => { if (!hit && pick(o)) hit = o; });
  return hit;
}
/** All text in an MCP tool result (text content blocks, or a bare string). */
export function textOf(output: unknown): string {
  if (typeof output === "string") return output;
  const parts: string[] = [];
  const visit = (r: unknown, d = 0) => {
    if (d > 6 || r == null) return;
    if (Array.isArray(r)) { for (const x of r) visit(x, d + 1); return; }
    if (typeof r === "object") {
      const o = r as Record<string, unknown>;
      if (o.type === "text" && typeof o.text === "string") parts.push(o.text);
      else if (Array.isArray(o.content)) visit(o.content, d + 1);
    }
  };
  visit(output);
  return parts.join("\n");
}
/** A tool result that reports an error (MCP isError, or an error object) rather than data. */
export function isErrorResult(output: unknown): boolean {
  if (output && typeof output === "object" && (output as { isError?: unknown }).isError === true) return true;
  const t = textOf(output).trim();
  return /^(error|mcp error|failed)\b[:\s]/i.test(t) || /^\{\s*"error"\s*:/.test(t);
}

/** Confluence getConfluenceContent (content_format markdown): the body, title and snapshot token. */
export function readConfluence(output: unknown): Read | null {
  const page = find(output, (o) => !!o.body && typeof o.body === "object" && typeof (o.body as { value?: unknown }).value === "string");
  if (!page) return null;
  const tokenObj = find(output, (o) => typeof o.snapshotToken === "string" || (!!o.snapshot && typeof (o.snapshot as { token?: unknown }).token === "string"));
  const token = str(tokenObj?.snapshotToken) ?? str((tokenObj?.snapshot as { token?: unknown } | undefined)?.token);
  const version = (find(output, (o) => !!o.version && typeof (o.version as { number?: unknown }).number === "number")?.version as { number: number } | undefined)?.number;
  return { markdown: (page.body as { value: string }).value, title: str(page.title), extra: { snapshotToken: token, version } };
}

type DocsText = { textRun?: { content?: string; textStyle?: { bold?: boolean; italic?: boolean; link?: { url?: string } } } };
type DocsPara = { elements?: DocsText[]; paragraphStyle?: { namedStyleType?: string }; bullet?: { listId?: string; nestingLevel?: number } };
type DocsBlock = { paragraph?: DocsPara; table?: { tableRows?: { tableCells?: { content?: DocsBlock[] }[] }[] }; endIndex?: number };
const NUMBERED = /DECIMAL|ALPHA|ROMAN/;

function inlineMd(els: DocsText[] = []) {
  return els.map((e) => {
    const t = e.textRun?.content ?? "";
    const core = t.replace(/\n$/, "");
    if (!core.trim()) return core;
    const st = e.textRun?.textStyle ?? {};
    const [, lead, mid, trail] = core.match(/^(\s*)([\s\S]*?)(\s*)$/)!;
    let x = mid;
    if (st.bold) x = `**${x}**`;
    if (st.italic) x = `_${x}_`;
    if (st.link?.url) x = `[${x}](${st.link.url})`;
    return lead + x + trail;
  }).join("");
}

/** Google Docs read_doc (the documents.get JSON): Markdown, plus the body's end index (needed to replace the whole body). */
export function readGdoc(output: unknown): Read | null {
  const doc = find(output, (o) => !!o.body && Array.isArray((o.body as { content?: unknown }).content));
  if (!doc) return null;
  const blocks = (doc.body as { content: DocsBlock[] }).content;
  const lists = (doc.lists ?? {}) as Record<string, { listProperties?: { nestingLevels?: { glyphType?: string }[] } }>;
  // Each block is a line; blank lines separate paragraphs, but consecutive list items stay together.
  const out: { text: string; list: boolean }[] = [];
  const para = (p: DocsPara) => {
    const text = inlineMd(p.elements);
    const style = p.paragraphStyle?.namedStyleType ?? "";
    const h = style === "TITLE" ? 1 : /^HEADING_\d$/.test(style) ? Number(style.slice(8)) : 0;
    if (p.bullet) {
      const lvl = p.bullet.nestingLevel ?? 0;
      const glyph = lists[p.bullet.listId ?? ""]?.listProperties?.nestingLevels?.[lvl]?.glyphType ?? "";
      return { text: `${"  ".repeat(lvl)}${NUMBERED.test(glyph) ? "1." : "-"} ${text.trim()}`, list: true };
    }
    return { text: h && text.trim() ? `${"#".repeat(h)} ${text.trim()}` : text.trim(), list: false };
  };
  for (const b of blocks) {
    if (b.paragraph) { const p = para(b.paragraph); if (p.text) out.push(p); }
    else if (b.table?.tableRows?.length) {
      const rows = b.table.tableRows.map((r) => (r.tableCells ?? []).map((c) => (c.content ?? []).map((x) => (x.paragraph ? inlineMd(x.paragraph.elements).trim() : "")).filter(Boolean).join(" ")));
      out.push({ text: tableMd(rows).join("\n"), list: false });
    }
  }
  const md = out.map((x, i) => (i && !(x.list && out[i - 1].list) ? "\n" : "") + x.text).join("\n");
  const end = blocks.length ? blocks[blocks.length - 1].endIndex ?? 1 : 1;
  return { markdown: md, title: str(doc.title), extra: { endIndex: end } };
}

// ---------- Google Slides ----------
type SlidesText = { textElements?: { textRun?: { content?: string } }[] };
type SlidesShape = { placeholder?: { type?: string }; text?: SlidesText };
type SlidesElement = { objectId?: string; shape?: SlidesShape };
type Slide = {
  objectId?: string; pageElements?: SlidesElement[];
  slideProperties?: { notesPage?: { notesProperties?: { speakerNotesObjectId?: string }; pageElements?: SlidesElement[] } };
};
const slidesText = (t?: SlidesText) => (t?.textElements ?? []).map((e) => e.textRun?.content ?? "").join("").replace(/\u000b/g, "\n").trim();
export type SlideOutline = { title: string; notes?: string };

/** Google Slides read_presentation: each slide's title (its title placeholder, else its first text) and speaker notes. */
export function slidesOutline(output: unknown): { title?: string; slides: SlideOutline[] } | null {
  const pres = find(output, (o) => Array.isArray(o.slides));
  if (!pres) return null;
  const slides = (pres.slides as Slide[]).map((sl) => {
    const shapes = (sl.pageElements ?? []).map((e) => e.shape).filter((x): x is SlidesShape => !!x?.text);
    const titled = shapes.find((x) => /TITLE/.test(x.placeholder?.type ?? "") && !/SUB/.test(x.placeholder?.type ?? ""));
    const title = slidesText((titled ?? shapes[0])?.text).split("\n")[0].trim();
    const np = sl.slideProperties?.notesPage;
    const id = np?.notesProperties?.speakerNotesObjectId;
    const notes = slidesText((np?.pageElements ?? []).find((e) => e.objectId === id)?.shape?.text);
    return { title, ...(notes && { notes }) };
  });
  return { title: str(pres.title), slides };
}
/** Slides as Markdown: one heading per slide, its body text, then its speaker notes. */
export function readGslides(output: unknown): Read | null {
  const pres = find(output, (o) => Array.isArray(o.slides));
  const o = slidesOutline(output);
  if (!pres || !o) return null;
  const md = (pres.slides as Slide[]).map((sl, i) => {
    const s = o.slides[i];
    const body = (sl.pageElements ?? []).map((e) => e.shape).filter((x) => x?.text)
      .map((x) => slidesText(x!.text)).filter((t) => t && t.split("\n")[0].trim() !== s.title)
      .flatMap((t) => t.split("\n").filter((l) => l.trim()).map((l) => `- ${l.trim()}`));
    return [`## ${i + 1}. ${s.title || "(untitled slide)"}`, ...body, ...(s.notes ? ["", `> **Speaker notes:** ${s.notes.replace(/\n+/g, "\n> ")}`] : [])].join("\n");
  }).join("\n\n");
  return { markdown: md, title: o.title, extra: { slides: o.slides.length } };
}

/** Google Sheets get_values: the grid as a Markdown table (one column → plain lines), plus its size. */
export function readGsheet(output: unknown): Read | null {
  const hit = find(output, (o) => Array.isArray(o.values) || (typeof o.range === "string" && !("values" in o)));
  if (!hit) return null;
  const rows = ((hit.values ?? []) as unknown[][]).map((r) => (Array.isArray(r) ? r.map((c) => (c == null ? "" : String(c))) : []));
  return { markdown: sheetToMarkdown(rows), extra: { rows: rows.length, cols: Math.max(0, ...rows.map((r) => r.length)) } };
}

/** Slack slack_read_canvas: the Markdown, the title, and the section ids (to replace the content). */
export function readCanvas(output: unknown): Read | null {
  const hit = find(output, (o) => typeof o.markdown === "string" || (typeof o.content === "string" && "section_id_mapping" in o));
  if (!hit) {
    const t = textOf(output);
    return t.trim() && !isErrorResult(output) && !/^\s*[[{]/.test(t) ? { markdown: t, extra: { sections: [] } } : null;
  }
  return { markdown: str(hit.markdown) ?? str(hit.content) ?? "", title: str(hit.title), extra: { sections: sectionIds(hit.section_id_mapping) } };
}

/** section_id_mapping, whatever its shape (object of id → section, or a list): [{ id, text }] in document order. */
export function sectionIds(m: unknown): { id: string; text: string }[] {
  const text = (v: unknown) => (typeof v === "string" ? v : v && typeof v === "object" ? String((v as Record<string, unknown>).text ?? (v as Record<string, unknown>).content ?? (v as Record<string, unknown>).heading ?? "") : "");
  if (Array.isArray(m)) return m.map((x) => (typeof x === "string" ? { id: x, text: "" } : { id: String((x as Record<string, unknown>)?.section_id ?? (x as Record<string, unknown>)?.id ?? ""), text: text(x) })).filter((x) => x.id);
  if (m && typeof m === "object") {
    const e = Object.entries(m as Record<string, unknown>);
    // Either { "<section id>": "<text>" } or { "<text>": "<section id>" }: Slack section ids look like "temp:C:…" or long tokens.
    const looksId = (s: string) => /^temp:|^[A-Za-z0-9:_-]{8,}$/.test(s) && !/\s/.test(s);
    const idsAreKeys = e.filter(([k]) => looksId(k)).length >= e.filter(([, v]) => typeof v === "string" && looksId(v)).length;
    return e.map(([k, v]) => (idsAreKeys ? { id: k, text: text(v) } : { id: String(v), text: k })).filter((x) => x.id);
  }
  return [];
}

/** Slack slack_read_file: the file's text (outside its <file_content_…> wrapper). Binary files can't be synced. */
export function readSlackFile(output: unknown): Read | null {
  const t = textOf(output);
  const m = t.match(/<file_content_([0-9a-f]+)>([\s\S]*?)<\/file_content_\1>/i);
  const body = m ? m[2] : (() => { const o = find(output, (x) => typeof x.content === "string"); return str(o?.content) ?? ""; })();
  if (!body.trim()) return null;
  const meta = find(output, (o) => typeof o.mimeType === "string" || typeof o.mimetype === "string");
  const mime = String(meta?.mimeType ?? meta?.mimetype ?? "");
  if (/^(image|audio|video)\/|pdf|octet-stream/.test(mime)) return null;
  return { markdown: body.trim(), title: str(meta?.title) ?? str(meta?.name), extra: {} };
}

/**
 * Slack slack_read_channel (concise): "Channel: #name (C…)" then the latest messages, newest first, each ending "[YYYY-MM-DD HH:MM:SS TZ]".
 * Title "#name", the messages as the content, and the newest message's time (extra.latest, ISO) as when it was last active.
 */
export function readSlackChannel(output: unknown): Read | null {
  let t = textOf(output);
  const o = find(output, (x) => typeof x.messages === "string");
  if (o) t = o.messages as string;
  else try { const j = JSON.parse(t) as { messages?: unknown }; if (typeof j.messages === "string") t = j.messages; } catch { /* plain text */ }
  const head = t.match(/^\s*Channel:\s*(#[^\s(]+)/m);
  const body = t.replace(/^\s*Channel:.*(\n|$)/m, "").trim();
  if (!head && !body) return null;
  const ts = body.match(/\[(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}(?::\d{2})?)(?: [A-Z]{2,5})?\]/);
  const when = ts ? new Date(`${ts[1]}T${ts[2]}`) : null; // read as local time: close enough for "active 3h ago"
  return { markdown: body, title: head?.[1], extra: when && Number.isFinite(when.getTime()) ? { latest: when.toISOString() } : {} };
}

export function readDoc(app: DocApp, output: unknown): Read | null {
  if (isErrorResult(output)) return null;
  switch (app) {
    case "confluence": return readConfluence(output);
    case "gdoc": return readGdoc(output);
    case "gslides": return readGslides(output);
    case "gsheet": return readGsheet(output);
    case "canvas": return readCanvas(output);
    case "slackfile": return readSlackFile(output);
    case "slackchannel": return readSlackChannel(output);
  }
}

// ---------- tables ----------
const cell = (s: string) => s.replace(/\r?\n/g, " ").replace(/\|/g, "\\|").trim();
function tableMd(rows: string[][]): string[] {
  const n = Math.max(1, ...rows.map((r) => r.length));
  const pad = (r: string[]) => [...r, ...Array(n - r.length).fill("")].map(cell);
  const [head, ...rest] = rows;
  return [`| ${pad(head).join(" | ")} |`, `|${" --- |".repeat(n)}`, ...rest.map((r) => `| ${pad(r).join(" | ")} |`)];
}
export function sheetToMarkdown(rows: string[][]): string {
  const keep = rows.filter((r) => r.some((c) => c.trim()));
  if (!keep.length) return "";
  if (keep.every((r) => r.filter((c) => c.trim()).length <= 1 && !r.slice(1).some((c) => c.trim()))) return keep.map((r) => r[0] ?? "").join("\n");
  return tableMd(keep).join("\n");
}
const isTableRow = (l: string) => /^\s*\|.*\|\s*$/.test(l);
const isSepRow = (l: string) => /^\s*\|(\s*:?-{2,}:?\s*\|)+\s*$/.test(l);
const splitRow = (l: string) => l.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));

/** Markdown → sheet rows: table rows become cells, every other non-blank line one cell. Padded to clear what was there. */
export function markdownToRows(md: string, prev: { rows?: number; cols?: number } = {}): string[][] {
  const rows: string[][] = [];
  for (const l of normalize(md).split("\n")) {
    if (!l.trim() || isSepRow(l)) continue;
    rows.push(isTableRow(l) ? splitRow(l) : [l]);
  }
  const cols = Math.max(1, prev.cols ?? 0, ...rows.map((r) => r.length));
  const total = Math.max(rows.length, prev.rows ?? 0);
  return Array.from({ length: total }, (_, i) => { const r = rows[i] ?? []; return [...r, ...Array(cols - r.length).fill("")]; });
}
/** Markdown → CSV (a new Sheet is created from it). */
export function markdownToCsv(md: string): string {
  const q = (c: string) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c);
  return markdownToRows(md).map((r) => r.map(q).join(",")).join("\n");
}

// ---------- Google Docs: Markdown → batchUpdate requests ----------
type Span = { start: number; end: number; bold?: boolean; italic?: boolean; code?: boolean; link?: string };
/** Inline Markdown (**bold**, _italic_/*italic*, `code`, [text](url)) → plain text and style spans. */
export function inline(src: string): { text: string; spans: Span[] } {
  let text = "";
  const spans: Span[] = [];
  const re = /\*\*(.+?)\*\*|__(.+?)__|(?<![\w*])\*(?!\s)(.+?)\*(?!\w)|(?<!\w)_(?!\s)(.+?)_(?!\w)|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;
  let i = 0, m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    text += src.slice(i, m.index);
    const inner = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6] ?? "";
    const sub = m[5] !== undefined ? { text: inner, spans: [] as Span[] } : inline(inner); // nested styles inside bold/italic/links
    const at = text.length;
    text += sub.text;
    for (const s of sub.spans) spans.push({ ...s, start: s.start + at, end: s.end + at });
    const span: Span = { start: at, end: text.length };
    if (m[1] !== undefined || m[2] !== undefined) span.bold = true;
    else if (m[3] !== undefined || m[4] !== undefined) span.italic = true;
    else if (m[5] !== undefined) span.code = true;
    else span.link = m[7];
    if (span.end > span.start) spans.push(span);
    i = m.index + m[0].length;
  }
  text += src.slice(i);
  return { text: text.replace(/\\([\\`*_[\]#>|-])/g, "$1"), spans };
}

type Line = { text: string; spans: Span[]; heading?: number; list?: "bullet" | "number" | "check"; level?: number };
function parseLines(md: string): Line[] {
  const out: Line[] = [];
  let prevBlank = false;
  for (const raw of normalize(md).split("\n")) {
    if (isSepRow(raw)) continue;
    if (!raw.trim()) { if (!prevBlank && out.length) out.push({ text: "", spans: [] }); prevBlank = true; continue; }
    prevBlank = false;
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(raw)) { out.push({ text: "", spans: [] }); continue; } // horizontal rule
    if (isTableRow(raw)) { const { text, spans } = inline(splitRow(raw).join("\t")); out.push({ text, spans }); continue; }
    const h = raw.match(/^(#{1,6})\s+(.*)$/);
    if (h) { out.push({ ...inline(h[2]), heading: h[1].length }); continue; }
    const li = raw.match(/^(\s*)(?:([-*+])\s+\[( |x|X)\]|([-*+])|(\d+)[.)])\s+(.*)$/);
    if (li) {
      const level = Math.min(8, Math.floor(li[1].replace(/\t/g, "  ").length / 2));
      out.push({ ...inline(li[6]), list: li[2] ? "check" : li[5] ? "number" : "bullet", level });
      continue;
    }
    const q = raw.match(/^>\s?(.*)$/);
    out.push(inline(q ? q[1] : raw));
  }
  while (out.length && !out[out.length - 1].text && !out[out.length - 1].list) out.pop();
  return out;
}

/**
 * Requests that replace a Google Doc's whole body with `md`: delete the body, insert the text, then style headings, inline
 * formatting and lists. Lists go last and bottom-up, because creating bullets strips the leading tabs that set nesting,
 * which shifts the indices after them. `endIndex` is the body's end from read_doc. Indices are UTF-16, like JS strings.
 */
export function markdownToDocRequests(md: string, endIndex: number): Record<string, unknown>[] {
  const lines = parseLines(md);
  const reqs: Record<string, unknown>[] = [];
  if (endIndex - 1 > 1) reqs.push({ deleteContentRange: { range: { startIndex: 1, endIndex: endIndex - 1 } } });
  if (!lines.length) return reqs;
  const body = lines.map((l) => (l.list ? "\t".repeat(l.level ?? 0) : "") + l.text).join("\n");
  reqs.push({ insertText: { location: { index: 1 }, text: body } });
  // Inserted text takes the style of the paragraph it lands in; reset everything to normal first.
  // Paragraph ranges stop at the end of the inserted text: a range covering the body's final newline is refused.
  const max = 1 + body.length;
  const para = (s: number, e: number) => ({ startIndex: s, endIndex: Math.max(s + 1, Math.min(e, max)) });
  reqs.push({ updateParagraphStyle: { range: para(1, max), paragraphStyle: { namedStyleType: "NORMAL_TEXT" }, fields: "namedStyleType" } });
  reqs.push({ updateTextStyle: { range: { startIndex: 1, endIndex: 1 + body.length }, textStyle: {}, fields: "bold,italic,link,weightedFontFamily" } });
  const lists: { start: number; end: number; preset: string }[] = [];
  let at = 1;
  for (const l of lines) {
    const tabs = l.list ? l.level ?? 0 : 0;
    const start = at, textStart = at + tabs, end = at + tabs + l.text.length; // end: before the newline
    if (l.heading && l.text) reqs.push({ updateParagraphStyle: { range: para(start, end + 1), paragraphStyle: { namedStyleType: `HEADING_${Math.min(6, l.heading)}` }, fields: "namedStyleType" } });
    for (const s of l.spans) {
      const range = { startIndex: textStart + s.start, endIndex: textStart + s.end };
      if (s.bold) reqs.push({ updateTextStyle: { range, textStyle: { bold: true }, fields: "bold" } });
      if (s.italic) reqs.push({ updateTextStyle: { range, textStyle: { italic: true }, fields: "italic" } });
      if (s.code) reqs.push({ updateTextStyle: { range, textStyle: { weightedFontFamily: { fontFamily: "Roboto Mono" } }, fields: "weightedFontFamily" } });
      if (s.link) reqs.push({ updateTextStyle: { range, textStyle: { link: { url: s.link } }, fields: "link" } });
    }
    if (l.list) {
      const preset = l.list === "check" ? "BULLET_CHECKBOX" : l.list === "number" ? "NUMBERED_DECIMAL_ALPHA_ROMAN" : "BULLET_DISC_CIRCLE_SQUARE";
      const last = lists[lists.length - 1];
      if (last && last.end === start - 1 && last.preset === preset) last.end = end; // the same list continues
      else lists.push({ start, end, preset });
    }
    at = end + 1;
  }
  for (const r of lists.reverse()) reqs.push({ createParagraphBullets: { range: para(r.start, r.end + 1), bulletPreset: r.preset } });
  return reqs;
}

// ---------- Slack canvases ----------
/** Canvas-flavored Markdown: headings only go to ###, no headings in lists, Slack's escaping kept. */
export const toCanvasMarkdown = (md: string) => normalize(md).split("\n").map((l) => l.replace(/^#{4,6}\s/, "### ")).join("\n");

/** slack_update_canvas sections that replace the body: delete every section except the title, then append the new content. */
export function canvasReplace(md: string, sections: { id: string; text: string }[], title?: string): Record<string, unknown>[] {
  const t = (title ?? "").trim().toLowerCase();
  const del = sections.filter((s, i) => !(t && s.text.replace(/^#+\s*/, "").trim().toLowerCase() === t) && !(i === 0 && !t && /^#\s/.test(s.text)));
  if (del.length > 99) throw new Error(`The canvas has ${del.length} sections; it can be replaced 99 at a time.`);
  return [...del.map((s) => ({ edit_type: "delete", section_id: s.id })), { edit_type: "append", content: toCanvasMarkdown(md) }];
}

/** The note added at the top of every copy (not Sheets, where it would break a table's header row). */
export const banner = (title: string, url: string, app: DocApp) =>
  app === "gsheet" ? "" : `_Synced from [${title.replace(/[[\]]/g, "")}](${url}). Edit the source: changes made here are overwritten by the next sync._\n\n`;
