// notes: Confluence as a notes home base. Client-safe types and helpers (no Node, no Agent SDK).
//
//   notes          types (Note, NoteKind), NOTE_KINDS, notesFor
//   notes/server   mirrorNotes (Confluence → notes + action items), fileInbox (drop folder / Slack channel → Confluence pages)
//   notes/react    <NotesSection>, <NoteRow>
//   notes/styles.css

export type NoteKind = "meeting" | "account" | "person" | "daily";
export const NOTE_KIND_LIST: NoteKind[] = ["meeting", "account", "person", "daily"];
export const NOTE_KINDS: Record<NoteKind, string> = { meeting: "Meeting", account: "Account", person: "Person", daily: "Daily log" };

/**
 * A note mirrored from a Confluence page. Confluence is the source of truth: a sync rewrites these from the pages.
 * `accountId`, `people` and `taskId` are ids in the host app (validated against what the host passed in).
 */
export type Note = {
  id: string; pageId: string; title: string; kind: NoteKind; url: string;
  date?: string | null; // YYYY-MM-DD: the meeting or day it's about
  version?: number; updated?: string; // the Confluence page version and when it last changed
  summary?: string; // plain text, a few sentences
  accountId?: string | null; people?: string[]; taskId?: string | null; // taskId: the meeting it's the notes for
  created: number; synced: number;
};

export type NotesBy = { taskId?: string; accountId?: string; personId?: string };

/** Notes linked to a task (its meeting notes), an account or a person; newest first. */
export function notesFor(notes: Note[] | undefined, by: NotesBy): Note[] {
  return (notes ?? [])
    .filter((n) => (by.taskId && n.taskId === by.taskId) || (by.accountId && n.accountId === by.accountId) || (by.personId && n.people?.includes(by.personId)))
    .sort((a, b) => (b.date ?? b.updated ?? "").localeCompare(a.date ?? a.updated ?? ""));
}

// ---------- synced notes: one source document, copies in other apps ----------
//
// A synced note has one source (a Confluence page, Google Doc, Google Sheet, Slack canvas or Slack file) and copies in the other
// apps. Each source app's sync (confluence, gdoc, gsheet, slack) reads the source and pushes it to the copies, creating them when
// asked. A copy edited by someone since the last sync is flagged as a conflict instead of being overwritten.

export type DocApp = "confluence" | "gdoc" | "gslides" | "gsheet" | "canvas" | "slackfile" | "slackchannel";
/** The syncs, by where the source lives: /confluence-sync, /docs-sync, /sheets-sync, and /slack-sync (canvases and files). */
export type DocSource = "confluence" | "gdoc" | "gsheet" | "slack";
/**
 * `writable`: the sync can write copies there. `syncable`: it can be a synced source (Slides can be read, outline and speaker
 * notes, but aren't a synced source yet; Slack channels are read for their name and recent messages, to link and track them).
 */
export const DOC_APPS: Record<DocApp, { label: string; source: DocSource; writable: boolean; syncable?: false }> = {
  confluence: { label: "Confluence", source: "confluence", writable: true },
  gdoc: { label: "Google Doc", source: "gdoc", writable: true },
  gslides: { label: "Google Slides", source: "gdoc", writable: false, syncable: false },
  gsheet: { label: "Google Sheet", source: "gsheet", writable: true },
  canvas: { label: "Slack canvas", source: "slack", writable: true },
  slackfile: { label: "Slack file", source: "slack", writable: false },
  slackchannel: { label: "Slack channel", source: "slack", writable: false, syncable: false },
};
export const DOC_SOURCES: Record<DocSource, string> = { confluence: "Confluence", gdoc: "Google Docs", gsheet: "Google Sheets", slack: "Slack" };
export const WRITABLE_APPS = (Object.keys(DOC_APPS) as DocApp[]).filter((a) => DOC_APPS[a].writable);
export const SYNCABLE_APPS = (Object.keys(DOC_APPS) as DocApp[]).filter((a) => DOC_APPS[a].syncable !== false);

/** A document in one app. `id` is empty for a copy that the next sync creates. */
export type DocRef = {
  app: DocApp; id: string; url: string; title?: string;
  site?: string; // confluence: the site host
  range?: string; // gsheet: A1 range to read and write (default: the first sheet, A1:Z1000)
  parent?: string; // a copy to create: Confluence parent page id, or Drive folder id
};
export type CopyStatus = "new" | "ok" | "conflict" | "error";
export type SyncCopy = DocRef & {
  key: string; // stable id for this copy within its note
  status: CopyStatus; error?: string;
  hash?: string; // the copy's content as read back after the last write (to spot edits made there)
  srcHash?: string; // the source content that write came from (to skip copies that are already current)
  force?: boolean; // the next sync overwrites it even if it was edited (cleared after a write)
  syncedAt?: number;
};
export type SyncedNote = {
  id: string; title: string;
  source: DocRef & { hash?: string; readAt?: number; error?: string };
  copies: SyncCopy[];
  accountId?: string | null; people?: string[];
  paused?: boolean; created: number; lastRun?: number;
};

const ID = /^[A-Za-z0-9_-]{10,}$/;
/**
 * Recognize a document link: Confluence pages, Google Docs, Slides and Sheets, Slack canvases, files and channels. Null when it
 * isn't one. A bare Slack file id (F…) counts as a file. Channel links: /archives/C…, or app.slack.com/client/T…/C… (a message
 * permalink, /archives/C…/p…, isn't a channel). DMs (D…) aren't channels.
 */
export function parseDocUrl(raw: string): DocRef | null {
  const s = raw.trim();
  if (/^F[A-Z0-9]{8,}$/.test(s)) return { app: "slackfile", id: s, url: s };
  let u: URL;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== "https:") return null;
  const host = u.hostname.toLowerCase(), p = u.pathname;
  if (host === "docs.google.com") {
    const m = p.match(/^\/(document|spreadsheets|presentation)\/d\/([^/]+)/);
    if (!m || !ID.test(m[2])) return null;
    const app = m[1] === "document" ? "gdoc" : m[1] === "presentation" ? "gslides" : "gsheet";
    return { app, id: m[2], url: `https://docs.google.com/${m[1]}/d/${m[2]}/edit` };
  }
  if (host.endsWith(".atlassian.net")) {
    const id = p.match(/\/wiki\/(?:spaces\/[^/]+\/)?pages\/(?:edit-v2\/)?(\d+)/)?.[1] ?? (p.endsWith("/viewpage.action") ? u.searchParams.get("pageId") : null);
    return id && /^\d+$/.test(id) ? { app: "confluence", id, url: `https://${host}/wiki/pages/viewpage.action?pageId=${id}`, site: host } : null;
  }
  if (host.endsWith(".slack.com")) {
    const canvas = p.match(/^\/(?:docs\/[A-Z0-9]+|canvas)\/(F[A-Z0-9]{8,})/)?.[1];
    if (canvas) return { app: "canvas", id: canvas, url: s };
    const file = p.match(/^\/files\/[A-Z0-9]+\/(F[A-Z0-9]{8,})/)?.[1];
    if (file) return { app: "slackfile", id: file, url: s };
    const ch = p.match(/^\/archives\/([CG][A-Z0-9]{8,})\/?$/)?.[1];
    if (ch) return { app: "slackchannel", id: ch, url: `https://${host}/archives/${ch}` };
  }
  if (host === "app.slack.com") {
    const ch = p.match(/^\/client\/T[A-Z0-9]+\/([CG][A-Z0-9]{8,})\/?$/)?.[1];
    if (ch) return { app: "slackchannel", id: ch, url: s };
  }
  return null;
}

// ---------- questions benbot asks on notes ----------
//
// benbot can ask a question about a note page: during the notes sync (a gap it noticed while reading) or from chat. Each question is
// posted on the Confluence page as a highlighted inline comment on the passage it's about, and shows in Tasks as a ghost form. Ben
// answers either way: fill the form, or reply to the comment. When he does, the model benbot picked when it asked applies the answer
// (smallest first). Past Opus there's no bigger model to try: the question becomes a ghost task for Ben instead.

/** Models that can apply an answer, smallest first. "task": nothing applies it; it's proposed as a task for Ben. */
export const ANSWER_MODELS = ["haiku", "sonnet", "opus"] as const;
export type AnswerModel = (typeof ANSWER_MODELS)[number];
export type AnswerPlan = AnswerModel | "task";
export const ANSWER_MODEL_IDS: Record<AnswerModel, string> = { haiku: "claude-haiku-5-5", sonnet: "claude-sonnet-5-5", opus: "claude-opus-5-5" };
export const ANSWER_MODEL_LABELS: Record<AnswerPlan, string> = { haiku: "Haiku", sonnet: "Sonnet", opus: "Opus", task: "A task for you" };
/** The next step up when a model can't apply an answer: Haiku → Sonnet → Opus → a task. */
export const escalate = (m: AnswerPlan): AnswerPlan => (m === "haiku" ? "sonnet" : m === "sonnet" ? "opus" : "task");

export type QuestionField = {
  key: string; label: string;
  kind: "text" | "longtext" | "choice" | "date" | "yesno";
  options?: string[]; // choice
  required?: boolean;
};
export type QuestionStatus =
  | "pending" // not posted on the page yet
  | "open" // posted; waiting for Ben
  | "answered" // Ben answered; waiting to be applied
  | "applied" // a model applied it
  | "task" // proposed as a ghost task instead
  | "failed" | "dismissed";
export type NoteQuestion = {
  id: string; key: string; // key: stable, de-duplicates across syncs ("q:<pageId>:<hash>")
  pageId: string; pageUrl: string; pageTitle: string; noteId?: string; site?: string;
  question: string; why?: string;
  anchor?: string; // exact text on the page the comment highlights (none: a page comment)
  fields: QuestionField[];
  plan: AnswerPlan; planWhy?: string; // chosen when asked
  effect: "edit-note" | "reply"; // what applying does: edit the passage, or only reply on the comment
  status: QuestionStatus;
  commentId?: string; commentUrl?: string; ownReplies?: string[]; // replies the app posted (so they aren't read as answers)
  answer?: Record<string, string>; answeredVia?: "tasks" | "confluence"; answeredAt?: number;
  result?: { model: AnswerPlan; tried: AnswerPlan[]; summary: string; edited: boolean; at: number };
  error?: string; fails?: number; // fails: times posting the comment failed (after 3 it stays answerable in Tasks only)
  askedBy: "notes-sync" | "benbot"; created: number;
};
export const openQuestions = (qs: NoteQuestion[] | undefined) => (qs ?? []).filter((q) => q.status === "pending" || q.status === "open");
