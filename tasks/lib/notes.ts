// Confluence notes ↔ Tasks (server only): the Tasks side of the `notes` package (../notes). Part of the 06:00 daily sync
// (/notes-sync), and runnable on its own (Sync › Notes sync, POST /api/notes, the sync_notes tool).
//
// Each run:
//   1. Inbox (notes/server fileInbox): new Loom meeting recordings, files in the drop folder (granola-inbox/ by default) and,
//      if set, messages in a Slack channel are written up as Confluence pages: a meeting page, an entry on the account page,
//      or today's Daily Log. A failing inbox doesn't stop the rest.
//   2. Mirror (notes/server mirrorNotes): new and changed pages become Notes (State.notes) linked to the account, people and
//      meeting task, and open action items the user owns become ghost tasks (source "notes"). Pages gone from Confluence
//      are dropped when the listing was complete.
//   3. Reminders: a customer meeting (one linked to an account) from yesterday or earlier today with no notes page becomes a
//      ghost task to file its notes, once per meeting.
//
// Settings (.env.local, all optional): NOTES_SYNC=off, NOTES_REMIND=off, NOTES_TAG (default "notes"), plus the package's:
//   NOTES_SITE, NOTES_ROOT, NOTES_SECTIONS, NOTES_MAX, NOTES_SYNC_MODEL, NOTES_INBOX (folder, or "off"), NOTES_LOOM=off,
//   NOTES_SLACK_CHANNEL, NOTES_INBOX_MAX. See ../notes/README.md.
import { promises as fs } from "fs";
import path from "path";
import { configFromEnv, fileInbox, inboxStatus, mirrorNotes, explain, type InboxResult, type MirrorResult, type NotesContext } from "notes/server";
import { esc } from "./gcal";
import { mdToHtml } from "./markdown";
import { addDays, normTag, uid, type Note, type State, type Suggestion } from "./model";
import { load, mutate } from "./serverStore";
import { markStart } from "./jobClock";
import { sameAction } from "./transcript";

const DATA_DIR = path.dirname(process.env.TASKS_FILE || path.join(process.cwd(), "data", "tasks.json"));
const cfg = () => ({
  enabled: !/^(off|false|0|no)$/i.test(process.env.NOTES_SYNC ?? ""),
  remind: !/^(off|false|0|no)$/i.test(process.env.NOTES_REMIND ?? ""),
  tag: normTag(process.env.NOTES_TAG ?? "notes"),
  pkg: configFromEnv(process.env, { inboxDir: path.join(process.cwd(), "granola-inbox"), stateDir: DATA_DIR }),
});

// ---------- run log ----------
const META = path.join(DATA_DIR, "notes-sync.json");
export type NotesResult = {
  at: string; dryRun?: boolean; pages: number; read: number; created: number; updated: number; removed: number;
  suggested: number; reminders: number; rejected: number; titles?: string[]; suggestedTitles?: string[];
  inbox?: { filed: string[]; skipped: string[]; error?: string };
  note?: string; costUsd?: number;
};
type Meta = { lastRun?: string; last?: NotesResult; lastError?: string; lastErrorAt?: string };
const readMeta = async (): Promise<Meta> => { try { return JSON.parse(await fs.readFile(/*turbopackIgnore: true*/ META, "utf8")); } catch { return {}; } };
const writeMeta = async (m: Meta) => { await fs.mkdir(DATA_DIR, { recursive: true }); await fs.writeFile(/*turbopackIgnore: true*/ META, JSON.stringify(m, null, 2)); };

export async function notesStatus() {
  const c = cfg(), S = await load();
  const notes = S.notes ?? [];
  const pending = (S.suggestions ?? []).filter((x) => x.source === "notes" && x.status === "pending").length;
  return {
    enabled: c.enabled, site: c.pkg.site, root_page: c.pkg.root, root_url: `https://${c.pkg.site}/wiki/pages/viewpage.action?pageId=${c.pkg.root}`,
    max_per_run: c.pkg.maxPages, tag: c.tag || null, model: c.pkg.model, reminders: c.remind,
    notes: notes.length, by_kind: Object.fromEntries((["meeting", "account", "person", "daily"] as const).map((k) => [k, notes.filter((n) => n.kind === k).length])),
    pending_ghost_tasks: pending, inbox: await inboxStatus(c.pkg).catch((e) => ({ error: explain(e) })),
    running: !!g.__notesRunning, ...(await readMeta()),
  };
}

/** What Tasks knows, for linking notes: accounts, people, and meetings from the last 30 days to the next 14. */
function contextOf(S: State): NotesContext {
  return {
    today: addDays(0),
    accounts: S.accounts.map((a) => ({ id: a.id, name: a.name, website: a.website ?? "" })),
    people: S.people.map((p) => ({ id: p.id, name: p.name, email: p.email ?? "", company: p.company ?? "" })),
    meetings: S.tasks.filter((t) => t.meeting && t.due && t.due >= addDays(-30) && t.due <= addDays(14))
      .map((t) => ({ id: t.id, title: t.title, date: t.due!, start: t.meeting!.start, guests: t.meeting!.guests ?? [] })),
  };
}

// ---------- applying the mirror ----------
export function applyMirror(S: State, r: Omit<MirrorResult, "costUsd">, now = Date.now()) {
  const c = cfg();
  const byPage = new Map((S.notes ?? []).map((n) => [n.pageId, n]));
  const notes = new Map(byPage);
  const keys = new Set((S.suggestions ?? []).map((x) => x.key));
  const meetings = new Map(S.tasks.filter((t) => t.meeting).map((t) => [t.id, t]));
  const createdT: string[] = [], updatedT: string[] = [], added: Suggestion[] = [];

  for (const p of r.pages) {
    const prev = byPage.get(p.pageId);
    const note: Note = {
      id: prev?.id ?? uid(), pageId: p.pageId, title: p.title, kind: p.kind, url: p.url, date: p.date,
      version: p.version ?? prev?.version, updated: p.updated, summary: p.summary, accountId: p.accountId,
      ...(p.people.length && { people: p.people }), taskId: p.taskId, created: prev?.created ?? now, synced: now,
    };
    notes.set(p.pageId, note);
    (prev ? updatedT : createdT).push(note.title);
  }
  for (const it of r.items) {
    if (keys.has(it.key) || added.some((x) => x.key === it.key)) continue; // already proposed or decided
    const note = notes.get(it.pageId)!;
    // Already proposed from the transcript pasted into this meeting ("Add Transcription", lib/transcript.ts):
    if (note.taskId && (S.suggestions ?? []).some((x) => x.key.startsWith(`transcript:${note.taskId}:`) && sameAction(x.title, it.text))) continue;
    const meeting = note.taskId ? meetings.get(note.taskId) : undefined;
    added.push({
      id: uid(), source: "notes", key: it.key, status: "pending", title: it.text,
      desc: mdToHtml([`**From** ${esc(note.title)}`, esc(note.summary ?? "")].filter(Boolean).join("\n\n")),
      why: `Action item in ${note.kind === "daily" ? "your daily log" : `your ${note.kind} notes`}${meeting ? ` from “${meeting.title}”` : ""}`.slice(0, 200),
      due: it.due, pri: it.priority, ...(it.effort && { loe: it.effort }), accountId: note.accountId ?? null,
      ...(note.people?.length && { people: note.people }), ...(c.tag && { tags: [c.tag] }),
      from: note.title, url: note.url, noteId: note.id, created: now,
    });
  }
  const removedT: string[] = [];
  if (r.complete) for (const [pid, n] of notes) if (!r.listed.has(pid)) { notes.delete(pid); removedT.push(n.title); }
  for (const [pid, n] of notes) { // pages that weren't re-read: keep their title in step with the listing
    const l = r.listed.get(pid);
    if (l && n.synced !== now && l.title !== n.title) notes.set(pid, { ...n, title: l.title });
  }
  return { state: { ...S, notes: [...notes.values()], suggestions: [...(S.suggestions ?? []), ...added] }, added, createdT, updatedT, removedT };
}

/** Customer meetings that ended (yesterday, or earlier today) with no notes page: a ghost task to file them, once each. */
export function applyReminders(S: State, now = new Date()) {
  const c = cfg();
  const keys = new Set((S.suggestions ?? []).map((x) => x.key));
  const noted = new Set((S.notes ?? []).map((n) => n.taskId).filter(Boolean));
  const added: Suggestion[] = [];
  for (const t of S.tasks) {
    if (!t.meeting || !t.accountId || !t.due || noted.has(t.id)) continue;
    const ended = new Date(t.meeting.end || t.meeting.start);
    if (!(t.due === addDays(-1) || (t.due === addDays(0) && ended < now))) continue;
    const key = `notes-missing:${t.id}`;
    if (keys.has(key)) continue;
    const acct = S.accounts.find((a) => a.id === t.accountId);
    added.push({
      id: uid(), source: "notes", key, status: "pending", title: `File notes for “${t.title}”`,
      desc: mdToHtml(`No notes page yet for **${esc(t.title)}**${acct ? ` (${esc(acct.name)})` : ""}. Paste your notes into \`/note\`, or drop them in the notes inbox folder.`),
      why: "Customer meeting with no notes in Confluence yet", due: addDays(0), pri: 3, loe: "s", accountId: t.accountId,
      ...(t.people?.length && { people: t.people }), ...(c.tag && { tags: [c.tag] }), from: t.title, created: Date.now(),
    });
  }
  return { state: added.length ? { ...S, suggestions: [...(S.suggestions ?? []), ...added] } : S, added };
}

// ---------- pasted transcripts ----------
const MAX_PASTE = 200_000;
/**
 * A Granola note or transcript pasted into a meeting task ("Add Transcription"): saved to the notes inbox as
 * "YYYY-MM-DD Title.md", with a header naming the meeting so the inbox files it on that meeting's page. Returns the file name.
 */
export async function addTranscript(taskId: string, text: string): Promise<{ file: string }> {
  const dir = cfg().pkg.inbox.dir;
  if (!dir) throw new Error("The notes inbox is off (NOTES_INBOX=off in .env.local).");
  const body = text.replace(/\r\n?/g, "\n").trim();
  if (!body) throw new Error("Nothing to add: the transcription is empty.");
  if (body.length > MAX_PASTE) throw new Error(`That's too long (${body.length.toLocaleString()} characters; the limit is ${MAX_PASTE.toLocaleString()}).`);
  const t = (await load()).tasks.find((x) => x.id === taskId);
  if (!t?.meeting) throw new Error("That task isn't a meeting.");
  const date = t.due ?? t.meeting.start.slice(0, 10);
  const time = new Date(t.meeting.start).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  const head = [
    `Meeting: ${t.title}`, `Date: ${date} ${time}`,
    ...(t.meeting.guests?.length ? [`Attendees: ${t.meeting.guests.join(", ")}`] : []),
    "Source: Granola notes pasted in Tasks", "",
  ].join("\n");
  const base = `${date} ${t.title}`.replace(/[\/\\:*?"<>|\x00-\x1f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
  await fs.mkdir(dir, { recursive: true });
  for (let i = 1; i < 100; i++) {
    const file = `${base}${i > 1 ? ` (${i})` : ""}.md`;
    try { await fs.writeFile(/*turbopackIgnore: true*/ path.join(dir, file), `${head}\n${body}\n`, { flag: "wx" }); return { file }; }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
  }
  throw new Error("Couldn't pick a file name in the notes inbox.");
}

/** Where a transcript file from addTranscript is: still waiting in the inbox, filed into Confluence, or skipped by the inbox. */
export async function transcriptFiling(file: string): Promise<{ state: "waiting" | "filed" | "skipped" | "unknown"; syncing: boolean }> {
  const dir = cfg().pkg.inbox.dir, syncing = !!g.__notesRunning;
  if (!dir || !file) return { state: "unknown", syncing };
  const has = async (sub: string) => (await fs.readdir(/*turbopackIgnore: true*/ path.join(dir, sub)).catch(() => [] as string[]))
    .some((n) => (sub ? n.endsWith(` ${file}`) : n === file));
  const state = (await has("")) ? "waiting" : (await has("filed")) ? "filed" : (await has("skipped")) ? "skipped" : "unknown";
  return { state, syncing };
}

// ---------- run ----------
/** Inbox → mirror → reminders. Throws (and records the error) when the mirror fails; inbox errors are reported, not thrown. */
export async function runNotes(opts: { dryRun?: boolean } = {}): Promise<NotesResult> {
  if (g.__notesRunning) return g.__notesRunning;
  const run = (async () => {
    try {
      const c = cfg();
      if (!c.enabled) throw new Error("Notes sync is off (NOTES_SYNC=off in .env.local).");
      let inbox: InboxResult | null = null, inboxErr = "";
      if (!opts.dryRun) inbox = await fileInbox(c.pkg, contextOf(await load())).catch((e) => { inboxErr = explain(e); return null; });

      const S0 = await load();
      const known = Object.fromEntries((S0.notes ?? []).map((n) => [n.pageId, n.updated ?? ""]));
      const knownItems: Record<string, { key: string; title: string }[]> = {};
      for (const x of S0.suggestions ?? []) if (x.key.startsWith("notes:")) (knownItems[x.key.split(":")[1]] ??= []).push({ key: x.key, title: x.title });
      const r = await mirrorNotes(c.pkg, contextOf(S0), known, knownItems);

      let out!: ReturnType<typeof applyMirror>, rem!: ReturnType<typeof applyReminders>;
      const step = (s: State) => { out = applyMirror(s, r); rem = c.remind ? applyReminders(out.state) : { state: out.state, added: [] }; return rem.state; };
      if (opts.dryRun) step(S0); else await mutate(step, "notes-sync");

      const done: NotesResult = {
        at: new Date().toISOString(), ...(opts.dryRun && { dryRun: true }), pages: r.listed.size, read: r.pages.length,
        created: out.createdT.length, updated: out.updatedT.length, removed: out.removedT.length, suggested: out.added.length,
        reminders: rem.added.length, rejected: r.rejected,
        ...((out.createdT.length || out.updatedT.length) && { titles: [...out.createdT, ...out.updatedT] }),
        ...((out.added.length || rem.added.length) && { suggestedTitles: [...out.added, ...rem.added].map((x) => x.title) }),
        ...((inbox || inboxErr) && { inbox: { filed: inbox?.filed.map((f) => f.title) ?? [], skipped: inbox?.skipped.map((s) => `${s.name}: ${s.reason}`) ?? [], ...(inboxErr && { error: inboxErr }) } }),
        ...([inbox?.note, r.note].filter(Boolean).length && { note: [inbox?.note, r.note].filter(Boolean).join(" ") }),
        costUsd: (inbox?.costUsd ?? 0) + (r.costUsd ?? 0),
      };
      if (!opts.dryRun) {
        await writeMeta({ lastRun: addDays(0), last: done });
        console.log(`[notes-sync] inbox ${inbox ? `${inbox.filed.length} filed` : inboxErr ? "failed" : "empty"} · ${done.pages} pages · ${done.read} read · ${done.suggested + done.reminders} ghost tasks`);
      }
      return done;
    } catch (e) {
      const msg = explain(e);
      if (!opts.dryRun) await writeMeta({ ...(await readMeta()), lastRun: addDays(0), lastError: msg, lastErrorAt: new Date().toISOString() });
      throw new Error(msg);
    } finally {
      g.__notesRunning = undefined;
    }
  })();
  g.__notesRunning = run;
  markStart("notes");
  return run;
}

const g = globalThis as unknown as { __notesRunning?: Promise<NotesResult> };
