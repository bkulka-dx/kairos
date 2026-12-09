// Data model, migrations, quick-add parsing, and the filter → sort → group pipeline.
import type { AugmentLevel } from "benbot";
import type { DxLink } from "./dxShared";
// Docs (lib/docs.ts): the library of documents, Confluence notes among them. Note and synced-doc types live in the `notes` package.
import { NOTE_KINDS, type Note, type NoteKind, type NoteQuestion, type SyncedNote } from "notes";
import { noteToDoc, type Doc } from "./docs";
export { NOTE_KINDS, type Doc, type Note, type NoteKind, type NoteQuestion, type SyncedNote };

export type Initiative = { id: string; name: string };
export type Project = {
  id: string; name: string; color: string; initiatives: Initiative[];
  desc?: string; // short description, shown under the project title
  icon?: ProjectIcon; // shown in the sidebar and page header instead of the color dot
  accountId?: string | null; tags?: string[]; // defaults applied to tasks added in this project
};
/** Icon keys a project can use (mapped to lucide icons in components/ProjectModal.tsx). */
export const PROJECT_ICONS = ["folder", "target", "rocket", "briefcase", "star", "flag", "book", "code", "chart", "users", "megaphone", "lightbulb", "wrench", "shield", "heart", "zap"] as const;
export type ProjectIcon = (typeof PROJECT_ICONS)[number];
export type Contact = { id: string; name: string; role?: string; email?: string; phone?: string };
export type Health = "healthy" | "watch" | "at_risk" | "churned";
export type Account = {
  id: string; name: string; color: string; health: Health; tier?: string; arr?: number | null; renewal?: string | null;
  website?: string; notes: string; contacts: Contact[]; created: number;
  dx?: DxLink; // link to the customer in DX (Staff Tools id + verified CLI connection); see lib/dx.ts
  mine?: boolean; // yours to track, vs. one you're just keeping an eye on
};
/** A person you work with (CRM-lite). Tasks reference people by id in `task.people`. */
export type Person = {
  id: string; name: string; role?: string; email?: string; company?: string; accountId?: string | null; notes?: string; created: number;
  tags?: string[]; // same namespace as task tags
  projects?: string[]; // ids of projects they're involved in
  slack?: SlackRef[]; // Slack identities, used to de-duplicate imports
  avatar?: string; // profile photo URL; initials are shown when missing or it fails to load
  managerId?: string; // who they report to (a person id), for the org charts (lib/org.ts)
};
/** A Slack user in a given workspace (e.g. "dx", "atlassian"). */
export type SlackRef = { workspace: string; id: string };
export const HEALTH: Record<Health, { label: string; color: string; rank: number }> = {
  at_risk: { label: "At risk", color: "#f87168", rank: 0 }, watch: { label: "Watch", color: "#f5cd47", rank: 1 },
  healthy: { label: "Healthy", color: "#4bce97", rank: 2 }, churned: { label: "Churned", color: "#8c9bab", rank: 3 },
};
export const TIERS = ["Strategic", "Enterprise", "Growth", "SMB"];
/**
 * Repeat rule. `days` (0 = Sun) picks weekdays for weekly rules; with `every` > 1 it's "every N weeks on those days".
 * `monthDay` pins monthly/yearly rules to a day of the month, so Jan 31 → Feb 28 → Mar 31 doesn't drift to the 28th.
 */
export type Recur = { every: number; unit: "day" | "week" | "month" | "year"; days?: number[]; monthDay?: number };
export type Comment = { id: string; html: string; at: number; edited?: number };
/**
 * A saved analysis of a task or ticket (an /investigate-ticket or /dx-analyst run), kept in its own section apart from
 * notes and comments. `md` is the full write-up in Markdown; newest last. Saved with the MCP save_analysis tool.
 */
export type Analysis = { id: string; at: number; title: string; md: string; skill?: string; confidence?: "high" | "medium" | "low" };
export type Task = {
  id: string; title: string; desc: string; done: boolean; due: string | null; pri: number;
  num?: number; // short sequential id, shown as T-<num> (see taskRef); assigned by the server on save (withNums)
  projId: string | null; initId: string | null; created: number; doneAt?: number; doneOn?: string;
  parentId?: string | null; comments?: Comment[];
  recur?: Recur | null; completions?: number; lastDoneAt?: number; accountId?: string | null;
  tags?: string[]; people?: string[]; doneLog?: string[]; // doneLog: dates a recurring task was completed
  tickets?: string[]; // ids of linked tickets (state.tickets)
  analyses?: Analysis[]; // saved analyses of this task (one without a ticket); a linked ticket's are shown with them
  meeting?: MeetingRef; // set on tasks synced from Google Calendar (lib/gcal.ts); the calendar owns title, due and desc
  rules?: string[]; // ids of the rules applied to this task (lib/rules.ts), so each applies once
  fromRule?: string; // set on a subtask a rule added
  loe?: Loe; // level of effort (t-shirt size) for capacity planning; see LOE below and lib/capacity.ts. Meetings use their calendar time instead.
  origin?: TaskOrigin; // who created it (set on create; inferred for older tasks, see lib/aiUsage.ts originOf)
};

// ---- level of effort (LOE) ----
/**
 * Effort sizes, smallest first. Each is budgeted at the top of its range when planning a day (lib/capacity.ts); XS is
 * negligible and counts as 0. Nothing is bigger than Epic: work over 8 hours is several tasks. An Epic must be broken into
 * subtasks (at least two XL, ideally L and M), and a parent's size is the whole task: its subtasks' sizes come out of it.
 */
export const LOE_SIZES = ["xs", "s", "m", "l", "xl", "epic"] as const;
export type Loe = (typeof LOE_SIZES)[number];
/** Who created a task, for the AI usage tab: by hand, or which AI feature or sync. */
export type TaskOrigin = "manual" | "claude" | "benbot" | "mcp" | "daily-sync" | "ce-import" | "ghost-gmail" | "ghost-notes" | "ghost-dx" | "gcal" | "rule";
export const LOE: Record<Loe, { label: string; max: number; plan: number; range: string }> = {
  xs: { label: "XS", max: 5, plan: 0, range: "under 5 min, trivial" },
  s: { label: "S", max: 30, plan: 30, range: "under 30 min" },
  m: { label: "M", max: 60, plan: 60, range: "30 min to 1 hour" },
  l: { label: "L", max: 120, plan: 120, range: "1 to 2 hours" },
  xl: { label: "XL", max: 240, plan: 240, range: "2 to 4 hours" },
  epic: { label: "Epic", max: 480, plan: 480, range: "4 to 8 hours; break it into subtasks" },
};
/** Hours of work in a day, before meetings (State.prefs.dayHours overrides it). */
export const DAY_HOURS = 8;
/**
 * Read a size: "M", "xl", "Epic" (also "XXL"), or a duration like "20m", "45 min", "1.5h", "3 hours": the smallest size it
 * fits in. Anything over 8 hours is an Epic, which has to be broken down. A leading "~" is ignored. Null when unreadable.
 */
export function toLoe(v: string | null | undefined): Loe | null {
  const s = (v ?? "").trim().toLowerCase().replace(/^~/, "");
  if ((LOE_SIZES as readonly string[]).includes(s)) return s as Loe;
  if (s === "xxl") return "epic";
  const m = /^(\d+(?:\.\d+)?)\s*(m|mins?|minutes?|h|hrs?|hours?)$/.exec(s);
  if (!m) return null;
  const min = +m[1] * (m[2].startsWith("h") ? 60 : 1);
  return LOE_SIZES.find((k) => min <= LOE[k].max) ?? "epic";
}
export const loeLabel = (l?: Loe | null) => (l ? LOE[l].label : "");
/** The Google Calendar event a meeting task mirrors. `start`/`end` are ISO date-times with offset. */
export type MeetingRef = {
  id: string; calendar: string; start: string; end: string; url?: string; join?: string; updated?: string;
  recurring?: boolean; // an instance of a repeating calendar event
  guests?: string[]; // other attendees' emails (lowercase, declined left out), for rules that match on who's on the call
};
/**
 * A standing rule: "whenever a task matches `when`, do `then`", until it's retired. Rules apply on every save
 * (lib/rules.ts → applyRules, called from the server store), to open tasks due today or later. See lib/rules.ts.
 */
export type Rule = {
  id: string; num?: number; title: string; note?: string;
  status: "active" | "paused" | "retired"; created: number; retiredAt?: number;
  when: {
    kind: "meeting" | "todo" | "any";
    roles?: string[]; // an attendee / linked person's role contains one of these ("CSM", "Account Executive"…)
    people?: string[]; // an attendee / linked person is one of these (person ids)
    tags?: string[]; title?: string; accountId?: string | null; // has one of the tags / title contains / linked account
  };
  then: {
    invite?: string; // person id: adds an "Invite <name>" subtask unless they're already on the call, and links them
    subtasks?: string[]; people?: string[]; tags?: string[];
  };
  until?: { date?: string; count?: number }; // also ends when you mark it cleared (status "retired")
  checkInId?: string; // a recurring "is this still needed?" task the rule created
  hits?: number; lastHit?: number; // tasks it has applied to
};
/** A meeting synced from Google Calendar, as opposed to a to-do. */
export const isMeeting = (t: Task) => !!t.meeting;
/** Within a day: timed items (meetings) in start order, then untimed ones; ties by priority. */
export const byTimeThenPri = (a: Task, b: Task) =>
  (!a.meeting !== !b.meeting ? (a.meeting ? -1 : 1) : a.meeting && b.meeting ? Date.parse(a.meeting.start) - Date.parse(b.meeting.start) : 0) || a.pri - b.pri;
/** Repeats: a recurring to-do, or an instance of a repeating meeting (older syncs lack the flag; instance ids end in _YYYYMMDDTHHMMSS). */
export const isRecurring = (t: Task) => !!t.recur || !!t.meeting?.recurring || /_\d{8}T\d{6}Z?$/.test(t.meeting?.id ?? "");
/**
 * A ticket from another system (a CE request thread in Slack, a Jira issue, …) with the details worth keeping.
 * Tasks link to tickets by id in `task.tickets`; one ticket can back several tasks.
 */
export type TicketSource = "ce-request" | "jira" | "other";
export type Ticket = {
  id: string;
  key: string; // stable external id used to de-duplicate imports, e.g. "slack:C06J93STT2M/1796057870.420569" or "SUP-123"
  source: TicketSource; title: string; url?: string; status: "open" | "closed";
  accountId?: string | null; accountName?: string; // accountName: the account as written on the ticket
  requester?: string; owner?: string; products?: string[]; requestType?: string;
  requesterSlack?: SlackRef; ownerSlack?: SlackRef; // Slack identities, so people sync can match them to People
  summary?: string; // the ask, in Markdown
  context?: string; // added context and latest updates, in Markdown
  stage?: string; // where the ticket sits, e.g. the recap section ("Assigned")
  phase?: TicketPhase; // finer than status: who has it and whether it's waiting
  assignees?: string[]; // who claimed it: CE emoji names from the reactions / recap, e.g. "benkulka"
  mine?: boolean; // claimed by you (your emoji), or added by you by hand
  segment?: string; // "Pre-Sales" | "Post-Sales"
  tier?: string; // account tier as written, e.g. "Tier 1"
  postedAt?: number; // when the request was posted (ms)
  replies?: number; lastReplyAt?: number; // thread activity
  openedOn?: string | null; // YYYY-MM-DD
  notes?: string; // your own notes, in Markdown
  analyses?: Analysis[]; // saved analyses (investigations) of this ticket, newest last
  loe?: Loe; // estimated effort for the ask (CE import), copied to the task it creates
  origin?: TaskOrigin; // who created it (set on create)
  created: number; updated: number; lastSeen?: string; closedAt?: number;
};
export type TicketPhase = "unassigned" | "assigned" | "waiting" | "done";
export const TICKET_PHASES: Record<TicketPhase, { label: string; color: string }> = {
  unassigned: { label: "Unassigned", color: "#f87168" }, assigned: { label: "Assigned", color: "#579dff" },
  waiting: { label: "Waiting", color: "#f5cd47" }, done: { label: "Closed", color: "#8c9bab" },
};
export const ticketPhase = (t: Ticket): TicketPhase => t.status === "closed" ? "done" : t.phase && t.phase !== "done" ? t.phase : t.assignees?.length ? "assigned" : t.source === "ce-request" ? "unassigned" : "assigned";
export const TICKET_SOURCES: Record<TicketSource, string> = { "ce-request": "CE request", jira: "Jira", other: "Ticket" };
/**
 * A ghost task: one Claude proposes from an outside source (an email), waiting for you to accept (it becomes a real task) or decline.
 * Decided suggestions are kept so the same thread isn't proposed again. See lib/gmail.ts.
 */
export type Suggestion = {
  id: string; source: "gmail" | "notes" | "dx"; // notes: an action item in a Confluence note (lib/notes.ts); dx: a DX signal (lib/dx.ts syncDx)
  key: string; // stable external id, e.g. "gmail:<threadId>" or "notes:<pageId>:<item>"; de-duplicates across runs
  status: "pending" | "accepted" | "declined";
  title: string; desc: string; // desc: editor HTML
  why: string; // one line: what the email or note needs from you
  due: string | null; pri: number; accountId?: string | null; people?: string[]; tags?: string[];
  from?: string; subject?: string; url?: string; receivedAt?: string; // the email, or for notes: from = the note's title, url = the page
  noteId?: string; // the Note it came from
  loe?: Loe; // Claude's effort estimate, carried over when accepted
  created: number; decidedAt?: number; taskId?: string; // taskId: the task it became
};
/** Workspace preferences stored with the data, so the app, MCP tools and benbot agree. */
export type Prefs = { dayHours?: number }; // dayHours: work hours in a day before meetings (default DAY_HOURS)
/** `rev` is bumped by the server on every write; clients send it back to detect conflicts. */
export type State = { version: 2; rev?: number; nextNum?: number; tasks: Task[]; projects: Project[]; accounts: Account[]; people: Person[]; tickets: Ticket[]; suggestions?: Suggestion[]; rules?: Rule[]; docs?: Doc[]; synced?: SyncedNote[];
  /** Before Docs: the mirrored Confluence notes. migrate() turns them into docs and drops this. */
  notes?: Note[]; questions?: NoteQuestion[]; prefs?: Prefs;
  /** Calendar event ids of meetings marked Cancelled (task deleted), so the Google Calendar sync doesn't re-create them (lib/gcal.ts). */
  cancelledMeetings?: string[] };

/** App preferences (kept in localStorage). `claude`: Claude mode — Haiku files new tasks and writes the Today summary. */
export type Settings = {
  claude: boolean;
  /** benbot context augmentation strength (see lib/augment.ts). Default "medium". */
  augment?: AugmentLevel;
  /** Haiku scans saved text (task fields, comments, benbot chat) after the fact for jargon worth a tooltip, on top of
   * the always-on static mentions/glossary (lib/mentions.ts, lib/dxGlossary.ts). Off by default. See lib/autoGloss.ts. */
  autoGloss?: boolean;
};

export type SortKey = "next" | "due" | "pri" | "title" | "created";
export type GroupKey = "none" | "project" | "account" | "due" | "pri";
export type DueFilter = "any" | "overdue" | "today" | "week" | "nodate";
export type Display = { sort: SortKey; dir: "asc" | "desc"; group: GroupKey; pri: number[]; due: DueFilter; showDone: boolean; tags?: string[] };
/** `drop`: the fields a task takes when dragged into the group (see dropPatch); groups without one aren't drop targets. */
export type Group = { key: string; label: string; color?: string; init?: boolean; kind?: "meetings"; tone?: "danger"; tasks: Task[]; children?: Group[]; drop?: Partial<Task> };

// Atlassian Design System accent colors (bold, dark-mode values read well in both themes)
// Ordered so neighbours stay distinguishable (validated: normal-vision ΔE ≥ 15 between adjacent slots).
export const COLORS = ["#579dff", "#fea362", "#9f8fef", "#4bce97", "#e774bb", "#f87168", "#94c748", "#6cc3e0"];
const OLD_COLORS = ["#6366f1", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#ec4899", "#8b5cf6", "#14b8a6"];
const recolor = (c: string) => (OLD_COLORS.includes(c) ? COLORS[OLD_COLORS.indexOf(c)] : c);
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

// ---- dates (local YYYY-MM-DD strings) ----
const z = (n: number) => String(n).padStart(2, "0");
export const ymd = (d: Date) => `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
export const addDays = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return ymd(d); };
export function dateLabel(d: string) {
  if (d === addDays(0)) return "Today";
  if (d === addDays(1)) return "Tomorrow";
  if (d === addDays(-1)) return "Yesterday";
  const dt = new Date(d + "T00:00");
  const soon = d > addDays(0) && d <= addDays(6);
  return dt.toLocaleDateString(undefined, soon ? { weekday: "long" } : {
    weekday: "short", month: "short", day: "numeric",
    ...(dt.getFullYear() !== new Date().getFullYear() && { year: "numeric" }),
  });
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "\u2019", lsquo: "\u2018", rdquo: "\u201d", ldquo: "\u201c", ndash: "\u2013", mdash: "\u2014", hellip: "\u2026", middot: "\u00b7" };
/** Decode HTML entities: named ones above plus every numeric one (&#39; &#x27; …), which marked emits for apostrophes. */
export const decodeEntities = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
  if (e[0] === "#") {
    const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
  }
  return NAMED[e.toLowerCase()] ?? m;
});

export const plain = (html: string) =>
  decodeEntities(html.replace(/<\/(p|li|h\d|blockquote)>/g, " ").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();

// ---- migration from v1 ({ projects: string[], task.proj: name }) ----
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function migrate(d: any): State {
  if (!d || !Array.isArray(d.tasks)) throw new Error("Invalid data");
  if (d.version === 2) {
    const { notes, ...rest } = d;
    return { ...rest, accounts: d.accounts ?? [], people: d.people ?? [], tickets: d.tickets ?? [], suggestions: d.suggestions ?? [], rules: d.rules ?? [], docs: migrateDocs(d.docs, notes), synced: d.synced ?? [], questions: d.questions ?? [], projects: d.projects.map((p: Project) => ({ ...p, color: recolor(p.color) })) } as State;
  }
  const projects: Project[] = (d.projects || []).map((p: unknown, i: number) =>
    typeof p === "string" ? { id: uid(), name: p, color: COLORS[i % COLORS.length], initiatives: [] } : p);
  const byName = new Map(projects.map((p) => [p.name.toLowerCase(), p.id]));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tasks: Task[] = d.tasks.map(({ proj, ...t }: any) => ({
    desc: "", initId: null, ...t,
    projId: t.projId ?? (proj ? byName.get(String(proj).toLowerCase()) ?? null : null),
  }));
  return { version: 2, tasks, projects, accounts: [], people: [], tickets: [], suggestions: [], rules: [], docs: [] };
}
/**
 * Notes → Docs: each mirrored note becomes a doc with the same id, its account, people and meeting as auto links. Notes already
 * in `docs` (same page) are left alone, so this is safe to run on every load, and on a state from a tab opened before Docs.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function migrateDocs(docs: any, notes: any): Doc[] {
  const out: Doc[] = Array.isArray(docs) ? docs.map((x: Doc) => ({ ...x, links: x.links ?? [] })) : [];
  if (!Array.isArray(notes) || !notes.length) return out;
  const have = new Set(out.flatMap((x) => [x.id, `${x.app}:${x.ref}`]));
  for (const n of notes as Note[]) if (n?.pageId && !have.has(n.id) && !have.has(`confluence:${n.pageId}`)) out.push(noteToDoc(n));
  return out;
}

// ---- quick add: "Title tomorrow p1 #Project /Initiative" ----
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
/**
 * Every open top-level task has a due date: undated ones get today. Returns `s` itself when nothing changes, so callers
 * can compare by reference. Subtasks may stay undated (they ride on their parent); done tasks are left as they were.
 */
export function withDue(s: State, today = addDays(0)): State {
  if (!s.tasks.some((t) => !t.due && !t.done && !t.parentId)) return s;
  return { ...s, tasks: s.tasks.map((t) => (!t.due && !t.done && !t.parentId ? { ...t, due: today } : t)) };
}

/** A meeting is over once its end time has passed (all-day or untimed ones: once their day has). */
export function meetingPassed(t: Pick<Task, "meeting" | "due">, now = Date.now()): boolean {
  const m = t.meeting;
  if (!m) return false;
  const end = m.end?.includes("T") ? Date.parse(m.end) : NaN;
  if (Number.isFinite(end)) return end <= now;
  const day = m.end?.slice(0, 10) || t.due;
  return !!day && day < ymd(new Date(now));
}

/** Short reference for a task, e.g. "T-42" ("" until the server has numbered it). */
export const taskRef = (t: Pick<Task, "num">) => (t.num ? `T-${t.num}` : "");
/** Find a task by id or short ref ("T-42", "t42", "#42", "42"). */
export function findTaskRef(tasks: Task[], ref: string): Task | undefined {
  const byId = tasks.find((t) => t.id === ref);
  if (byId) return byId;
  const m = /^\s*(?:t-?|#)?(\d+)\s*$/i.exec(ref);
  return m ? tasks.find((t) => t.num === +m[1]) : undefined;
}
/**
 * Every task gets a short sequential number (never reused: `nextNum` only goes up). A task that comes back without one
 * (an older client copy merged over a numbered one) keeps the number it had in `prev`. Oldest tasks are numbered first.
 * Returns `s` itself when nothing changes.
 */
export function withNums(s: State, prev?: State): State {
  const max = Math.max(s.nextNum ?? 1, prev?.nextNum ?? 1, ...s.tasks.map((t) => (t.num ?? 0) + 1), ...(prev?.tasks ?? []).map((t) => (t.num ?? 0) + 1));
  if (s.nextNum === max && s.tasks.every((t) => t.num)) return s;
  const old = new Map((prev?.tasks ?? []).filter((t) => t.num).map((t) => [t.id, t.num!]));
  const taken = new Set(s.tasks.map((t) => t.num).filter(Boolean));
  let next = max;
  const nums = new Map<string, number>();
  for (const t of [...s.tasks].filter((t) => !t.num).sort((a, b) => (a.created ?? 0) - (b.created ?? 0))) {
    const o = old.get(t.id);
    const n = o && !taken.has(o) ? o : next++;
    taken.add(n); nums.set(t.id, n);
  }
  return { ...s, nextNum: next, tasks: nums.size ? s.tasks.map((t) => (nums.has(t.id) ? { ...t, num: nums.get(t.id) } : t)) : s.tasks };
}

export function parse(input: string) {
  const { rest: s, recur } = parseRecur(input);
  let due: string | null = null, pri: number | null = null, proj: string | null = null, init: string | null = null, acct: string | null = null;
  let loe: Loe | null = null;
  const tags: string[] = [];
  const title = s.trim().split(/\s+/).filter((w) => {
    const l = w.toLowerCase();
    if (/^~\S+$/.test(w) && toLoe(w)) { loe = toLoe(w); return false; } // effort: ~m, ~xl, ~epic, ~45m, ~2h
    if (l === "today") { due = addDays(0); return false; }
    if (l === "tomorrow" || l === "tmr") { due = addDays(1); return false; }
    if (/^p[1-4]$/.test(l)) { pri = +l[1]; return false; }
    if (/^#\S+/.test(w)) { proj = w.slice(1).replace(/-/g, " "); return false; }
    if (/^\/\S+/.test(w)) { init = w.slice(1).replace(/-/g, " "); return false; }
    if (/^@\S+/.test(w)) { acct = w.slice(1).replace(/-/g, " "); return false; }
    if (/^\+[\w-]+$/.test(w)) { tags.push(w.slice(1).toLowerCase()); return false; }
    const i = DAYS.findIndex((d) => d === l || d.slice(0, 3) === l);
    if (i >= 0) { due = addDays((i - new Date().getDay() + 7) % 7 || 7); return false; }
    return true;
  }).join(" ");
  if (recur && !due) due = firstDue(recur);
  return { title, due, pri, proj, init, acct, tags, recur, loe } as {
    title: string; due: string | null; pri: number | null; proj: string | null; init: string | null; acct: string | null; tags: string[]; recur: Recur | null; loe: Loe | null;
  };
}

// ---- recurrence ----
const WD = "(sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tues|tue|wed|thurs|thur|thu|fri|sat)s?";
const D3 = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
/** Pull a recurrence phrase ("every 2 weeks", "daily", "every mon and thu", "weekdays") out of text. */
export function parseRecur(s: string): { rest: string; recur: Recur | null } {
  let m: RegExpMatchArray | null;
  const out = (recur: Recur) => ({ rest: s.replace(m![0], " ").replace(/\s+/g, " ").trim(), recur });
  const dayList = (txt: string) => [...new Set([...txt.matchAll(new RegExp(WD, "gi"))].map((x) => D3.indexOf(x[1].slice(0, 3).toLowerCase())))].sort((a, b) => a - b);
  const LIST = `${WD}(?:\\s*(?:,|and|&)\\s*${WD})*`;
  if ((m = s.match(/\b(every\s+)?weekdays?\b/i)) && (m[1] || /weekdays/i.test(m[0]))) return out({ every: 1, unit: "week", days: [1, 2, 3, 4, 5] });
  // "every 2 weeks on mon and thu", "every other week on fri", "biweekly on tue"
  if ((m = s.match(new RegExp(`\\b(?:every\\s+(?:(\\d+)\\s+|(other)\\s+)?weeks?|(bi-?weekly|fortnightly))\\s+on\\s+(${LIST})\\b`, "i"))))
    return out({ every: m[2] || m[3] ? 2 : Math.max(1, +(m[1] || 1)), unit: "week", days: dayList(m[4]) });
  if ((m = s.match(new RegExp(`\\bevery\\s+(${LIST})\\b`, "i")))) return out({ every: 1, unit: "week", days: dayList(m[1]) });
  if ((m = s.match(/\bevery\s+(?:(\d+)\s+|(other)\s+)?(day|week|month|year)s?\b/i)))
    return out({ every: m[2] ? 2 : Math.max(1, +(m[1] || 1)), unit: m[3].toLowerCase() as Recur["unit"] });
  // Bare keywords last, so "Weekly sync every wed" uses the explicit "every wed".
  if ((m = s.match(/\b(bi-?weekly|fortnightly)\b/i))) return out({ every: 2, unit: "week" });
  if ((m = s.match(/\b(daily|weekly|monthly|yearly|annually)\b/i)))
    return out({ every: 1, unit: ({ daily: "day", weekly: "week", monthly: "month", yearly: "year", annually: "year" } as const)[m[1].toLowerCase() as "daily"] });
  return { rest: s, recur: null };
}

const dayOfMonth = (d: string) => +d.slice(8, 10);
/** The next date after `d` for rule `r`. `anchor` is the day of month monthly/yearly rules aim for. */
function step(d: string, r: Recur, anchor = r.monthDay ?? dayOfMonth(d)) {
  const x = new Date(d + "T00:00");
  const every = Math.max(1, Math.floor(r.every) || 1);
  if (r.unit === "day") x.setDate(x.getDate() + every);
  else if (r.unit === "week" && r.days?.length) {
    // Next selected weekday; when that wraps into a new week (Sunday start), skip the off weeks of an "every N weeks" rule.
    for (let i = 0; i < 7; i++) {
      x.setDate(x.getDate() + 1);
      if (x.getDay() === 0 && every > 1) x.setDate(x.getDate() + 7 * (every - 1));
      if (r.days.includes(x.getDay())) break;
    }
  }
  else if (r.unit === "week") x.setDate(x.getDate() + 7 * every);
  else {
    x.setDate(1);
    x.setMonth(x.getMonth() + (r.unit === "year" ? 12 : 1) * every);
    x.setDate(Math.min(anchor, new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate()));
  }
  return ymd(x);
}
/** First due date for a new recurring task: today, or the next matching weekday. */
export function firstDue(r: Recur, today = addDays(0)) {
  return r.days?.length && !r.days.includes(new Date(today + "T00:00").getDay()) ? step(today, r) : today;
}
/** Next occurrence after completing: step from the due date until it lands after today. */
export function nextDue(r: Recur, due: string | null, today = addDays(0)) {
  const from = due || today, anchor = r.monthDay ?? dayOfMonth(from);
  let n = step(from, r, anchor);
  for (let i = 0; n <= today && i < 5000; i++) n = step(n, r, anchor);
  return n;
}
/** Pin a monthly/yearly rule to its due date's day of month (kept across completions so short months don't drift it). */
export const anchorRecur = (r: Recur, due: string | null): Recur =>
  (r.unit === "month" || r.unit === "year") && r.monthDay == null && due ? { ...r, monthDay: dayOfMonth(due) } : r;
/** Dates a recurring task falls on, from its due date through `until` (max 60). */
export function occurrences(r: Recur, from: string, until: string) {
  const out: string[] = [], anchor = r.monthDay ?? dayOfMonth(from);
  for (let d = from; d <= until && out.length < 60; d = step(d, r, anchor)) out.push(d);
  return out;
}
export const initials = (n: string) => n.split(/\s+/).filter(Boolean).map((w) => w[0]).join("").slice(0, 2).toUpperCase() || "?";
export const allTags = (S: State) => [...new Set([...S.tasks.flatMap((t) => t.tags ?? []), ...S.people.flatMap((p) => p.tags ?? [])])].sort();
export const normTag = (t: string) => t.trim().replace(/^[#+]/, "").toLowerCase().replace(/\s+/g, "-");
export function recurLabel(r: Recur) {
  if (r.unit === "week" && r.days?.length) {
    const names = r.days.map((d) => D3[d][0].toUpperCase() + D3[d].slice(1)).join(", ");
    if (r.every > 1) return `Every ${r.every} weeks on ${names}`;
    if (r.days.join() === "1,2,3,4,5") return "Every weekday";
    return "Every " + names;
  }
  return r.every === 1 ? `Every ${r.unit}` : `Every ${r.every} ${r.unit}s`;
}

// ---- sync: 3-way merge by id (local edits win per item, remote wins otherwise) ----
function mergeList<T extends { id: string }>(base: T[], local: T[], remote: T[]): T[] {
  const b = new Map(base.map((x) => [x.id, x])), l = new Map(local.map((x) => [x.id, x]));
  const out = remote
    .filter((x) => !(b.has(x.id) && !l.has(x.id))) // deleted locally
    .map((x) => { const lx = l.get(x.id); return lx && b.has(x.id) && lx !== b.get(x.id) ? lx : x; });
  const seen = new Set(out.map((x) => x.id));
  for (const x of local) if (!b.has(x.id) && !seen.has(x.id)) out.push(x); // added locally
  return out;
}
export const merge = (base: State, local: State, remote: State): State => ({
  ...remote, tasks: mergeList(base.tasks, local.tasks, remote.tasks), projects: mergeList(base.projects, local.projects, remote.projects),
  accounts: mergeList(base.accounts, local.accounts, remote.accounts),
  people: mergeList(base.people ?? [], local.people ?? [], remote.people ?? []),
  tickets: mergeList(base.tickets ?? [], local.tickets ?? [], remote.tickets ?? []),
  suggestions: mergeList(base.suggestions ?? [], local.suggestions ?? [], remote.suggestions ?? []),
  rules: mergeList(base.rules ?? [], local.rules ?? [], remote.rules ?? []),
  docs: mergeList(base.docs ?? [], local.docs ?? [], remote.docs ?? []),
  synced: mergeList(base.synced ?? [], local.synced ?? [], remote.synced ?? []),
  questions: mergeList(base.questions ?? [], local.questions ?? [], remote.questions ?? []),
  prefs: local.prefs !== base.prefs ? local.prefs : remote.prefs,
});


export const daysUntil = (d: string) => Math.round((+new Date(d + "T00:00") - +new Date(addDays(0) + "T00:00")) / 864e5);
export const money = (n?: number | null) =>
  n == null ? "—" : new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1 }).format(n);

// ---- views ----
/** Accent color per built-in view (sidebar tiles + page header). */
export const VIEW_COLORS: Record<string, string> = { inbox: "#579dff", today: "#4bce97", upcoming: "#9f8fef", all: "#fea362", accounts: "#6cc3e0", people: "#e774bb", org: "#579dff", tags: "#9f8fef", settings: "#8590a2", tickets: "#f87168", rules: "#94c748", docs: "#f5cd47" };
export const BUILTIN_VIEWS = ["inbox", "today", "upcoming", "all"] as const;
export function inView(t: Task, v: string, today: string) {
  // Subtasks live under their parent, except dated ones also surface in Today/Upcoming.
  if (t.parentId && !((v === "today" || v === "upcoming") && t.due)) return false;
  if (v === "inbox") return !t.projId;
  if (v === "today") return t.done ? t.doneOn === today : !!t.due && t.due <= today;
  if (v === "upcoming") return !!t.due && t.due > today;
  if (v === "all") return true;
  if (v.startsWith("p:")) return t.projId === v.slice(2);
  if (v.startsWith("i:")) return t.initId === v.slice(2);
  if (v.startsWith("a:")) return t.accountId === v.slice(2);
  if (v.startsWith("t:")) return !!t.tags?.includes(v.slice(2));
  if (v.startsWith("u:")) return !!t.people?.includes(v.slice(2));
  return false;
}

export function defaultDisplay(v: string): Display {
  return { sort: v === "upcoming" ? "due" : "next", dir: "asc", group: "due", pri: [], due: "any", showDone: false };
}

export function applyFilters(ts: Task[], d: Display, q: string, today: string) {
  const week = addDays(6), ql = q.trim().toLowerCase();
  return ts.filter((t) => {
    if (!d.showDone && t.done) return false;
    if (d.pri.length && !d.pri.includes(t.pri)) return false;
    if (d.due === "overdue" && !(t.due && t.due < today)) return false;
    if (d.due === "today" && t.due !== today) return false;
    if (d.due === "week" && !(t.due && t.due <= week)) return false;
    if (d.due === "nodate" && t.due) return false;
    if (d.tags?.length && !d.tags.every((g) => t.tags?.includes(g))) return false;
    return !ql || t.title.toLowerCase().includes(ql) || plain(t.desc).toLowerCase().includes(ql);
  });
}

/** Do-order bucket: overdue/today first, then this week, then later or undated. */
const urgency = (t: Task, today = addDays(0)) => (!t.due ? 2 : t.due <= today ? 0 : t.due <= addDays(6) ? 1 : 2);
const CMP: Record<SortKey, (a: Task, b: Task) => number> = {
  next: (a, b) => urgency(a) - urgency(b) || a.pri - b.pri || (a.due || "9999").localeCompare(b.due || "9999"),
  due: (a, b) => (a.due || "").localeCompare(b.due || "") || byTimeThenPri(a, b),
  pri: (a, b) => a.pri - b.pri,
  title: (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }),
  created: (a, b) => a.created - b.created,
};
export function sortTasks(ts: Task[], key: SortKey, dir: "asc" | "desc") {
  const m = dir === "asc" ? 1 : -1;
  return [...ts].sort((a, b) =>
    +a.done - +b.done ||
    (key === "due" && !a.due !== !b.due ? (a.due ? -1 : 1) : 0) || // undated always last
    m * CMP[key](a, b) || CMP.pri(a, b) || CMP.due(a, b) || CMP.created(a, b));
}

/**
 * Splits tasks into the list's groups. `keepEmpty` (while a task is being dragged) also returns empty groups that are
 * useful drop targets: every priority, project, initiative and account, and Today, Tomorrow and No date.
 */
export function groupTasks(ts: Task[], g: GroupKey, S: State, view: string, today: string, keepEmpty = false): Group[] {
  const keep = (x: Group) => keepEmpty || x.tasks.length > 0 || !!x.children?.length;
  if (g === "account") {
    const known = new Set(S.accounts.map((a) => a.id));
    return [
      ...S.accounts.map((a) => ({ key: a.id, label: a.name, color: a.color, drop: { accountId: a.id }, tasks: ts.filter((t) => t.accountId === a.id) })),
      { key: "noacct", label: "No account", drop: { accountId: null }, tasks: ts.filter((t) => !t.accountId || !known.has(t.accountId)) },
    ].filter(keep);
  }
  if (g === "pri")
    return [1, 2, 3, 4].map((p) => ({ key: "p" + p, label: `Priority ${p}`, drop: { pri: p }, tasks: ts.filter((t) => t.pri === p) })).filter(keep);

  if (g === "due") {
    // One group per day (overdue first, undated last). Within a day: to-dos, then that day's meetings by start time, then priority.
    const byKey = new Map<string, Task[]>();
    if (keepEmpty) for (const k of [today, addDaysFrom(today, 1), "nodate"]) byKey.set(k, []);
    for (const t of ts) {
      const k = !t.due ? "nodate" : t.due < today ? (t.done ? today : "overdue") : t.due;
      byKey.set(k, [...(byKey.get(k) ?? []), t]);
    }
    const rank = (k: string) => (k === "overdue" ? "0" : k === "nodate" ? "2" : "1" + k);
    return [...byKey.keys()].sort((a, b) => rank(a).localeCompare(rank(b))).map((k) => {
      const list = byKey.get(k)!;
      const label = k === "overdue" ? "Overdue" : k === "nodate" ? "No date" : dateLabel(k);
      const meetings = list.filter(isMeeting).sort(byTimeThenPri);
      return {
        key: k, label, ...(k === "overdue" ? { tone: "danger" as const } : { drop: { due: k === "nodate" ? null : k } }),
        tasks: list.filter((t) => !isMeeting(t)),
        children: meetings.length ? [{ key: k + ":meetings", label: "Meetings", kind: "meetings" as const, tasks: meetings }] : [],
      };
    });
  }

  if (g === "project") {
    // Project → tasks without an initiative directly, then one child group per initiative.
    const split = (p: Project, list: Task[]): Pick<Group, "tasks" | "children"> => {
      const known = new Set(p.initiatives.map((i) => i.id));
      return {
        tasks: list.filter((t) => !t.initId || !known.has(t.initId)),
        children: p.initiatives
          .map((i) => ({ key: i.id, label: i.name, color: p.color, init: true, drop: { projId: p.id, initId: i.id }, tasks: list.filter((t) => t.initId === i.id) }))
          .filter(keep),
      };
    };
    if (view.startsWith("p:")) {
      const p = S.projects.find((x) => x.id === view.slice(2));
      if (!p) return [{ key: "all", label: "", tasks: ts }];
      const { tasks, children } = split(p, ts);
      // While dragging, the initiative-less part gets a header so it can be dropped on too.
      return [{ key: "none", label: keepEmpty ? "No initiative" : "", drop: { projId: p.id, initId: null }, tasks }, ...children!];
    }
    const inbox = ts.filter((t) => !t.projId || !S.projects.some((p) => p.id === t.projId));
    const all: Group[] = [
      { key: "inbox", label: "No project", drop: { projId: null, initId: null }, tasks: inbox },
      ...S.projects.map((p) => ({ key: p.id, label: p.name, color: p.color, drop: { projId: p.id, initId: null }, ...split(p, ts.filter((t) => t.projId === p.id)) })),
    ];
    return all.filter(keep);
  }

  return [{ key: "all", label: "", tasks: ts }];
}

const addDaysFrom = (d: string, n: number) => { const x = new Date(d + "T00:00"); x.setDate(x.getDate() + n); return ymd(x); };

/**
 * What dragging `t` into a group (or, in an ungrouped list sorted by priority or due date, onto another task) changes:
 * only the fields that differ, or null when the drop does nothing or isn't allowed (a meeting's date belongs to the calendar).
 */
export function dropPatch(t: Task, target: Partial<Task> | undefined): Partial<Task> | null {
  if (!target) return null;
  if (t.meeting && "due" in target) return null; // the calendar owns a meeting's date
  const out: Partial<Task> = {};
  for (const [k, v] of Object.entries(target) as [keyof Task, unknown][]) {
    if ((t[k] ?? null) !== (v ?? null)) (out as Record<string, unknown>)[k] = v;
  }
  return Object.keys(out).length ? out : null;
}

/** In an ungrouped list sorted by priority or due date, dropping onto a task takes that task's priority or date. */
export function rowDrop(target: Task, sort: SortKey, today: string): Partial<Task> | undefined {
  if (sort === "pri") return { pri: target.pri };
  if (sort === "due" && !target.done && (!target.due || target.due >= today)) return { due: target.due };
  return undefined;
}

/** Short description of a drop for the undo toast, e.g. "Moved to Priority 2". */
export function dropLabel(p: Partial<Task>, S: State): string {
  if ("pri" in p) return `Priority ${p.pri}`;
  if ("due" in p) return p.due ? dateLabel(p.due) : "No date";
  if ("initId" in p && p.initId) return S.projects.flatMap((x) => x.initiatives).find((i) => i.id === p.initId)?.name ?? "initiative";
  if ("projId" in p) return p.projId ? S.projects.find((x) => x.id === p.projId)?.name ?? "project" : "No project";
  if ("initId" in p) return "No initiative";
  if ("accountId" in p) return p.accountId ? S.accounts.find((a) => a.id === p.accountId)?.name ?? "account" : "No account";
  return "group";
}

/** All descendant ids of a task (subtasks, sub-subtasks, …). */
export function descendants(tasks: Task[], id: string): string[] {
  const kids = tasks.filter((t) => t.parentId === id).map((t) => t.id);
  return kids.flatMap((k) => [k, ...descendants(tasks, k)]);
}

export const groupCount = (g: Group): number => g.tasks.length + (g.children || []).reduce((n, c) => n + groupCount(c), 0);
