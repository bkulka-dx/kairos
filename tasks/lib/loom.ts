// Loom (client-safe, pure): the shapes Tasks keeps for Loom videos and meeting recordings (Loom AI for Meetings), how raw
// connector output becomes them, and how a recording finds its meeting task. Fetching lives in lib/loomServer.ts.
//
// The Atlassian connector's Loom operations (listLoomObjects, getLoomObjectsContent) don't publish an output schema, so every
// field is read defensively: several likely names, anything missing is left out. The raw payload is kept with the cached
// content so a changed shape is easy to spot and fix here.
import type { State, Task } from "./model";

export type LoomType = "meeting" | "video";
export type Recording = {
  ari: string; // ari:cloud:loom:… (the connector's id)
  id?: string; // the 32-hex video id in its URLs
  url: string; // share URL
  title: string;
  created?: string; // ISO
  durationSec?: number;
  type?: LoomType;
  owner?: string;
  summary?: string; // the generated description summary listLoomObjects returns
  components?: string[]; // what getLoomObjectsContent can expand: transcript, agentBrief, actionItems…
  taskId?: string; // the meeting task it was matched to (matchMeeting)
  seen: number; // when Tasks last listed it
};
export type TranscriptLine = { at?: number; speaker?: string; text: string }; // at: seconds from the start
export type ActionItem = { text: string; owner?: string; due?: string };
export type LoomContent = {
  ari: string; fetched: number; parts: LoomPart[];
  brief?: string; actionItems?: ActionItem[]; transcript?: TranscriptLine[]; comments?: { author?: string; at?: number; text: string }[];
  error?: string;
};
export const LOOM_PARTS = ["brief", "action_items", "transcript", "comments"] as const;
export type LoomPart = (typeof LOOM_PARTS)[number];
export const EXPAND: Record<LoomPart, string> = { brief: "agentBrief", action_items: "actionItems", transcript: "transcript", comments: "comments" };

export const LOOM_ARI = /^ari:cloud:loom:[^\s"'<>\\]+$/;
const VIDEO_ID = /(?:loom\.com\/(?:share|embed)\/|video\/)([0-9a-f]{32})/i;
/** The 32-hex video id in an ARI or URL. */
export const videoIdOf = (s: string) => s.match(VIDEO_ID)?.[1]?.toLowerCase() ?? s.match(/([0-9a-f]{32})(?![0-9a-f])/i)?.[1]?.toLowerCase();
/** A share URL or ARI the connector accepts, from what the user gave (ARI, share/embed URL, or a bare video id). */
export function identifierOf(s: string): string | null {
  const t = s.trim();
  if (LOOM_ARI.test(t)) return t;
  const id = videoIdOf(t);
  return id && (/loom\.com/i.test(t) || /^[0-9a-f]{32}$/i.test(t)) ? `https://www.loom.com/share/${id}` : null;
}
export const shareUrl = (id: string) => `https://www.loom.com/share/${id}`;
export const embedUrl = (r: Pick<Recording, "id" | "url">) => (r.id ? `https://www.loom.com/embed/${r.id}` : r.url);
/** Same recording? ARIs and URLs both carry the video id. */
export const sameRecording = (a: string, b: string) => a === b || (!!videoIdOf(a) && videoIdOf(a) === videoIdOf(b));

// ---------- reading raw connector output ----------
type O = Record<string, unknown>;
const isObj = (x: unknown): x is O => !!x && typeof x === "object" && !Array.isArray(x);
const str = (o: O, ...keys: string[]) => { for (const k of keys) { const v = o[k]; if (typeof v === "string" && v.trim()) return v.trim(); } return undefined; };
const num = (o: O, ...keys: string[]) => { for (const k of keys) { const v = o[k]; if (typeof v === "number" && isFinite(v)) return v; if (typeof v === "string" && /^\d+(\.\d+)?$/.test(v)) return +v; } return undefined; };
const nested = (o: O, ...keys: string[]) => { for (const k of keys) if (isObj(o[k])) return o[k] as O; return undefined; };

/** Every object in a tool result (MCP content blocks, JSON strings, nested objects). */
export function walk(r: unknown, visit: (o: O) => void, depth = 0) {
  if (depth > 12 || r == null) return;
  if (typeof r === "string") { if (/^\s*[[{]/.test(r)) try { walk(JSON.parse(r), visit, depth + 1); } catch {} return; }
  if (Array.isArray(r)) { for (const x of r) walk(x, visit, depth + 1); return; }
  if (!isObj(r)) return;
  visit(r);
  for (const v of Object.values(r)) if (v && (typeof v === "object" || typeof v === "string")) walk(v, visit, depth + 1);
}
/** The tool result's JSON payload: unwraps MCP content blocks and JSON-in-text. */
export function payloadOf(r: unknown, depth = 0): unknown {
  if (depth > 5) return r;
  if (typeof r === "string") { try { return payloadOf(JSON.parse(r), depth + 1); } catch { return r; } }
  if (Array.isArray(r) && r.every((b) => isObj(b) && b.type === "text")) return payloadOf(r.map((b) => (b as O).text).join(""), depth + 1);
  if (isObj(r) && Array.isArray(r.content) && !("items" in r)) return r.structuredContent ? payloadOf(r.structuredContent, depth + 1) : payloadOf(r.content, depth + 1);
  return r;
}
export const isErrorPayload = (r: unknown) => {
  const p = payloadOf(r);
  return (isObj(r) && r.isError === true) || (isObj(p) && (p.error === true || (typeof p.error === "string" && !p.data)));
};

const typeOf = (o: O): LoomType | undefined => {
  const t = str(o, "artifactType", "type", "objectType", "kind") ?? "";
  return /meeting/i.test(t) ? "meeting" : /video|async/i.test(t) ? "video" : undefined;
};
function durationOf(o: O): number | undefined {
  const ms = num(o, "durationMs", "durationInMs", "lengthMs");
  if (ms != null) return Math.round(ms / 1000);
  const s = num(o, "durationSec", "durationSeconds", "durationInSeconds", "duration", "length");
  return s != null ? Math.round(s > 100_000 ? s / 1000 : s) : undefined; // a bare "duration" over a day is ms
}
/** One listed recording, or null if this object isn't one (needs an ARI or a Loom URL). */
export function toRecording(o: O, now = Date.now()): Omit<Recording, "taskId"> | null {
  const ari = str(o, "ari", "id", "objectAri", "videoAri");
  const url0 = str(o, "url", "shareUrl", "shareLink", "link", "webUrl");
  const ariOk = ari && LOOM_ARI.test(ari) ? ari : undefined;
  if (!ariOk && !(url0 && /loom\.com/i.test(url0))) return null;
  const id = videoIdOf(url0 ?? "") ?? videoIdOf(ariOk ?? "");
  const url = url0 && /^https:\/\/[^\s<>"]+$/.test(url0) ? url0 : id ? shareUrl(id) : "";
  if (!url && !ariOk) return null;
  const owner = nested(o, "owner", "createdBy", "creator", "author");
  const comps = o.availableComponents;
  return {
    ari: ariOk ?? url, ...(id && { id }), url: url || (id ? shareUrl(id) : ""),
    title: str(o, "title", "name") ?? "Loom recording",
    ...((str(o, "createdAt", "created", "createdDate", "recordedAt") ?? "") && { created: str(o, "createdAt", "created", "createdDate", "recordedAt") }),
    ...(durationOf(o) != null && { durationSec: durationOf(o) }),
    ...(typeOf(o) && { type: typeOf(o) }),
    ...((owner ? str(owner, "name", "displayName", "email") : str(o, "ownerName", "creatorName")) && { owner: owner ? str(owner, "name", "displayName", "email") : str(o, "ownerName", "creatorName") }),
    ...(textOf(o.descriptionSummary ?? o.summary ?? o.description) && { summary: clip(textOf(o.descriptionSummary ?? o.summary ?? o.description)!, 1200) }),
    ...(Array.isArray(comps) && { components: comps.filter((x): x is string => typeof x === "string") }),
    seen: now,
  };
}
/** The recordings in a listLoomObjects page, and its pagination. */
export function parseList(r: unknown): { items: Omit<Recording, "taskId">[]; hasNextPage: boolean; nextOffset?: number } | null {
  const p = payloadOf(r);
  let env: O | undefined;
  walk(p, (o) => { if (!env && Array.isArray(o.items)) env = o; });
  if (!env) return null;
  const items = (env.items as unknown[]).filter(isObj).map((o) => toRecording(o)).filter((x): x is Omit<Recording, "taskId"> => !!x);
  const next = num(env, "nextOffset");
  return { items, hasNextPage: env.hasNextPage === true, ...(next != null && { nextOffset: next }) };
}

/** Readable text from a string, a rich-text-ish object or a list of them. */
export function textOf(x: unknown, depth = 0): string | undefined {
  if (depth > 6 || x == null) return undefined;
  if (typeof x === "string") return x.trim() || undefined;
  if (Array.isArray(x)) { const parts = x.map((y) => textOf(y, depth + 1)).filter(Boolean); return parts.length ? parts.join("\n") : undefined; }
  if (!isObj(x)) return undefined;
  const direct = str(x, "markdown", "text", "content", "body", "summary", "value", "plainText");
  if (direct) return direct;
  for (const k of ["sections", "blocks", "paragraphs", "items", "content", "children"]) { const t = textOf(x[k], depth + 1); if (t) return t; }
  return undefined;
}
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n).trimEnd() + "…" : s);
/** "01:02:03" / "1:23" / seconds / ms → seconds. */
function secondsOf(o: O): number | undefined {
  const ms = num(o, "startMs", "startTimeMs", "offsetMs", "timestampMs", "startTimeInMs");
  if (ms != null) return Math.round(ms / 1000);
  const s = num(o, "start", "startTime", "startSec", "startSeconds", "offset", "timestamp", "time");
  if (s != null) return Math.round(s);
  const t = str(o, "start", "startTime", "timestamp", "time");
  const m = t?.match(/^(?:(\d+):)?(\d{1,2}):(\d{2})(?:\.\d+)?$/);
  return m ? (+(m[1] ?? 0)) * 3600 + +m[2] * 60 + +m[3] : undefined;
}
const speakerOf = (o: O) => {
  const s = nested(o, "speaker", "participant", "user");
  return s ? str(s, "name", "displayName") : str(o, "speaker", "speakerName", "participantName", "name");
};
function linesOf(x: unknown): TranscriptLine[] {
  if (typeof x === "string") return x.trim() ? [{ text: x.trim() }] : [];
  const arr = Array.isArray(x) ? x : isObj(x) ? (["segments", "phrases", "items", "entries", "lines", "utterances", "sentences"].map((k) => x[k]).find(Array.isArray) as unknown[] | undefined) : undefined;
  if (!arr) { const t = isObj(x) ? str(x, "text", "content", "markdown") : undefined; return t ? [{ text: t }] : []; }
  const out: TranscriptLine[] = [];
  for (const s of arr) {
    if (typeof s === "string") { if (s.trim()) out.push({ text: s.trim() }); continue; }
    if (!isObj(s)) continue;
    const text = str(s, "text", "content", "value", "phrase", "sentence") ?? (Array.isArray(s.words) ? s.words.map((w) => (isObj(w) ? str(w, "text", "word") : typeof w === "string" ? w : "")).filter(Boolean).join(" ") : "");
    if (!text) continue;
    const at = secondsOf(s), speaker = speakerOf(s);
    out.push({ text, ...(at != null && { at }), ...(speaker && { speaker }) });
  }
  return out;
}
function actionItemsOf(x: unknown): ActionItem[] {
  const arr = Array.isArray(x) ? x : isObj(x) ? (["items", "actionItems", "tasks"].map((k) => x[k]).find(Array.isArray) as unknown[] | undefined) : undefined;
  if (!arr) { const t = textOf(x); return t ? t.split(/\n+/).map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)]|\[ ?\])\s*/, "").trim()).filter(Boolean).map((text) => ({ text })) : []; }
  return arr.map((a): ActionItem | null => {
    if (typeof a === "string") return a.trim() ? { text: a.trim() } : null;
    if (!isObj(a)) return null;
    const text = str(a, "text", "title", "description", "content", "summary");
    if (!text) return null;
    const who = nested(a, "assignee", "owner", "assignedTo");
    const owner = who ? str(who, "name", "displayName", "email") : str(a, "assignee", "owner", "assigneeName", "assignedTo");
    const due = str(a, "dueDate", "due", "dueAt");
    return { text, ...(owner && { owner }), ...(due && { due }) };
  }).filter((x): x is ActionItem => !!x);
}
function commentsOf(x: unknown): LoomContent["comments"] {
  const arr = Array.isArray(x) ? x : isObj(x) ? (["items", "comments", "interactions"].map((k) => x[k]).find(Array.isArray) as unknown[] | undefined) : undefined;
  return (arr ?? []).filter(isObj).map((c) => {
    const text = str(c, "body", "text", "content");
    if (!text) return null;
    const a = nested(c, "author", "user", "createdBy");
    const author = a ? str(a, "name", "displayName") : str(c, "authorName", "author");
    const ms = num(c, "timestampMs", "videoTimestampMs");
    return { text, ...(author && { author }), ...(ms != null && { at: Math.round(ms / 1000) }) };
  }).filter((x): x is NonNullable<typeof x> => !!x);
}

/** The value of a component, wherever the response put it: { transcript: … }, { components: { transcript } }, { transcript: { data } }. */
function component(o: O, name: string): unknown {
  const holders = [o, nested(o, "result", "content", "data") ?? {}, nested(o, "components", "expanded") ?? {}];
  for (const h of holders) {
    const v = h[name];
    if (v == null) continue;
    if (isObj(v) && ("data" in v || "value" in v || "items" in v || "segments" in v || "text" in v || "markdown" in v)) {
      return v.data ?? v.value ?? v;
    }
    return v;
  }
  return undefined;
}
/** Cursors for more of a component, from any { nextCursor } in the response (passed back verbatim as resume). */
export function cursorsOf(r: unknown): string[] {
  const out = new Set<string>();
  walk(payloadOf(r), (o) => { for (const k of ["nextCursor", "resumeCursor", "cursor"]) if (typeof o[k] === "string" && o[k]) out.add(o[k] as string); });
  return [...out];
}

/** Per-recording content in a getLoomObjectsContent response, keyed by the identifier it answers (ARI or URL). */
export function parseContent(r: unknown): { key: string; ari?: string; url?: string; title?: string; error?: string; brief?: string; actionItems: ActionItem[]; transcript: TranscriptLine[]; comments: NonNullable<LoomContent["comments"]> }[] {
  const p = payloadOf(r);
  const results: O[] = [];
  walk(p, (o) => { for (const k of ["results", "objects", "items"]) if (Array.isArray(o[k]) && !results.length) results.push(...(o[k] as unknown[]).filter(isObj)); });
  if (!results.length && isObj(p)) results.push(isObj(p.data) ? p.data : p);
  return results.map((o) => {
    const inner = nested(o, "result", "object", "content", "data") ?? o;
    const key = str(o, "identifier", "ari", "id", "url") ?? str(inner, "ari", "id", "url") ?? "";
    const status = str(o, "status") ?? "";
    const err = /error|fail|not.?found|denied|forbidden/i.test(status) ? (str(o, "error", "message", "reason") ?? status) : (typeof o.error === "string" ? o.error : undefined);
    const brief = textOf(component(inner, "agentBrief") ?? component(o, "agentBrief"));
    return {
      key, ari: [str(inner, "ari"), str(o, "ari"), key].find((x) => x && LOOM_ARI.test(x)),
      url: str(inner, "url", "shareUrl") ?? (/loom\.com/.test(key) ? key : undefined),
      title: str(inner, "title", "name"),
      ...(err && { error: err }), ...(brief && { brief }),
      actionItems: actionItemsOf(component(inner, "actionItems") ?? component(o, "actionItems")),
      transcript: linesOf(component(inner, "transcript") ?? component(o, "transcript")),
      comments: commentsOf(component(inner, "comments") ?? component(o, "comments")) ?? [],
    };
  });
}

// ---------- transcript text ----------
const clock = (s: number) => { const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return `${h ? h + ":" : ""}${h ? String(m).padStart(2, "0") : m}:${String(x).padStart(2, "0")}`; };
/** "[1:23] Ana: …" lines, a speaker's consecutive lines merged. Cut at maxChars (on a line boundary). */
export function transcriptText(lines: TranscriptLine[], maxChars = Infinity): { text: string; truncated: boolean } {
  const merged: TranscriptLine[] = [];
  for (const l of lines) {
    const last = merged[merged.length - 1];
    if (last && l.speaker && last.speaker === l.speaker && last.text.length < 1500) last.text += " " + l.text;
    else merged.push({ ...l });
  }
  let text = "", truncated = false;
  for (const l of merged) {
    const line = `${l.at != null ? `[${clock(l.at)}] ` : ""}${l.speaker ? l.speaker + ": " : ""}${l.text}\n`;
    if (text.length + line.length > maxChars) { truncated = true; break; }
    text += line;
  }
  return { text: text.trimEnd(), truncated };
}
/** Add a page of transcript lines, skipping ones already there (a resumed call can repeat its first segment). */
export function appendLines(have: TranscriptLine[], more: TranscriptLine[]) {
  const seen = new Set(have.map((l) => `${l.at ?? ""}|${l.text}`));
  for (const l of more) { const k = `${l.at ?? ""}|${l.text}`; if (!seen.has(k)) { seen.add(k); have.push(l); } }
  return have;
}

// ---------- recording → meeting task ----------
const words = (s: string) => new Set(s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)));
const STOP = new Set(["the", "and", "with", "for", "meeting", "call", "sync", "loom", "recording", "zoom", "weekly", "intro"]);
const overlap = (a: string, b: string) => { const A = words(a), B = words(b); let n = 0; for (const w of A) if (B.has(w)) n++; return A.size && B.size ? n / Math.min(A.size, B.size) : 0; };
/**
 * The meeting task a recording belongs to: a calendar meeting (task.meeting) running when the recording started (from 10 min
 * before to its end), the closest start winning, titles breaking ties. Without a start time, a same-day meeting whose title matches.
 */
export function matchMeeting(S: Pick<State, "tasks">, r: Pick<Recording, "created" | "title" | "durationSec">): Task | undefined {
  if (!r.created) return undefined;
  const t = Date.parse(r.created);
  if (!isFinite(t)) return undefined;
  const meetings = S.tasks.filter((x) => x.meeting?.start && x.meeting.end);
  const timed = meetings.map((x) => ({ x, s: Date.parse(x.meeting!.start), e: Date.parse(x.meeting!.end) }))
    .filter(({ s, e }) => t >= s - 10 * 60_000 && t <= e)
    .sort((a, b) => Math.abs(a.s - t) - Math.abs(b.s - t) || overlap(b.x.title, r.title) - overlap(a.x.title, r.title));
  if (timed.length === 1 || (timed.length > 1 && Math.abs(timed[0].s - t) < Math.abs(timed[1].s - t))) return timed[0].x;
  if (timed.length > 1) return timed.sort((a, b) => overlap(b.x.title, r.title) - overlap(a.x.title, r.title))[0].x;
  const day = new Date(t).toDateString();
  const sameDay = meetings.filter((x) => new Date(x.meeting!.start).toDateString() === day).map((x) => ({ x, o: overlap(x.title, r.title) })).filter((m) => m.o >= 0.5).sort((a, b) => b.o - a.o);
  return sameDay[0]?.x;
}
/** The window (ISO) to look for a meeting task's recording in: its start minus 15 min to its end plus 3 h (processing). */
export function windowFor(t: Task): { from: string; to: string } | null {
  if (!t.meeting?.start) return null;
  const s = Date.parse(t.meeting.start), e = Date.parse(t.meeting.end || t.meeting.start);
  if (!isFinite(s)) return null;
  return { from: new Date(s - 15 * 60_000).toISOString(), to: new Date((isFinite(e) ? e : s) + 3 * 3600_000).toISOString() };
}
