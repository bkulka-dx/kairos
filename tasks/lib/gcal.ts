// Google Calendar → Tasks sync (server only). Google Calendar is the source of truth for meeting tasks.
//
// Each run reads every event in a rolling window (today through GCAL_SYNC_DAYS ahead) through this machine's Claude Code
// login and the claude.ai Google Calendar connector, then reconciles: one task per meeting, due on the meeting's day.
//   - new meeting                   → task created (tagged GCAL_TAG, linked to matching People and Account)
//   - external guests               → added as People, their company as an Account if none matches (lib/contacts.ts)
//   - changed (title, time, day…)   → task's calendar-owned fields rewritten: title, due, description, meeting time
//   - deleted, cancelled, declined,
//     or moved out of the window    → task deleted
//   - marked Cancelled in the app   → not re-created (State.cancelledMeetings)
// Your own edits to fields the calendar doesn't own (priority, project, tags, comments, subtasks, done) are kept.
// Meetings before today are never touched, so past meeting tasks stay as history.
//
// Claude only drives the connector: a PostToolUse hook takes each raw list_events page straight from the tool, so no
// event passes through the model (cheap, and nothing gets mis-transcribed). If the read is incomplete in any way
// (connector missing, an error, a page not fetched) the run fails and nothing is changed — so a broken read can never
// look like "you have no meetings" and wipe your tasks.
//
// Settings (.env.local, all optional):
// Scheduling: there's no timer here. The 06:00 daily sync (lib/daily.ts → the /daily-sync skill) runs this through /google-sync.
//
// Settings (.env.local, all optional):
//   GCAL_SYNC_DAYS=14             window size in days, starting today
//   GCAL_CALENDAR=primary         calendar id (an email address) to sync
//   GCAL_INCLUDE_SOLO=false       also sync events with no other guests (focus blocks, reminders)
//   GCAL_TAG=meeting              tag for meeting tasks (empty for none)
//   GCAL_INTERNAL_DOMAINS=a.com   your company's domains, besides your own and your colleagues' (never become Accounts)
//   GCAL_PRIORITY=3               priority of new meeting tasks
//   GCAL_PROJECT=Name             put new meeting tasks in this project (default: Inbox)
//   GCAL_SYNC_MODEL=claude-sonnet-5-5
import { promises as fs } from "fs";
import path from "path";
import { query, type CanUseTool, type HookCallback } from "@anthropic-ai/claude-agent-sdk";
import { heldPrompt, waitForServers } from "./agentWait";
import { explain, trackQuery } from "benbot/server";
import { aiRun } from "./aiUsageStore";
import { esc, mdToHtml } from "./markdown";
import { addDays, normTag, uid, ymd, type State, type Task } from "./model";
import { removeTask } from "./ops";
import { internalDomains, upsertContacts, type Guest } from "./contacts";
import { load, mutate } from "./serverStore";
import { markStart } from "./jobClock";

const TOOL = "mcp__claude_ai_Google_Calendar__list_events";

const cfg = () => ({
  days: Math.min(60, Math.max(1, Number(process.env.GCAL_SYNC_DAYS) || 14)),
  calendar: process.env.GCAL_CALENDAR || "primary",
  includeSolo: process.env.GCAL_INCLUDE_SOLO === "true",
  tag: normTag(process.env.GCAL_TAG ?? "meeting"),
  pri: Math.min(4, Math.max(1, Number(process.env.GCAL_PRIORITY) || 3)),
  project: process.env.GCAL_PROJECT || "",
  model: process.env.GCAL_SYNC_MODEL || "claude-sonnet-5-5",
});

// ---------- run log ----------
const DATA_DIR = path.dirname(process.env.TASKS_FILE || path.join(process.cwd(), "data", "tasks.json"));
const META = path.join(DATA_DIR, "gcal-sync.json");
export type SyncResult = {
  at: string; from: string; to: string; dryRun?: boolean;
  events: number; meetings: number; created: number; updated: number; removed: number; unchanged: number;
  createdTitles?: string[]; updatedTitles?: string[]; removedTitles?: string[]; costUsd?: number;
  newPeople?: string[]; newAccounts?: string[]; // external guests added as People, and their companies as Accounts
};
type Meta = { lastRun?: string; lastAt?: string; last?: SyncResult; lastError?: string; lastErrorAt?: string };
const readMeta = async (): Promise<Meta> => { try { return JSON.parse(await fs.readFile(/*turbopackIgnore: true*/ META, "utf8")); } catch { return {}; } };
const writeMeta = async (m: Meta) => { await fs.mkdir(DATA_DIR, { recursive: true }); await fs.writeFile(/*turbopackIgnore: true*/ META, JSON.stringify(m, null, 2)); };

export async function syncStatus() {
  const c = cfg();
  return {
    schedule: "Runs with the daily sync (see daily_sync_status)", days: c.days, calendar: c.calendar, include_solo: c.includeSolo,
    tag: c.tag || null, model: c.model, running: !!g.__gcalRunning, ...(await readMeta()),
  };
}

// ---------- Google Calendar event shape (only the fields we use) ----------
type When = { dateTime?: string; date?: string; timeZone?: string };
type Attendee = { email?: string; displayName?: string; self?: boolean; organizer?: boolean; resource?: boolean; responseStatus?: string };
export type GEvent = {
  id: string; status?: string; eventType?: string; summary?: string; description?: string; location?: string;
  htmlLink?: string; hangoutLink?: string; updated?: string; start?: When; end?: When; recurringEventId?: string;
  attendees?: Attendee[]; organizer?: { email?: string; displayName?: string; self?: boolean };
  conferenceData?: { videoEntryPoint?: { uri?: string }; entryPoints?: { entryPointType?: string; uri?: string }[]; solutionName?: string; conferenceSolution?: { name?: string } };
};
type Page = { events: GEvent[]; nextPageToken?: string };

/** Pull the list_events payload out of whatever shape the SDK hands the hook (content blocks, a CallToolResult, a string). */
function parsePage(r: unknown): Page | null {
  if (typeof r === "string") { try { return parsePage(JSON.parse(r)); } catch { return null; } }
  if (Array.isArray(r)) {
    for (const b of r) { const p = parsePage(b && typeof b === "object" && "text" in b ? (b as { text: unknown }).text : b); if (p) return p; }
    return null;
  }
  if (!r || typeof r !== "object") return null;
  const o = r as Record<string, unknown>;
  if (Array.isArray(o.events)) return { events: o.events as GEvent[], nextPageToken: typeof o.nextPageToken === "string" && o.nextPageToken ? o.nextPageToken : undefined };
  if (o.isError) return null;
  return parsePage(o.structuredContent) ?? parsePage(o.content);
}

/** Same container shape as the original output, carrying a short note for the model instead of the events. */
function shrink(r: unknown, text: string): unknown {
  if (Array.isArray(r)) return [{ type: "text", text }];
  if (r && typeof r === "object" && "content" in r) return { content: [{ type: "text", text }] };
  return text;
}

// ---------- reading the calendar ----------
type Window = { from: string; to: string; start: string; end: string; timeZone: string };
const windowFor = (days: number): Window => {
  const from = addDays(0), to = addDays(days);
  return { from, to, start: `${from}T00:00:00`, end: `${to}T00:00:00`, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone };
};

async function readCalendar(w: Window): Promise<{ events: GEvent[]; costUsd?: number }> {
  const c = cfg();
  const args: Record<string, unknown> = {
    ...(c.calendar !== "primary" && { calendarId: c.calendar }),
    startTime: w.start, endTime: w.end, timeZone: w.timeZone, pageSize: 250, orderBy: "startTime",
  };
  const pages: { input: Record<string, unknown>; page: Page }[] = [];

  const capture: HookCallback = async (h) => {
    if (h.hook_event_name !== "PostToolUse" || h.tool_name !== TOOL) return {};
    const page = parsePage(h.tool_response);
    if (!page) return {};
    pages.push({ input: (h.tool_input ?? {}) as Record<string, unknown>, page });
    const note = JSON.stringify({ events_received: page.events.length, nextPageToken: page.nextPageToken ?? null });
    return { hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: shrink(h.tool_response, note) } };
  };

  const system = `You fetch the user's Google Calendar events for a sync job. Only read; never create, change, delete or respond to events.
1. The calendar tool is deferred: first call the ToolSearch tool with query "select:${TOOL}" to load it. Use real tool calls, never write calls out as text.
2. Call ${TOOL} with exactly these arguments:
${JSON.stringify(args)}
Each response tells you how many events arrived and the nextPageToken. If nextPageToken is not null, call the tool again with the same
arguments plus "pageToken" set to that token. Repeat until nextPageToken is null. Don't change any argument and don't add others.
When done, reply with one line: the number of pages fetched, or the error if the tool failed or isn't available.`;

  const canUseTool: CanUseTool = async (name, input) =>
    name === TOOL || name === "ToolSearch"
      ? { behavior: "allow", updatedInput: input }
      : { behavior: "deny", message: "This sync is read-only: only list_events is available." };

  const env: Record<string, string | undefined> = { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: "tasks-gcal-sync/0.1", MAX_MCP_OUTPUT_TOKENS: "500000" };
  delete env.ANTHROPIC_API_KEY; delete env.ANTHROPIC_AUTH_TOKEN; // claude.ai connectors need the Claude Code login

  // Hold the prompt until the Google Calendar connector is up (see lib/agentWait.ts).
  const held = heldPrompt("Fetch the events.");
  let costUsd: number | undefined, reply = "", connectErr = "";
  const q = query({
    prompt: held.prompt,
    options: {
      model: c.model, systemPrompt: system, maxTurns: 30, persistSession: false,
      tools: ["ToolSearch"], settingSources: [], strictMcpConfig: false, mcpServers: {}, // claude.ai connectors only
      canUseTool, permissionMode: "default", env,
      hooks: { PostToolUse: [{ matcher: TOOL, hooks: [capture] }] },
    },
  });
  trackQuery("gcal-sync", q, { model: c.model });
  waitForServers(q, [/google.?calendar/i]).catch(explain)
    .then((err) => { if (err) { connectErr = err; q.close(); } }).finally(held.release);

  try {
    for await (const m of q) {
      if (m.type !== "result") continue;
      costUsd = m.total_cost_usd;
      if (m.subtype !== "success") throw new Error(m.errors?.join("; ") || `Claude stopped (${m.subtype})`);
      if (m.is_error) throw new Error(m.result || "Claude returned an error");
      reply = m.result?.trim() ?? "";
    }
  } catch (e) { if (!connectErr) throw e; }
  if (connectErr) throw new Error(`Couldn't read Google Calendar, so nothing was changed. ${connectErr} Check it's connected in claude.ai settings (Settings › Connectors).`);

  // Only trust a complete read: the first page with exactly our range, and every page it pointed to.
  const same = (i: Record<string, unknown>) =>
    i.startTime === w.start && i.endTime === w.end && (i.calendarId ?? "primary") === (c.calendar === "primary" ? "primary" : c.calendar);
  const ours = pages.filter((p) => same(p.input));
  if (!ours.length) throw new Error(`Couldn't read Google Calendar, so nothing was changed.${reply ? " " + reply : ""} Check that the Google Calendar connector is connected in claude.ai settings.`);
  const first = ours.find((p) => !p.input.pageToken);
  const fetched = new Set(ours.map((p) => p.input.pageToken).filter(Boolean));
  const missing = ours.some((p) => p.page.nextPageToken && !fetched.has(p.page.nextPageToken));
  if (!first || missing) throw new Error("Google Calendar was only partly read (a page was skipped), so nothing was changed. Try again.");

  const byId = new Map<string, GEvent>();
  for (const p of ours) for (const e of p.page.events) if (e?.id) byId.set(e.id, e);
  return { events: [...byId.values()], costUsd };
}

// ---------- which events are meetings ----------
const others = (e: GEvent) => (e.attendees ?? []).filter((a) => !a.self && !a.resource);
export function isMeeting(e: GEvent, includeSolo: boolean) {
  if (e.status === "cancelled") return false;
  if (e.eventType && e.eventType !== "DEFAULT") return false; // out of office, focus time, working location, Gmail reservations
  if (!e.start?.dateTime || !e.end?.dateTime) return false; // all-day events
  if ((e.attendees ?? []).some((a) => a.self && a.responseStatus === "declined")) return false;
  return includeSolo || others(e).length > 0;
}

// ---------- event → task fields ----------
export { esc }; // lives in lib/markdown.ts (pure); re-exported for existing callers
const safeUrl = (u?: string) => (u && /^https?:\/\/[^\s<>"]+$/i.test(u) ? u.replace(/\(/g, "%28").replace(/\)/g, "%29") : undefined);
const link = (text: string, u?: string) => (safeUrl(u) ? `[${text}](${safeUrl(u)})` : "");
const nameOf = (a: { email?: string; displayName?: string }) => a.displayName || (a.email ?? "").split("@")[0] || "someone";
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

function joinLink(e: GEvent) {
  const cd = e.conferenceData;
  return safeUrl(cd?.videoEntryPoint?.uri) ?? safeUrl(cd?.entryPoints?.find((p) => p.entryPointType === "video")?.uri) ?? safeUrl(e.hangoutLink)
    ?? safeUrl(e.location?.trim()) ?? safeUrl(e.description?.match(/https:\/\/[\w.-]*zoom\.us\/j\/[^\s<>"]+/)?.[0]);
}

/** Event description (often HTML) → readable text, minus the dial-in boilerplate Zoom and Meet add. */
function descText(raw = "") {
  let s = raw.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|h\d)>/gi, "\n").replace(/<li[^>]*>/gi, "• ").replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, "&");
  s = s.replace(/─{5,}[\s\S]*─{5,}/g, "").replace(/-::~:~::~[\s\S]*$/g, "").replace(/\n{3,}/g, "\n\n").trim();
  return s.length > 2000 ? s.slice(0, 2000).trimEnd() + "…" : s;
}

function descFor(e: GEvent) {
  const start = e.start!.dateTime!, end = e.end!.dateTime!;
  const day = new Date(start).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  const org = e.organizer && !e.organizer.self ? ` · organized by ${esc(nameOf(e.organizer))}` : "";
  const guests = others(e).filter((a) => a.responseStatus !== "declined");
  const names = guests.slice(0, 12).map((a) => esc(nameOf(a))).join(", ") + (guests.length > 12 ? ` +${guests.length - 12} more` : "");
  const loc = e.location?.trim() && !safeUrl(e.location.trim()) ? `**Location** ${esc(e.location.trim())}` : "";
  const body = descText(e.description);
  return [
    `**${day} · ${timeOf(start)}–${timeOf(end)}**${org}`,
    [link("Join meeting", joinLink(e)), link("Open in Google Calendar", e.htmlLink)].filter(Boolean).join(" · "),
    loc,
    guests.length ? `**Guests (${guests.length})** ${names}` : "",
    body && "---",
    body && body.split(/\n{2,}/).map((p) => esc(p).replace(/\n/g, "  \n")).join("\n\n"),
  ].filter(Boolean).join("\n\n");
}

/** People in the app whose email is on the invite, and the account they (or the guests' email domain) point to. */
const links = (S: State, e: GEvent) => matchEmails(S, others(e).map((a) => a.email ?? ""));

/** People whose email is in `list`, and the account they, an account contact, or an account website's domain point to. */
export function matchEmails(S: State, list: string[]) {
  const emails = new Set(list.map((x) => x.trim().toLowerCase()).filter(Boolean));
  const people = S.people.filter((p) => p.email && emails.has(p.email.toLowerCase()));
  const domains = new Set([...emails].map((m) => m.split("@")[1]));
  const host = (u?: string) => { try { return u ? new URL(/^https?:/.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, "") : ""; } catch { return ""; } };
  const acct = people.find((p) => p.accountId)?.accountId
    ?? S.accounts.find((a) => a.contacts.some((c) => c.email && emails.has(c.email.toLowerCase())))?.id
    ?? S.accounts.find((a) => host(a.website) && domains.has(host(a.website)))?.id;
  return { people: people.map((p) => p.id), accountId: acct ?? null };
}

const guestEmails = (e: GEvent) => {
  const xs = [...new Set(others(e).filter((a) => a.responseStatus !== "declined").map((a) => (a.email ?? "").trim().toLowerCase()).filter(Boolean))].sort();
  return xs.length ? xs : undefined;
};

const calFields = (e: GEvent, calendar: string) => ({
  title: e.summary?.trim() || "(No title)",
  due: ymd(new Date(e.start!.dateTime!)),
  desc: mdToHtml(descFor(e)),
  meeting: {
    id: e.id, calendar, start: e.start!.dateTime!, end: e.end!.dateTime!, url: e.htmlLink, join: joinLink(e), updated: e.updated, ...(e.recurringEventId && { recurring: true }),
    guests: guestEmails(e), // for rules that match on who's on the call (lib/rules.ts)
  },
});

/** Accepted (or not yet answered) guests other than you, with their invite display names. */
const guestsOf = (e: GEvent): Guest[] => others(e).filter((a) => a.responseStatus !== "declined" && a.email).map((a) => ({ email: a.email!.trim().toLowerCase(), name: a.displayName }));
/** Your own addresses, as the calendar shows them (to tell your company's domain from external ones). */
const selfEmails = (events: GEvent[], calendar: string) => [...new Set([
  ...events.flatMap((e) => [...(e.attendees ?? []).filter((a) => a.self).map((a) => a.email ?? ""), e.organizer?.self ? e.organizer.email ?? "" : ""]),
  calendar.includes("@") ? calendar : "",
].map((x) => x.trim().toLowerCase()).filter(Boolean))];
const meetingContext = (e: GEvent) => `“${e.summary?.trim() || "a meeting"}” (${new Date(e.start!.dateTime!).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })})`;

// ---------- reconcile ----------
export function applySync(S: State, events: GEvent[], w: { from: string; to: string }) {
  const c = cfg();
  const internal = internalDomains(S, selfEmails(events, c.calendar));
  const newPeople: string[] = [], newAccounts: string[] = [];
  /** External guests → People + Accounts (created as needed), into `state`. */
  const contactsFor = (e: GEvent) => {
    const x = upsertContacts(state, guestsOf(e), internal, meetingContext(e));
    state = x.state; newPeople.push(...x.createdPeople); newAccounts.push(...x.createdAccounts);
    return x;
  };
  const proj = c.project ? S.projects.find((p) => p.name.toLowerCase() === c.project.toLowerCase()) : undefined;
  const wanted = new Map(events.filter((e) => isMeeting(e, c.includeSolo)).map((e) => [e.id, e]));
  const inWindow = (t: Task) => { const d = t.meeting ? ymd(new Date(t.meeting.start)) : t.due ?? ""; return d >= w.from && d < w.to; };
  const r = { created: [] as string[], updated: [] as string[], removed: [] as string[], unchanged: 0 };
  const seen = new Set<string>();
  let state = S;

  for (const t of S.tasks) {
    if (!t.meeting || t.meeting.calendar !== c.calendar) continue;
    const e = wanted.get(t.meeting.id);
    if (!e || seen.has(e.id)) {
      // Gone from the calendar (or a duplicate). Past meetings are history: leave them alone.
      if (!inWindow(t)) continue;
      state = removeTask(state, t.id);
      r.removed.push(t.title);
      continue;
    }
    seen.add(e.id);
    // Calendar-owned fields, plus people for guests who joined the invite since the last sync (all of them the first
    // time guests are recorded) and the account if the task has none then. Your own edits to people/account stick.
    const f = calFields(e, c.calendar);
    const k = contactsFor(e);
    const before = new Set(t.meeting.guests ?? []);
    const joined = (f.meeting.guests ?? []).filter((m) => !before.has(m));
    const add = joined.map((m) => k.personByEmail.get(m)).filter((id): id is string => !!id && !(t.people ?? []).includes(id));
    const people = add.length ? [...(t.people ?? []), ...add] : t.people;
    const accountId = !t.accountId && joined.length && k.accountId ? k.accountId : t.accountId;
    if (t.title === f.title && t.due === f.due && t.desc === f.desc && JSON.stringify(t.meeting) === JSON.stringify(f.meeting) && people === t.people && accountId === t.accountId) { r.unchanged++; continue; }
    state = { ...state, tasks: state.tasks.map((x) => (x.id === t.id ? { ...x, ...f, ...(people && { people }), accountId: accountId ?? null } : x)) };
    r.updated.push(f.title);
  }

  // Meetings you marked Cancelled stay deleted. Forget the ones that have left the window (the sync can't re-create those anyway).
  const cancelled = new Set(S.cancelledMeetings ?? []);
  if (cancelled.size) {
    const keep = [...cancelled].filter((id) => wanted.has(id));
    if (keep.length !== cancelled.size) state = { ...state, cancelledMeetings: keep.length ? keep : undefined };
  }
  for (const e of wanted.values()) {
    if (seen.has(e.id) || cancelled.has(e.id)) continue;
    const f = calFields(e, c.calendar), k = contactsFor(e), l = links(state, e);
    const people = [...new Set([...l.people, ...k.personByEmail.values()])];
    const task: Task = {
      id: uid(), ...f, done: false, pri: c.pri, projId: proj?.id ?? null, initId: null, created: Date.now(),
      tags: c.tag ? [c.tag] : [], ...(people.length && { people }), accountId: k.accountId ?? l.accountId,
    };
    state = { ...state, tasks: [...state.tasks, task] };
    r.created.push(f.title);
  }
  return { state, events: events.length, meetings: wanted.size, ...r, newPeople, newAccounts };
}

// ---------- run ----------
/** Sync now. Throws (and records the error) on failure; nothing is written unless the calendar was read completely. */
export async function runSync(opts: { dryRun?: boolean } = {}): Promise<SyncResult> {
  if (g.__gcalRunning) return g.__gcalRunning;
  const run = aiRun("gcal-sync", "gcal", async () => {
    const w = windowFor(cfg().days);
    try {
      const { events, costUsd } = await readCalendar(w);
      let out!: ReturnType<typeof applySync>;
      if (opts.dryRun) out = applySync(await load(), events, w);
      else await mutate((s) => { out = applySync(s, events, w); return out.state; });
      const list = (xs: string[]) => (xs.length ? xs.slice(0, 50) : undefined);
      const done: SyncResult = {
        at: new Date().toISOString(), from: w.from, to: addDays(cfg().days - 1), ...(opts.dryRun && { dryRun: true }),
        events: out.events, meetings: out.meetings, created: out.created.length, updated: out.updated.length, removed: out.removed.length, unchanged: out.unchanged,
        createdTitles: list(out.created), updatedTitles: list(out.updated), removedTitles: list(out.removed), ...(costUsd != null && { costUsd }),
        newPeople: list(out.newPeople), newAccounts: list(out.newAccounts),
      };
      if (!opts.dryRun) {
        await writeMeta({ lastRun: addDays(0), lastAt: done.at, last: done });
        console.log(`[gcal-sync] ${done.meetings} meetings · ${done.created} new · ${done.updated} changed · ${done.removed} removed · ${out.newPeople.length} new contacts · ${out.newAccounts.length} new accounts`);
      }
      return done;
    } catch (e) {
      const msg = explain(e);
      if (!opts.dryRun) await writeMeta({ ...(await readMeta()), lastRun: addDays(0), lastAt: new Date().toISOString(), lastError: msg, lastErrorAt: new Date().toISOString() });
      throw new Error(msg);
    } finally {
      g.__gcalRunning = undefined;
    }
  });
  g.__gcalRunning = run;
  markStart("gcal");
  return run;
}

const g = globalThis as unknown as { __gcalRunning?: Promise<SyncResult> };
