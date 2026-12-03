// MCP server exposing everything the UI can do. Tools act on the same file + shared ops as the app.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  COLORS, HEALTH, PROJECT_ICONS, TIERS, addDays, allTags, applyFilters, daysUntil, normTag, defaultDisplay, descendants, groupTasks, inView, parse, isRecurring, parseRecur, plain, recurLabel, sortTasks, uid, findTaskRef, taskRef,
  TICKET_SOURCES, ticketPhase, notesFor, type Note, type Account, type Group, type Health, type Person, type Project, type ProjectIcon, type State, type Suggestion, type Task, type Ticket, type TicketSource,
  LOE, toLoe, ymd, type Loe,
} from "./model";
import { dayHours, describePlan, fmtMin, indexTasks, loadByDay, rollsUp, roomPlan, sizeInfo, type DayLoad, type RoomPlan } from "./capacity";
import { importStatus, runImport, ticketKey } from "./tickets";
import { CSM_AE_ROLES, addRule, deleteRule, describeRule, findRuleRef, patchRule, retireRule, ruleRef, ruleStatus } from "./rules";
import type { Rule } from "./model";
import { accountOf, filterTickets } from "./ticketView";
import { runSync, syncStatus } from "./gcal";
import { dailyStatus } from "./daily";
import { gmailStatus, runGmail } from "./gmail";
import { notesStatus, runNotes } from "./notes";
import { analytics } from "./analytics";
import { digestMessage, sendDigest, slackStatus } from "./slack";
import { acceptSuggestion, declineSuggestion, deleteAccount, deleteInitiative, deletePerson, deleteProject, deleteTicket, linkTicket, patchTask, removeTask, renameTag } from "./ops";
import { load, mutate } from "./serverStore";
import { createsLoop, findOrg, orgTree, orgs, reportsOf, type OrgNode } from "./org";
import { htmlToMd, mdToHtml } from "./markdown";
import { STAFF_URL, digestSignals, status as dxStatus, summaryFor, thresholds as dxThresholds } from "./dx";
import { dxSignals, healthHint, isConnected, staffIdFromUrl, staffLink } from "./dxShared";

class UserError extends Error {}
const eq = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const ok = (data: unknown) => ({ content: [{ type: "text" as const, text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }] });
const fail = (e: unknown) => ({ isError: true, content: [{ type: "text" as const, text: e instanceof Error ? e.message : String(e) }] });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const safe = <A,>(fn: (a: A) => Promise<any>) => async (a: A) => { try { return ok(await fn(a)); } catch (e) { return fail(e); } };

// ---- lookups (by id or case-insensitive name) ----
function findProject(s: State, ref: string): Project {
  const p = s.projects.find((x) => x.id === ref || eq(x.name, ref));
  if (!p) throw new UserError(`No project "${ref}". Projects: ${s.projects.map((x) => x.name).join(", ") || "(none)"}`);
  return p;
}
function findInit(p: Project, ref: string) {
  const i = p.initiatives.find((x) => x.id === ref || eq(x.name, ref));
  if (!i) throw new UserError(`No initiative "${ref}" in ${p.name}. Initiatives: ${p.initiatives.map((x) => x.name).join(", ") || "(none)"}`);
  return i;
}
function findAccount(s: State, ref: string): Account {
  const a = s.accounts.find((x) => x.id === ref || eq(x.name, ref));
  if (!a) throw new UserError(`No account "${ref}". Accounts: ${s.accounts.map((x) => x.name).join(", ") || "(none)"}`);
  return a;
}
function findPerson(s: State, ref: string): Person {
  const p = s.people.find((x) => x.id === ref || eq(x.name, ref) || (!!x.email && eq(x.email, ref)) || x.slack?.some((k) => k.id === ref));
  if (!p) throw new UserError(`No person "${ref}". Use list_people to find people.`);
  return p;
}
/** Resolve person refs (id, name, email or Slack id) to unique ids. */
const personIds = (s: State, refs: string[]) => [...new Set(refs.map((r) => findPerson(s, r).id))];
/** Replace / add / remove a list of ids or tags; returns undefined when empty. */
function editList(cur: string[] | undefined, set?: string[], add?: string[], remove?: string[]) {
  const rm = new Set(remove ?? []);
  const next = [...new Set([...(set ?? cur ?? []), ...(add ?? [])])].filter((x) => x && !rm.has(x));
  return next.length ? next : undefined;
}
function findTask(s: State, id: string): Task {
  const t = findTaskRef(s.tasks, id);
  if (!t) throw new UserError(`No task "${id}". Pass its id or short ref (e.g. T-42); use list_tasks to find them.`);
  return t;
}
function findTicket(s: State, ref: string): Ticket {
  const t = s.tickets.find((x) => x.id === ref || x.key === ref || x.url === ref || (/^https?:/.test(ref) && x.key === ticketKey(ref)) || eq(x.title, ref));
  if (!t) throw new UserError(`No ticket "${ref}". Use list_tickets to find ids.`);
  return t;
}
function toDate(v: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const d = parse(v).due;
  if (!d) throw new UserError(`Couldn't read date "${v}". Use YYYY-MM-DD, today, tomorrow, or a weekday.`);
  return d;
}
function toRecur(v: string | null) {
  if (v === null || /^(none|never|no)$/i.test(v.trim())) return null;
  const r = parseRecur(/^every|daily|weekly|monthly|yearly|annually|weekdays/i.test(v.trim()) ? v : "every " + v).recur;
  if (!r) throw new UserError(`Couldn't read repeat "${v}". Try "daily", "every 2 weeks", "every mon and thu", "weekdays", "monthly", or "none".`);
  return r;
}

const newAccount = (name: string, n: number): Account =>
  ({ id: uid(), name, color: COLORS[n % COLORS.length], health: "healthy", notes: "", contacts: [], created: Date.now() });

// ---- serializers ----
export function summary(s: State, t: Task) {
  const p = s.projects.find((x) => x.id === t.projId), i = p?.initiatives.find((x) => x.id === t.initId);
  const kids = s.tasks.filter((x) => x.parentId === t.id);
  return {
    ref: taskRef(t), id: t.id, title: t.title, completed: t.done, due: t.due, priority: t.pri,
    repeat: t.recur ? recurLabel(t.recur) : isRecurring(t) ? "Recurring meeting" : null,
    kind: t.meeting ? "meeting" : "todo",
    // Effort (LOE) for to-dos; null = not sized yet. Meetings count their calendar time instead.
    ...(!t.meeting && { effort: t.loe ? LOE[t.loe].label : null }),
    ...(!t.meeting && kids.some((k) => k.loe) && { effort_from_subtasks: true }),
    ...(!t.meeting && t.loe === "epic" && kids.length < 2 && !t.done && { needs_breakdown: true }),
    project: p?.name ?? "Inbox", initiative: i?.name ?? null, parent_id: t.parentId ?? null,
    ...(t.accountId && { account: s.accounts.find((a) => a.id === t.accountId)?.name ?? null }),
    ...(t.tags?.length && { tags: t.tags }),
    ...(t.people?.length && { people: t.people.map((id) => s.people.find((x) => x.id === id)?.name ?? id) }),
    ...(kids.length && { subtasks: `${kids.filter((k) => k.done).length}/${kids.length} done` }),
    ...(t.comments?.length && { comments: t.comments.length }),
    ...(t.tickets?.length && { tickets: t.tickets.map((id) => s.tickets.find((x) => x.id === id)?.title ?? id) }),
    ...(t.meeting && { meeting: meetingLabel(t.meeting) }),
    ...(t.rules?.length && { rules: t.rules.map((id) => { const r = s.rules?.find((x) => x.id === id); return r ? `${ruleRef(r)} ${r.title}` : id; }) }),
    ...(t.fromRule && { added_by_rule: (() => { const r = s.rules?.find((x) => x.id === t.fromRule); return r ? `${ruleRef(r)} ${r.title}` : t.fromRule; })() }),
    ...(t.desc && { description_preview: plain(t.desc).slice(0, 160) }),
  };
}
const meetingLabel = (m: NonNullable<Task["meeting"]>) => {
  const hm = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return `${hm(m.start)}–${hm(m.end)}`;
};
/** A Confluence note, as tools return it (lib/notes.ts mirrors these from the user's notes space). */
export function noteOut(s: State, n: Note) {
  return {
    id: n.id, title: n.title, kind: n.kind, url: n.url, ...(n.date && { date: n.date }), ...(n.updated && { updated: n.updated }),
    ...(n.summary && { summary: n.summary }),
    ...(n.accountId && { account: s.accounts.find((a) => a.id === n.accountId)?.name ?? null }),
    ...(n.people?.length && { people: n.people.map((id) => s.people.find((p) => p.id === id)?.name ?? id) }),
    ...(n.taskId && { meeting_task: n.taskId }),
  };
}
/** A ghost task (pending suggestion), as tools and benbot context return it. */
export function suggOut(s: State, g: Suggestion) {
  return {
    id: g.id, status: g.status, title: g.title, why: g.why, due: g.due, priority: g.pri, effort: g.loe ? LOE[g.loe].label : null,
    account: g.accountId ? s.accounts.find((a) => a.id === g.accountId)?.name ?? null : null,
    ...(g.people?.length && { people: g.people.map((id) => s.people.find((p) => p.id === id)?.name ?? id) }),
    ...(g.tags?.length && { tags: g.tags }),
    source: g.source === "notes" ? "notes" : "email",
    ...(g.source === "notes" ? { note: g.from ?? null, note_url: g.url ?? null } : { from: g.from ?? null, subject: g.subject ?? null, email_url: g.url ?? null, received: g.receivedAt ?? null }),
    details: htmlToMd(g.desc), proposed_at: new Date(g.created).toISOString(), ...(g.taskId && { task_id: g.taskId }),
    ...(g.status === "pending" && (() => { const p = ghostPlan(s, g); return p.kind !== "fits" && { if_accepted: planOut(p) }; })()),
  };
}
const notesOf = (s: State, by: Parameters<typeof notesFor>[1]) => notesFor(s, by).slice(0, 20).map((n) => noteOut(s, n));
/** A to-do's size against its subtasks, and what's left of it (lib/capacity.ts). */
function effortDetail(s: State, t: Task) {
  const ix = indexTasks(s.tasks), i = sizeInfo(t, ix);
  return {
    size: t.loe ? LOE[t.loe].label : null, ...(t.loe && { range: LOE[t.loe].range, budget: fmtMin(LOE[t.loe].plan) }),
    ...(i.kids && { subtasks_sized: `${i.kidsSized}/${i.kids}`, subtasks_add_up_to: fmtMin(i.kidsMin) }),
    remaining: fmtMin(i.left),
    ...(i.needsBreakdown && { needs_breakdown: "Epic: break it into at least two subtasks of XL or smaller (L and M are ideal), each with its own effort." }),
    ...(i.tooBig.length && { subtasks_too_big: i.tooBig.map((k) => `${taskRef(k)} ${k.title}`) }),
    ...(i.rolled && { rolled_up: "Its effort is the sum of its subtasks' (size the subtasks, not this task)." }),
    ...(i.overflow && { note: `Its subtasks add up to ${fmtMin(i.kidsMin)}, more than fits in a day (8 h): split it into separate tasks.` }),
    ...(!t.loe && !t.done && !i.kidsSized && { note: "Not sized yet: set effort with update_task." }),
  };
}
const dayName = (d: string) => (d === addDays(0) ? "today" : new Date(d + "T00:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }));
const planOut = (p: RoomPlan) => ({
  summary: describePlan(p, dayName, (t) => `${taskRef(t)} ${t.title}`),
  ...(p.kind === "make-room" && { moves: p.moves.map((m) => ({ ref: taskRef(m.task), title: m.task.title, from: m.from, to: m.to, frees: fmtMin(m.minutes) })) }),
  ...(p.kind === "move-it" && { nearest_day_with_room: p.to }),
});
/**
 * The capacity of a to-do's day, for tool results after creating or rescheduling it: booked vs the workday, and when it's
 * over, a plan to make room (lower-priority work to move, or the nearest day with room). Nothing for meetings or done tasks.
 */
function dayCapacity(s: State, t: Task) {
  const today = addDays(0), ix = indexTasks(s.tasks);
  let d: string | null = null;
  for (let x: Task | undefined = t, i = 0; x && i < 20; x = x.parentId ? ix.byId.get(x.parentId) : undefined, i++) if (x.due) { d = x.due; break; }
  if (t.meeting || t.done || !d) return {};
  const L = loadByDay(s, d < today ? today : d, d < today ? today : d, today, ix).values().next().value!;
  const p = roomPlan(s, { date: d, minutes: 0, pri: t.pri, exclude: t.id }, today, ix);
  return {
    day_capacity: {
      date: L.date, booked: fmtMin(L.booked), capacity: fmtMin(L.capacity), status: L.over ? `over by ${fmtMin(L.over)}` : `${fmtMin(L.free)} free`,
      ...(!t.loe && !rollsUp(t, ix) && { note: "This task isn't sized, so it isn't counted yet. Set its effort." }),
      ...(p.kind !== "fits" && { make_room: planOut(p) }),
    },
  };
}
/** What accepting a ghost task would do to its day (lib/capacity.ts roomPlan). */
const ghostPlan = (s: State, g: Suggestion, due = g.due, loe = g.loe, pri = g.pri) =>
  roomPlan(s, { date: due ?? addDays(0), minutes: loe ? LOE[loe].plan : 0, pri, flexible: !due });
/** One day's load, as get_capacity returns it. */
function dayOut(L: DayLoad) {
  const wd = new Date(L.date + "T00:00").toLocaleDateString("en-US", { weekday: "short" });
  return {
    date: L.date, weekday: wd, capacity: fmtMin(L.capacity), booked: fmtMin(L.booked),
    status: L.over ? `over by ${fmtMin(L.over)}` : L.free ? `${fmtMin(L.free)} free` : "full",
    meetings: fmtMin(L.meetings), todos: fmtMin(L.todo), ...(L.overdue && { overdue_carried_in: fmtMin(L.overdue) }), ...(L.done && { done_today: fmtMin(L.done) }),
    minutes: { capacity: L.capacity, booked: L.booked, meetings: L.meetings, todos: L.todo, overdue: L.overdue, done: L.done, free: L.free, over: L.over },
    sized_todos: L.sized,
    ...(L.unsized.length && { unsized: L.unsized.map((t) => `${taskRef(t)} ${t.title}`) }),
    ...(L.epics.length && { needs_breakdown: L.epics.map((t) => `${taskRef(t)} ${t.title}`) }),
  };
}
export function detail(s: State, t: Task) {
  const { description_preview: _, ...base } = summary(s, t);
  return {
    ...base,
    ...(!t.meeting && { effort_detail: effortDetail(s, t) }),
    project_id: t.projId, initiative_id: t.initId,
    description: htmlToMd(t.desc),
    subtasks: sortTasks(s.tasks.filter((x) => x.parentId === t.id), "created", "asc").map((x) => summary(s, x)),
    comments: (t.comments ?? []).map((c) => ({ id: c.id, at: new Date(c.at).toISOString(), edited: !!c.edited, text: htmlToMd(c.html) })),
    tickets: (t.tickets ?? []).map((id) => s.tickets.find((x) => x.id === id)).filter((x): x is Ticket => !!x).map((x) => ticketOut(s, x)),
    ...(notesFor(s, { taskId: t.id }).length && { confluence_notes: notesOf(s, { taskId: t.id }) }),
    created_at: new Date(t.created).toISOString(),
    ...(t.doneAt && t.done && { completed_at: new Date(t.doneAt).toISOString() }),
    ...(t.recur && { times_completed: t.completions ?? 0 }),
  };
}
export function ticketOut(s: State, t: Ticket, full = false) {
  return {
    id: t.id, key: t.key, source: TICKET_SOURCES[t.source], title: t.title, status: t.status, url: t.url ?? null,
    account: (t.accountId && s.accounts.find((a) => a.id === t.accountId)?.name) || t.accountName || null,
    ...(t.requester && { requester: t.requester }), ...(t.owner && { owner: t.owner }),
    ...(t.requesterSlack && { requester_slack: t.requesterSlack }), ...(t.ownerSlack && { owner_slack: t.ownerSlack }), ...(t.products?.length && { products: t.products }),
    ...(t.requestType && { request_type: t.requestType }), ...(t.stage && { stage: t.stage }), ...(t.openedOn && { opened_on: t.openedOn }),
    ...(t.summary && { summary: full ? t.summary : t.summary.slice(0, 240) }),
    ...(full && t.context && { context: t.context }), ...(full && t.notes && { notes: t.notes }),
    ...(full && { tasks: s.tasks.filter((x) => x.tickets?.includes(t.id)).map((x) => ({ id: x.id, title: x.title, completed: x.done })) }),
    phase: ticketPhase(t), ...(t.mine && { mine: true }), ...(t.assignees?.length && { assignees: t.assignees }),
    ...(t.segment && { segment: t.segment }), ...(t.tier && { tier: t.tier }), ...(t.postedAt && { posted_at: new Date(t.postedAt).toISOString() }),
    ...(t.replies && { replies: t.replies }),
    ...(t.lastSeen && { last_seen: t.lastSeen }), ...(t.closedAt && { closed_at: new Date(t.closedAt).toISOString() }),
  };
}
const groupOut = (s: State, g: Group): unknown => ({
  group: g.label || "(ungrouped)", tasks: g.tasks.map((t) => summary(s, t)),
  ...(g.children?.length && { subgroups: g.children.map((c) => groupOut(s, c)) }),
});

export function personOut(s: State, p: Person, full = false) {
  const ts = s.tasks.filter((t) => t.people?.includes(p.id));
  return {
    id: p.id, name: p.name, ...(p.role && { role: p.role }), ...(p.email && { email: p.email }), ...(p.company && { company: p.company }),
    ...(p.accountId && { account: s.accounts.find((a) => a.id === p.accountId)?.name ?? null }),
    ...(p.tags?.length && { tags: p.tags }),
    ...(p.projects?.length && { projects: p.projects.map((id) => s.projects.find((x) => x.id === id)?.name ?? id) }),
    ...(p.slack?.length && { slack: p.slack }), ...(p.avatar && { avatar: p.avatar }),
    ...(p.managerId && { reports_to: s.people.find((x) => x.id === p.managerId)?.name ?? p.managerId }),
    ...(reportsOf(s.people, p.id).length && { direct_reports: reportsOf(s.people, p.id).map((x) => x.name) }),
    open_tasks: ts.filter((t) => !t.done).length,
    ...(full ? { notes: htmlToMd(p.notes ?? ""), confluence_notes: notesOf(s, { personId: p.id }), tasks: ts.map((t) => summary(s, t)) } : p.notes && { notes_preview: plain(p.notes).slice(0, 160) }),
  };
}

// ---- shared schema bits ----
const pri = z.number().int().min(1).max(4).describe("1 = highest (red) … 4 = none");
const due = z.string().describe('YYYY-MM-DD, or "today", "tomorrow", a weekday like "fri"');
const repeat = z.string().describe('e.g. "daily", "weekdays", "every 2 weeks", "every mon and thu", "monthly", "yearly"');
const md = z.string().describe("Markdown: **bold**, *italic*, lists, - [ ] checklists, `code`, > quotes, links, headings");
const RO = { readOnlyHint: true }, DESTRUCTIVE = { destructiveHint: true };
const tagsIn = z.array(z.string()).describe("Tag names (lowercase, no #)");
const peopleIn = z.array(z.string()).describe("People by name, id, email or Slack user id");
const health = z.enum(["healthy", "watch", "at_risk", "churned"]);
const effort = z.string().describe(
  'Level of effort: XS (under 5 min, trivial), S (under 30 min), M (under 1 h), L (under 2 h), XL (under 4 h), Epic (under 8 h; must be broken into subtasks). ' +
  'A duration like "45m" or "3h" also works (the smallest size it fits). Nothing is bigger than Epic: split work over 8 h into several tasks.');
function toEffort(v: string): Loe {
  const l = toLoe(v);
  if (!l) throw new UserError(`Couldn't read effort "${v}". Use XS, S, M, L, XL or Epic, or a duration like "45m" or "3h".`);
  return l;
}

// ---- task edits (update_task and update_tasks) ----
const editFields = {
  title: z.string().min(1).optional(),
  description: md.optional().describe("Replaces the description"), append_description: md.optional().describe("Appended to the description"),
  due: due.nullable().optional(), priority: pri.optional(), repeat: repeat.nullable().optional(),
  effort: effort.nullable().optional().describe("Set the effort, or null to clear it. " + effort.description),
  project: z.string().nullable().optional(), initiative: z.string().nullable().optional(),
  parent_id: z.string().nullable().optional().describe("Make it a subtask of another task, or null for top-level"),
  account: z.string().nullable().optional().describe("Link to an account, or null to unlink"),
  tags: tagsIn.optional().describe("Replace all tags"), add_tags: tagsIn.optional(), remove_tags: tagsIn.optional(),
  people: peopleIn.optional().describe("Replace all linked people"), add_people: peopleIn.optional(), remove_people: peopleIn.optional(),
};
type TaskEdit = { [K in keyof typeof editFields]?: z.infer<(typeof editFields)[K]> };
/** Whether an edit can change a day's load (so the result should include day_capacity). */
const movesDay = (a: TaskEdit) => a.due !== undefined || a.effort !== undefined || a.priority !== undefined || a.parent_id !== undefined;
/** Apply one update_task-style edit to a task; throws UserError on anything invalid. */
function applyEdit(s: State, t: Task, a: TaskEdit): State {
  const p: Partial<Task> = {};
  if (a.people || a.add_people || a.remove_people) {
    p.people = editList(t.people, a.people && personIds(s, a.people), a.add_people && personIds(s, a.add_people), a.remove_people && personIds(s, a.remove_people));
  }
  if (a.title !== undefined) p.title = a.title.trim();
  if (a.description !== undefined) p.desc = mdToHtml(a.description);
  if (a.append_description) p.desc = (p.desc ?? t.desc) + mdToHtml(a.append_description);
  if (a.due === null && !t.parentId) throw new UserError("Top-level tasks always have a due date. Give a new date instead of null.");
  if (a.due !== undefined) p.due = a.due === null ? null : toDate(a.due);
  if (a.priority !== undefined) p.pri = a.priority;
  if (a.effort !== undefined) {
    if (a.effort !== null && t.meeting) throw new UserError("Meetings don't take an effort size; their calendar time counts.");
    if (rollsUp(t, indexTasks(s.tasks))) throw new UserError(`${taskRef(t)}'s effort rolls up from its subtasks; size the subtasks instead.`);
    p.loe = a.effort === null ? undefined : toEffort(a.effort);
  }
  if (a.repeat !== undefined) { p.recur = toRecur(a.repeat); if (p.recur && !t.due && p.due === undefined) p.due = addDays(0); }
  if (a.project !== undefined) { p.projId = a.project === null ? null : findProject(s, a.project).id; p.initId = null; }
  if (a.initiative !== undefined) {
    const projId = p.projId !== undefined ? p.projId : t.projId;
    if (a.initiative === null) p.initId = null;
    else if (!projId) throw new UserError("Task has no project; set project first.");
    else p.initId = findInit(findProject(s, projId), a.initiative).id;
  }
  if (a.parent_id !== undefined) {
    if (a.parent_id !== null) {
      const parent = findTask(s, a.parent_id);
      if (parent.id === t.id || descendants(s.tasks, t.id).includes(parent.id)) throw new UserError("That would create a cycle.");
      Object.assign(p, { projId: parent.projId, initId: parent.initId });
    }
    p.parentId = a.parent_id === null ? null : findTask(s, a.parent_id).id;
  }
  if (a.account !== undefined) p.accountId = a.account === null ? null : findAccount(s, a.account).id;
  if (a.tags || a.add_tags || a.remove_tags) {
    const rm = new Set((a.remove_tags ?? []).map(normTag));
    const next = [...new Set([...(a.tags ?? t.tags ?? []).map(normTag), ...(a.add_tags ?? []).map(normTag)])].filter((g) => g && !rm.has(g));
    p.tags = next.length ? next : undefined;
  }
  return patchTask(s, t.id, p);
}

export function buildServer() {
  const server = new McpServer({ name: "tasks", version: "1.0.0" }, {
    instructions:
      "Personal task manager. Hierarchy: Project › Initiative › Task › Subtasks. Tasks without a project are in the Inbox. " +
      "Tasks can also link to a customer Account (health, tier, ARR, renewal, contacts, notes), to People, and carry tags. " +
      "People (list_people) are the colleagues and contacts you work with: notes, tags, linked projects and tasks. People can have a manager (reports_to), which builds each account's org chart (get_org_chart). " +
      "Priorities are 1 (highest) to 4. Dates are local YYYY-MM-DD. Descriptions and comments are Markdown. " +
      "Rules (list_rules) are standing requirements, e.g. \"on every call with a CSM/AE, invite my onboarding buddy\": they apply automatically on every save to open tasks due today or later. " +
      "When the user describes an ongoing requirement rather than a one-off task, suggest a rule. " +
      "Every task has a short ref like T-42 (the `ref` field); show it when listing tasks so the user can refer to them, and pass it anywhere a task id is asked for. " +
      "Use list_tasks to find task ids; projects and initiatives can be referenced by name or id. " +
      "Tickets (CE requests, Jira issues) store details from other systems and attach to tasks; CE requests are imported from #ce-postsales-recap by the 06:00 daily sync. " +
      "Meetings are synced from Google Calendar by the same daily sync, as tasks (one per meeting, due that day, with a `meeting` time); the calendar owns their title, due date and description, so change meetings in Google Calendar, not here. " +
      "Notes live in the user's Confluence notes space (meetings, accounts, people, daily log); the daily sync mirrors them (list_notes) and links them to meeting tasks, accounts and people. Edit notes in Confluence, not here. " +
      "Ghost tasks (list_suggestions) are tasks proposed from new email and from action items in notes by the daily sync; they only become tasks when the user accepts them, so never accept or decline one unless the user asks. " +
      "Completing a recurring task advances it to its next due date instead of closing it. " +
      "Effort (LOE): every to-do gets a t-shirt size, used to plan each day's capacity: XS (under 5 min, trivial; counts as 0), S (under 30 min), M (under 1 h), " +
      "L (under 2 h), XL (under 4 h), Epic (under 8 h). Set `effort` on every task you create, estimating it from the work when the user didn't say. " +
      "Nothing is bigger than Epic: work over 8 hours must be split into several tasks. An Epic must be broken into subtasks (create_task with parent_id), " +
      "at least two XL and ideally L and M pieces, each with its own effort. Subtask efforts roll up: a task with sized subtasks gets their sum as its effort " +
      "(the app keeps it in step), so size the subtasks, not the parent, and put the parent's own work in a subtask. " +
      "Meetings have no effort; their calendar time counts. Day capacity: get_capacity shows each day's booked time (meetings + sized to-dos, overdue work " +
      "carried into today) against the workday. Always take it into account when creating or rescheduling a task: create_task, quick_add, update_task and " +
      "accept_suggestion return `day_capacity` for its day, with a `make_room` plan when the day is over (lower-priority to-dos to move, or the nearest workday " +
      "with room). Tell the user, and reorganize (update_task due dates) when they agree or asked you to plan; when no date was given, pick a day with room. " +
      "Show each to-do's size when listing tasks, and offer to size unsized ones (size_tasks).",
  });

  server.registerTool("list_tasks", {
    title: "List tasks",
    description: "List tasks the way the app shows them: pick a view or a project/initiative, then filter, sort and group. Open top-level tasks by default.",
    inputSchema: {
      view: z.enum(["inbox", "today", "upcoming", "all"]).optional().describe("Ignored if project/initiative given. Default: all"),
      project: z.string().optional(), initiative: z.string().optional().describe("Requires project"),
      search: z.string().optional().describe("Matches title and description"),
      priorities: z.array(pri).optional(),
      due: z.enum(["any", "overdue", "today", "week", "nodate"]).optional(),
      include_completed: z.boolean().optional(),
      include_subtasks: z.boolean().optional().describe("Also list subtasks as their own rows"),
      parent_id: z.string().optional().describe("Only the subtasks of this task"),
      sort: z.enum(["next", "due", "pri", "title", "created"]).optional().describe("next = do order: overdue/today, then this week, then by priority"), order: z.enum(["asc", "desc"]).optional(),
      group_by: z.enum(["none", "project", "account", "due", "pri"]).optional(),
      account: z.string().optional().describe("Only tasks linked to this account (name or id)"),
      tags: tagsIn.optional().describe("Tasks having all of these tags"),
      due_from: z.string().optional().describe("YYYY-MM-DD inclusive; with due_to gives a calendar range (day/week/month)"),
      due_to: z.string().optional(),
      effort: z.array(z.string()).optional().describe('Only to-dos of these sizes (XS, S, M, L, XL, Epic); "none" = not sized yet'),
    },
    annotations: RO,
  }, safe(async (a) => {
    const s = await load(), today = addDays(0);
    const sizes = a.effort?.map((x) => (/^(none|unsized|null)$/i.test(x.trim()) ? "none" : toEffort(x)));
    let v = a.view ?? "all";
    if (a.project) { const p = findProject(s, a.project); v = "p:" + p.id; if (a.initiative) v = "i:" + findInit(p, a.initiative).id; }
    const acct = a.account ? findAccount(s, a.account) : undefined;
    const ranged = !!(a.due_from || a.due_to);
    const parentId = a.parent_id ? findTask(s, a.parent_id).id : null;
    const base = (parentId ? s.tasks.filter((t) => t.parentId === parentId)
      : s.tasks.filter((t) => inView(a.include_subtasks || ranged ? { ...t, parentId: null } : t, v, today)))
      .filter((t) => (!acct || t.accountId === acct.id) && (!a.due_from || (!!t.due && t.due >= a.due_from)) && (!a.due_to || (!!t.due && t.due <= a.due_to)))
      .filter((t) => !sizes || (!t.meeting && sizes.includes(t.loe ?? "none")));
    const d = defaultDisplay(v);
    const shown = sortTasks(applyFilters(base, {
      ...d, pri: a.priorities ?? [], due: a.due ?? "any", showDone: !!a.include_completed, tags: a.tags?.map(normTag),
    }, a.search ?? "", today), a.sort ?? d.sort, a.order ?? d.dir);
    const g = a.group_by ?? "none";
    return g === "none" ? { count: shown.length, tasks: shown.map((t) => summary(s, t)) }
      : { count: shown.length, groups: groupTasks(shown, g, s, v, today).map((x) => groupOut(s, x)) };
  }));

  server.registerTool("get_task", {
    title: "Get task", description: "Full task: Markdown description, subtasks, comments, dates.",
    inputSchema: { id: z.string() }, annotations: RO,
  }, safe(async ({ id }) => { const s = await load(); return detail(s, findTask(s, id)); }));

  server.registerTool("create_task", {
    title: "Create task",
    description: "Create a task (or a subtask with parent_id — subtasks inherit the parent's project/initiative). Always give it an effort. " +
      "For an Epic, create it and then its subtasks (each XL or smaller) with parent_id.",
    inputSchema: {
      title: z.string().min(1), description: md.optional(), due: due.optional(), priority: pri.optional(), repeat: repeat.optional(),
      effort: effort.optional(),
      project: z.string().optional().describe("Name or id; omit for Inbox"), initiative: z.string().optional(),
      parent_id: z.string().optional(), create_missing: z.boolean().optional().describe("Create the project/initiative if it doesn't exist"),
      account: z.string().optional().describe("Link to an account (name or id)"), tags: tagsIn.optional(), people: peopleIn.optional(),
    },
  }, safe(async (a) => {
    let id = "";
    const s = await mutate((s) => {
      let projects = s.projects, projId: string | null = null, initId: string | null = null;
      if (a.parent_id) { const p = findTask(s, a.parent_id); projId = p.projId; initId = p.initId; }
      else if (a.project) {
        let p = s.projects.find((x) => x.id === a.project || eq(x.name, a.project!));
        if (!p && !a.create_missing) findProject(s, a.project);
        if (!p) { p = { id: uid(), name: a.project, color: COLORS[projects.length % COLORS.length], initiatives: [] }; projects = [...projects, p]; }
        projId = p.id;
        if (a.initiative) {
          let i = p.initiatives.find((x) => x.id === a.initiative || eq(x.name, a.initiative!));
          if (!i && !a.create_missing) findInit(p, a.initiative);
          if (!i) { i = { id: uid(), name: a.initiative }; const np = { ...p, initiatives: [...p.initiatives, i] }; projects = projects.map((x) => (x.id === np.id ? np : x)); }
          initId = i.id;
        }
      } else if (a.initiative) throw new UserError("initiative requires project");
      const recur = a.repeat ? toRecur(a.repeat) : null;
      const task: Task = {
        id: (id = uid()), title: a.title.trim(), desc: a.description ? mdToHtml(a.description) : "", done: false,
        due: a.due ? toDate(a.due) : recur ? addDays(0) : null, pri: a.priority ?? 4, projId, initId,
        parentId: a.parent_id ? findTask(s, a.parent_id).id : null, recur, created: Date.now(),
        ...(a.effort && { loe: toEffort(a.effort) }),
        accountId: a.account ? findAccount(s, a.account).id : a.parent_id ? findTask(s, a.parent_id).accountId ?? null : null,
        ...(a.tags?.length && { tags: [...new Set(a.tags.map(normTag))] }),
        ...(a.people?.length && { people: personIds(s, a.people) }),
      };
      return { ...s, projects, tasks: [...s.tasks, task] };
    });
    const t = findTask(s, id);
    return { ...detail(s, t), ...dayCapacity(s, t) };
  }));

  server.registerTool("quick_add", {
    title: "Quick add",
    description: 'Add a task using the app\'s natural-language syntax, e.g. "Pay rent every month p1 #Home" or "Draft deck fri #Work /Q1-planning". ' +
      "Understands today/tomorrow/weekdays, p1–p4, #project, /initiative and @account (hyphens become spaces; created if missing), +tag, repeat phrases, " +
      "and effort as ~XS ~S ~M ~L ~XL ~Epic or ~45m / ~3h. Include an effort.",
    inputSchema: { text: z.string().min(1) },
  }, safe(async ({ text }) => {
    const p = parse(text);
    if (!p.title) throw new UserError("Nothing left for a title after parsing.");
    let id = "";
    const s = await mutate((s) => {
      let projects = s.projects;
      let proj = p.proj ? projects.find((x) => eq(x.name, p.proj!)) : undefined;
      if (p.proj && !proj) { proj = { id: uid(), name: p.proj, color: COLORS[projects.length % COLORS.length], initiatives: [] }; projects = [...projects, proj]; }
      let initId: string | null = null;
      if (p.init && proj) {
        const found = proj.initiatives.find((i) => eq(i.name, p.init!));
        initId = found?.id ?? uid();
        if (!found) { const np = { ...proj, initiatives: [...proj.initiatives, { id: initId, name: p.init }] }; projects = projects.map((x) => (x.id === np.id ? np : x)); }
      }
      let accounts = s.accounts, acct = p.acct ? accounts.find((x) => eq(x.name, p.acct!)) : undefined;
      if (p.acct && !acct) { acct = newAccount(p.acct, accounts.length); accounts = [...accounts, acct]; }
      const task: Task = { id: (id = uid()), title: p.title, desc: "", done: false, due: p.due, pri: p.pri ?? 4, projId: proj?.id ?? null, initId, recur: p.recur,
        accountId: acct?.id ?? null, ...(p.tags.length && { tags: p.tags }), ...(p.loe && { loe: p.loe }), created: Date.now() };
      return { ...s, projects, accounts, tasks: [...s.tasks, task] };
    });
    const t = findTask(s, id);
    return { ...summary(s, t), ...dayCapacity(s, t) };
  }));

  server.registerTool("update_task", {
    title: "Update task",
    description: "Change any task field. Pass null to clear repeat/initiative (or due, on subtasks only: top-level tasks always have a due date), project null to move to Inbox. Moving a task moves its subtasks. " +
      "To change several tasks, use update_tasks instead.",
    inputSchema: { id: z.string(), ...editFields },
  }, safe(async (a) => {
    const s = await mutate((s) => applyEdit(s, findTask(s, a.id), a));
    const t = findTask(s, a.id);
    return { ...detail(s, t), ...(movesDay(a) && dayCapacity(s, t)) };
  }));

  server.registerTool("update_tasks", {
    title: "Update tasks (bulk)",
    description: "Change many tasks in one call, all or nothing (if any change fails, none are saved). Takes any update_task field, plus completed. " +
      "Use ids + changes to apply the same change to every task (e.g. move them all to friday, add a tag, set priority), " +
      "and/or updates for per-task changes (e.g. a different due date or title each). When a task is in both, its own update wins field by field. " +
      "Returns each task's summary, plus day_capacity for every day whose load changed.",
    inputSchema: {
      ids: z.array(z.string()).max(200).optional().describe("Task ids or refs (T-42) that get `changes`"),
      changes: z.object({ ...editFields, completed: z.boolean().optional().describe("Complete (true) or reopen (false); recurring tasks advance instead") })
        .optional().describe("Applied to every task in ids"),
      updates: z.array(z.object({
        id: z.string().describe("Task id or ref (T-42)"), ...editFields,
        completed: z.boolean().optional().describe("Complete (true) or reopen (false); recurring tasks advance instead"),
      })).max(200).optional().describe("Per-task changes"),
    },
  }, safe(async (a) => {
    if (a.ids?.length && !a.changes) throw new UserError("ids needs changes: say what to change on those tasks.");
    if (!a.ids?.length && !a.updates?.length) throw new UserError("Nothing to update: pass ids + changes, or updates.");
    type Edit = NonNullable<typeof a.updates>[number];
    const plan: Edit[] = [];
    const s = await mutate((s) => {
      // Merge shared + per-task changes by resolved task id, keeping the order tasks were first named.
      const byId = new Map<string, Edit>();
      const find = (id: string) => { try { return findTask(s, id); } catch (e) { throw new UserError(`${(e as Error).message} Nothing was saved.`); } };
      for (const id of a.ids ?? []) { const t = find(id); byId.set(t.id, { ...byId.get(t.id), ...a.changes, id: t.id }); }
      for (const u of a.updates ?? []) { const t = find(u.id); byId.set(t.id, { ...byId.get(t.id), ...u, id: t.id }); }
      let next = s;
      for (const e of byId.values()) {
        const t = findTask(next, e.id);
        try {
          next = applyEdit(next, t, e);
          if (e.completed !== undefined) next = patchTask(next, t.id, { done: e.completed });
        } catch (err) {
          throw err instanceof UserError ? new UserError(`${taskRef(t) || t.id} (${t.title}): ${err.message} Nothing was saved.`) : err;
        }
        plan.push(e);
      }
      return next;
    });
    // One capacity check per affected day (the first task listed on that day carries it).
    const days = new Map<string, unknown>();
    for (const e of plan) {
      if (!movesDay(e) && e.completed === undefined) continue;
      const c = dayCapacity(s, findTask(s, e.id)).day_capacity;
      if (c && !days.has(c.date)) days.set(c.date, c);
    }
    return { updated: plan.length, tasks: plan.map((e) => summary(s, findTask(s, e.id))), ...(days.size && { day_capacity: [...days.values()] }) };
  }));

  // ---- effort & capacity (lib/capacity.ts) ----
  server.registerTool("get_capacity", {
    title: "Day capacity",
    description: "How booked each day is: the workday's capacity vs meetings (calendar time) plus sized to-dos (open work due that day; overdue work is carried into today, " +
      "and today also counts what was completed). Lists each day's unsized to-dos and Epics that still need breaking down. Use it to plan days and to pick a day with room.",
    inputSchema: {
      from: due.optional().describe("First day (default today)"),
      days: z.number().int().min(1).max(31).optional().describe("How many days (default 7)"),
    },
    annotations: RO,
  }, safe(async ({ from, days }) => {
    const s = await load(), today = addDays(0);
    const start = from ? toDate(from) : today;
    const end = new Date(start + "T00:00"); end.setDate(end.getDate() + (days ?? 7) - 1);
    const L = loadByDay(s, start, ymd(end), today);
    return {
      day_hours: dayHours(s), sizes: Object.values(LOE).map((x) => `${x.label}: ${x.range} (planned as ${fmtMin(x.plan)})`),
      days: [...L.values()].map(dayOut),
    };
  }));
  server.registerTool("set_day_capacity", {
    title: "Set workday capacity",
    description: "Set how many hours of work fit in a day, before meetings (default 8). Applies to every day.",
    inputSchema: { hours: z.number().min(1).max(16) },
  }, safe(async ({ hours }) => {
    const s = await mutate((s) => ({ ...s, prefs: { ...s.prefs, dayHours: hours } }));
    return `Workday capacity is now ${dayHours(s)}h.`;
  }));
  server.registerTool("size_tasks", {
    title: "Size tasks",
    description: "Set the effort of several to-dos at once (e.g. after reviewing unsized ones from list_tasks with effort [\"none\"]). Epics still need subtasks afterwards.",
    inputSchema: {
      sizes: z.array(z.object({ id: z.string().describe("Task id or ref (T-42)"), effort: effort.nullable().describe("Size, or null to clear") })).min(1).max(200),
    },
  }, safe(async ({ sizes }) => {
    const done: string[] = [];
    const s = await mutate((s) => {
      let next = s;
      for (const { id, effort: e } of sizes) {
        const t = findTask(next, id);
        if (t.meeting) throw new UserError(`${taskRef(t) || t.id} is a meeting; meetings don't take an effort size.`);
        if (rollsUp(t, indexTasks(next.tasks))) throw new UserError(`${taskRef(t)}'s effort rolls up from its subtasks; size the subtasks instead.`);
        next = patchTask(next, t.id, { loe: e === null ? undefined : toEffort(e) });
        done.push(t.id);
      }
      return next;
    });
    const ix = indexTasks(s.tasks);
    return done.map((id) => { const t = findTask(s, id); return { ref: taskRef(t), title: t.title, effort: t.loe ? LOE[t.loe].label : null, ...(sizeInfo(t, ix).needsBreakdown && { needs_breakdown: true }) }; });
  }));

  server.registerTool("complete_task", {
    title: "Complete / reopen task",
    description: "Complete a task (also completes its subtasks). Recurring tasks advance to their next date instead. completed:false reopens.",
    inputSchema: { id: z.string(), completed: z.boolean().optional().describe("Default true") },
  }, safe(async ({ id, completed = true }) => {
    const s = await mutate((s) => patchTask(s, findTask(s, id).id, { done: completed }));
    return summary(s, findTask(s, id));
  }));

  server.registerTool("delete_task", {
    title: "Delete task", description: "Permanently delete a task and all of its subtasks.",
    inputSchema: { id: z.string() }, annotations: DESTRUCTIVE,
  }, safe(async ({ id }) => {
    let n = 0;
    await mutate((s) => { const t = findTask(s, id); n = descendants(s.tasks, t.id).length; return removeTask(s, t.id); });
    return `Deleted task ${id}${n ? ` and ${n} subtask(s)` : ""}.`;
  }));

  server.registerTool("delete_tasks", {
    title: "Delete tasks (bulk)", description: "Permanently delete several tasks and all of their subtasks, all or nothing (an unknown id deletes none).",
    inputSchema: { ids: z.array(z.string()).min(1).max(200).describe("Task ids or refs (T-42)") }, annotations: DESTRUCTIVE,
  }, safe(async ({ ids }) => {
    const gone: string[] = [];
    let subs = 0;
    await mutate((s) => {
      const ts = ids.map((id) => findTask(s, id));
      let next = s;
      for (const t of ts) {
        if (!next.tasks.some((x) => x.id === t.id)) continue; // already removed as a subtask of an earlier one
        subs += descendants(next.tasks, t.id).length;
        gone.push(`${taskRef(t) || t.id} ${t.title}`);
        next = removeTask(next, t.id);
      }
      return next;
    });
    return { deleted: gone, ...(subs && { subtasks_deleted: subs }) };
  }));

  // ---- comments ----
  server.registerTool("add_comment", {
    title: "Add comment", description: "Add a comment to a task.", inputSchema: { task_id: z.string(), text: md },
  }, safe(async ({ task_id, text }) => {
    const s = await mutate((s) => { const t = findTask(s, task_id); return patchTask(s, t.id, { comments: [...(t.comments ?? []), { id: uid(), html: mdToHtml(text), at: Date.now() }] }); });
    return detail(s, findTask(s, task_id)).comments;
  }));
  server.registerTool("update_comment", {
    title: "Edit comment", description: "Replace a comment's text.", inputSchema: { task_id: z.string(), comment_id: z.string(), text: md },
  }, safe(async ({ task_id, comment_id, text }) => {
    const s = await mutate((s) => {
      const t = findTask(s, task_id);
      if (!t.comments?.some((c) => c.id === comment_id)) throw new UserError(`No comment ${comment_id} on that task.`);
      return patchTask(s, t.id, { comments: t.comments.map((c) => (c.id === comment_id ? { ...c, html: mdToHtml(text), edited: Date.now() } : c)) });
    });
    return detail(s, findTask(s, task_id)).comments;
  }));
  server.registerTool("delete_comment", {
    title: "Delete comment", description: "Delete a comment.", inputSchema: { task_id: z.string(), comment_id: z.string() }, annotations: DESTRUCTIVE,
  }, safe(async ({ task_id, comment_id }) => {
    await mutate((s) => { const t = findTask(s, task_id); return patchTask(s, t.id, { comments: (t.comments ?? []).filter((c) => c.id !== comment_id) }); });
    return "Comment deleted.";
  }));

  // ---- projects & initiatives ----
  const setProjects = (s: State, fn: (ps: Project[]) => Project[]) => ({ ...s, projects: fn(s.projects) });
  const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/).describe("Hex color like #6366f1");
  const projExtras = {
    description: z.string().max(300).nullable().optional().describe("Short description; null clears"),
    icon: z.enum(PROJECT_ICONS).nullable().optional().describe("Sidebar/header icon; null shows the color dot"),
    account: z.string().nullable().optional().describe("Default account (name or id) for new tasks in this project; null clears"),
    tags: z.array(z.string()).optional().describe("Default tags added to new tasks in this project ([] clears)"),
  };
  type Extras = { description?: string | null; icon?: ProjectIcon | null; account?: string | null; tags?: string[] };
  const extras = (s: State, a: Extras): Partial<Project> => ({
    ...(a.description !== undefined && { desc: a.description?.trim() || undefined }),
    ...(a.icon !== undefined && { icon: a.icon ?? undefined }),
    ...(a.account !== undefined && { accountId: a.account === null ? null : findAccount(s, a.account).id }),
    ...(a.tags !== undefined && { tags: a.tags.map(normTag).filter(Boolean).length ? [...new Set(a.tags.map(normTag).filter(Boolean))] : undefined }),
  });

  server.registerTool("list_projects", {
    title: "List projects", description: "Projects with their initiatives and open task counts (plus Inbox).", annotations: RO,
  }, safe(async () => {
    const s = await load(), open = s.tasks.filter((t) => !t.done && !t.parentId);
    return {
      inbox_open: open.filter((t) => !t.projId).length,
      projects: s.projects.map((p) => ({
        id: p.id, name: p.name, color: p.color, open: open.filter((t) => t.projId === p.id).length,
        ...(p.desc && { description: p.desc }), ...(p.icon && { icon: p.icon }),
        ...(p.accountId && { default_account: s.accounts.find((a) => a.id === p.accountId)?.name }), ...(p.tags?.length && { default_tags: p.tags }),
        initiatives: p.initiatives.map((i) => ({ id: i.id, name: i.name, open: open.filter((t) => t.initId === i.id).length })),
      })),
    };
  }));
  server.registerTool("create_project", {
    title: "Create project", description: "Create a project.", inputSchema: { name: z.string().min(1), color: hex.optional(), ...projExtras },
  }, safe(async ({ name, color, ...rest }) => {
    const id = uid();
    await mutate((s) => {
      if (s.projects.some((p) => eq(p.name, name))) throw new UserError(`Project "${name}" already exists.`);
      return setProjects(s, (ps) => [...ps, { id, name: name.trim(), color: color ?? COLORS[ps.length % COLORS.length], initiatives: [], ...extras(s, rest) }]);
    });
    return { id, name };
  }));
  server.registerTool("update_project", {
    title: "Update project", description: "Rename, recolor or customize a project.", inputSchema: { project: z.string(), name: z.string().min(1).optional(), color: hex.optional(), ...projExtras },
  }, safe(async ({ project, name, color, ...rest }) => {
    let out: Project | undefined;
    await mutate((s) => { const p = findProject(s, project); out = { ...p, ...(name && { name: name.trim() }), ...(color && { color }), ...extras(s, rest) }; return setProjects(s, (ps) => ps.map((x) => (x.id === p.id ? out! : x))); });
    return out;
  }));
  server.registerTool("delete_project", {
    title: "Delete project", description: "Delete a project and its initiatives. Its tasks move to the Inbox.", inputSchema: { project: z.string() }, annotations: DESTRUCTIVE,
  }, safe(async ({ project }) => {
    let name = "";
    await mutate((s) => { const p = findProject(s, project); name = p.name; return deleteProject(s, p.id); });
    return `Deleted project ${name}; its tasks are now in the Inbox.`;
  }));
  server.registerTool("create_initiative", {
    title: "Create initiative", description: "Add an initiative to a project.", inputSchema: { project: z.string(), name: z.string().min(1) },
  }, safe(async ({ project, name }) => {
    const id = uid();
    await mutate((s) => {
      const p = findProject(s, project);
      if (p.initiatives.some((i) => eq(i.name, name))) throw new UserError(`"${name}" already exists in ${p.name}.`);
      return setProjects(s, (ps) => ps.map((x) => (x.id === p.id ? { ...x, initiatives: [...x.initiatives, { id, name: name.trim() }] } : x)));
    });
    return { id, name };
  }));
  server.registerTool("update_initiative", {
    title: "Rename initiative", description: "Rename an initiative.", inputSchema: { project: z.string(), initiative: z.string(), name: z.string().min(1) },
  }, safe(async ({ project, initiative, name }) => {
    await mutate((s) => {
      const p = findProject(s, project), i = findInit(p, initiative);
      return setProjects(s, (ps) => ps.map((x) => (x.id === p.id ? { ...x, initiatives: x.initiatives.map((y) => (y.id === i.id ? { ...y, name: name.trim() } : y)) } : x)));
    });
    return `Renamed to ${name}.`;
  }));
  server.registerTool("delete_initiative", {
    title: "Delete initiative", description: "Delete an initiative. Its tasks stay in the project.", inputSchema: { project: z.string(), initiative: z.string() }, annotations: DESTRUCTIVE,
  }, safe(async ({ project, initiative }) => {
    await mutate((s) => { const p = findProject(s, project), i = findInit(p, initiative); return deleteInitiative(s, p.id, i.id); });
    return "Initiative deleted.";
  }));

  // ---- tags & analytics ----
  server.registerTool("list_tags", {
    title: "List tags", description: "All tags in use (on tasks or people) with open-task and people counts.", annotations: RO,
  }, safe(async () => { const s = await load(); return allTags(s).map((tag) => ({ tag, open: s.tasks.filter((t) => !t.done && t.tags?.includes(tag)).length, people: s.people.filter((p) => p.tags?.includes(tag)).length })); }));
  server.registerTool("rename_tag", {
    title: "Rename / merge tag", description: "Rename a tag on every task (merges if the new name exists).", inputSchema: { from: z.string(), to: z.string() },
  }, safe(async ({ from, to }) => {
    const f = normTag(from), t2 = normTag(to);
    let n = 0;
    let m = 0;
    await mutate((s) => {
      n = s.tasks.filter((t) => t.tags?.includes(f)).length;
      m = s.people.filter((p) => p.tags?.includes(f)).length;
      return renameTag(s, f, t2);
    });
    return `Renamed #${f} → #${t2} on ${n} task(s) and ${m} person(s).`;
  }));
  server.registerTool("get_analytics", {
    title: "Analytics", description: "Same numbers as the Analytics tab: completions (7d/30d, daily), streak, open/overdue, load next 14 days (tasks due and booked minutes vs the workday), breakdowns by project/priority/tag, account health and renewals.",
    annotations: RO,
  }, safe(async () => analytics(await load())));

  // ---- accounts ----
  const acctOut = (s: State, a: Account, full = false) => {
    const open = s.tasks.filter((t) => !t.done && t.accountId === a.id);
    return {
      id: a.id, name: a.name, health: a.health, tier: a.tier ?? null, arr: a.arr ?? null, renewal: a.renewal ?? null,
      renews_in_days: a.renewal ? daysUntil(a.renewal) : null, website: a.website ?? null, open_tasks: open.length,
      ...(a.dx && { dx: { staff_id: a.dx.staffId ?? null, staff_url: staffLink(STAFF_URL(), a), connected_dx_account: a.dx.accountId ? `${a.dx.accountName} (${a.dx.accountId})` : null } }),
      ...(full ? { contacts: a.contacts, notes: htmlToMd(a.notes), confluence_notes: notesOf(s, { accountId: a.id }), tasks: sortTasks(open, "due", "asc").map((t) => summary(s, t)) } : { contacts: a.contacts.length }),
    };
  };
  const acctFields = {
    health: health.optional(), tier: z.string().optional().describe(`e.g. ${TIERS.join(", ")}`),
    arr: z.number().nonnegative().nullable().optional().describe("Annual recurring revenue (USD)"),
    renewal: z.string().nullable().optional().describe("Renewal date YYYY-MM-DD"), website: z.string().nullable().optional(),
    notes: md.optional().describe("Replaces notes"), append_notes: md.optional(),
    dx_staff_id: z.string().nullable().optional().describe("The customer's DX Staff Tools id (or a Staff Tools URL); null clears"),
  };
  type AF = { health?: Health; tier?: string; arr?: number | null; renewal?: string | null; website?: string | null; notes?: string; append_notes?: string; dx_staff_id?: string | null };
  const staffIdOf = (v: string) => staffIdFromUrl(STAFF_URL(), v) ?? v.trim();
  const applyAcct = (a: Account, f: AF): Account => ({
    ...a,
    ...(f.health && { health: f.health }), ...(f.tier !== undefined && { tier: f.tier || undefined }),
    ...(f.arr !== undefined && { arr: f.arr }), ...(f.renewal !== undefined && { renewal: f.renewal === null ? null : toDate(f.renewal) }),
    ...(f.website !== undefined && { website: f.website || undefined }),
    ...(f.notes !== undefined && { notes: mdToHtml(f.notes) }), ...(f.append_notes && { notes: (f.notes !== undefined ? mdToHtml(f.notes) : a.notes) + mdToHtml(f.append_notes) }),
    ...(f.dx_staff_id !== undefined && { dx: { ...a.dx, staffId: f.dx_staff_id ? staffIdOf(f.dx_staff_id) : undefined } }),
  });
  const setAccount = (s: State, a: Account) => ({ ...s, accounts: s.accounts.map((x) => (x.id === a.id ? a : x)) });

  server.registerTool("list_accounts", {
    title: "List accounts", description: "Customer accounts you own, with health, tier, ARR, renewal and open task counts.",
    inputSchema: {
      health: z.array(health).optional(), renewing_within_days: z.number().int().positive().optional(),
      sort: z.enum(["renewal", "health", "arr", "name"]).optional(),
    }, annotations: RO,
  }, safe(async (f) => {
    const s = await load(), sort = f.sort ?? "renewal";
    return s.accounts
      .filter((a) => (!f.health?.length || f.health.includes(a.health)) &&
        (!f.renewing_within_days || (!!a.renewal && daysUntil(a.renewal) >= 0 && daysUntil(a.renewal) <= f.renewing_within_days)))
      .sort((a, b) => sort === "name" ? a.name.localeCompare(b.name) : sort === "arr" ? (b.arr ?? 0) - (a.arr ?? 0)
        : sort === "health" ? HEALTH[a.health].rank - HEALTH[b.health].rank : (a.renewal || "9").localeCompare(b.renewal || "9"))
      .map((a) => acctOut(s, a));
  }));
  server.registerTool("get_account", {
    title: "Get account", description: "Full account: contacts, Markdown notes, open tasks.", inputSchema: { account: z.string() }, annotations: RO,
  }, safe(async ({ account }) => { const s = await load(); return acctOut(s, findAccount(s, account), true); }));
  server.registerTool("create_account", {
    title: "Create account", description: "Add a customer account.", inputSchema: { name: z.string().min(1), ...acctFields },
  }, safe(async ({ name, ...f }) => {
    let out: Account | undefined;
    const s = await mutate((s) => {
      if (s.accounts.some((a) => eq(a.name, name))) throw new UserError(`Account "${name}" already exists.`);
      out = applyAcct(newAccount(name.trim(), s.accounts.length), f);
      return { ...s, accounts: [...s.accounts, out] };
    });
    return acctOut(s, out!, true);
  }));
  server.registerTool("update_account", {
    title: "Update account", description: "Change account fields (null clears).", inputSchema: { account: z.string(), name: z.string().min(1).optional(), ...acctFields },
  }, safe(async ({ account, name, ...f }) => {
    let id = "";
    const s = await mutate((s) => { const a = findAccount(s, account); id = a.id; return setAccount(s, { ...applyAcct(a, f), ...(name && { name: name.trim() }) }); });
    return acctOut(s, findAccount(s, id), true);
  }));
  server.registerTool("delete_account", {
    title: "Delete account", description: "Delete an account. Linked tasks are kept but unlinked.", inputSchema: { account: z.string() }, annotations: DESTRUCTIVE,
  }, safe(async ({ account }) => { let n = ""; await mutate((s) => { const a = findAccount(s, account); n = a.name; return deleteAccount(s, a.id); }); return `Deleted account ${n}.`; }));
  const contactFields = { name: z.string().optional(), role: z.string().optional(), email: z.string().optional(), phone: z.string().optional() };
  server.registerTool("add_contact", {
    title: "Add contact", description: "Add a contact to an account.", inputSchema: { account: z.string(), ...contactFields, name: z.string().min(1) },
  }, safe(async ({ account, ...c }) => {
    let id = "";
    const s = await mutate((s) => { const a = findAccount(s, account); id = a.id; return setAccount(s, { ...a, contacts: [...a.contacts, { id: uid(), ...c }] }); });
    return findAccount(s, id).contacts;
  }));
  server.registerTool("update_contact", {
    title: "Update contact", description: "Edit a contact (contact = id or name).", inputSchema: { account: z.string(), contact: z.string(), ...contactFields },
  }, safe(async ({ account, contact, ...c }) => {
    let id = "";
    const s = await mutate((s) => {
      const a = findAccount(s, account); id = a.id;
      const k = a.contacts.find((x) => x.id === contact || eq(x.name, contact));
      if (!k) throw new UserError(`No contact "${contact}" on ${a.name}.`);
      return setAccount(s, { ...a, contacts: a.contacts.map((x) => (x.id === k.id ? { ...x, ...Object.fromEntries(Object.entries(c).filter(([, v]) => v !== undefined)) } : x)) });
    });
    return findAccount(s, id).contacts;
  }));
  server.registerTool("remove_contact", {
    title: "Remove contact", description: "Remove a contact from an account.", inputSchema: { account: z.string(), contact: z.string() }, annotations: DESTRUCTIVE,
  }, safe(async ({ account, contact }) => {
    await mutate((s) => { const a = findAccount(s, account); return setAccount(s, { ...a, contacts: a.contacts.filter((x) => x.id !== contact && !eq(x.name, contact)) }); });
    return "Contact removed.";
  }));

  // ---- people ----
  const personFields = {
    role: z.string().nullable().optional(), email: z.string().nullable().optional(), company: z.string().nullable().optional(),
    account: z.string().nullable().optional().describe("Customer account they belong to (name or id); null clears"),
    notes: md.nullable().optional().describe("Replaces the notes"),
    tags: tagsIn.optional().describe("Replace all tags"),
    projects: z.array(z.string()).optional().describe("Replace linked projects (names or ids)"),
    slack: z.array(z.object({ workspace: z.string(), id: z.string() })).optional().describe('Slack identities, e.g. [{ workspace: "dx", id: "U0…" }]'),
    avatar: z.string().url().nullable().optional().describe("Profile photo URL; null clears (initials are shown instead)"),
    reports_to: z.string().nullable().optional().describe("Their manager, for the org chart (person name, id, email or Slack id); null clears"),
  };
  type PF = { role?: string | null; email?: string | null; company?: string | null; account?: string | null; notes?: string | null; tags?: string[]; projects?: string[]; slack?: { workspace: string; id: string }[]; avatar?: string | null; reports_to?: string | null };
  const str = (v: string | null | undefined) => (v === undefined ? undefined : v?.trim() || undefined);
  const personPatch = (s: State, a: PF): Partial<Person> => {
    const p: Partial<Person> = {};
    for (const k of ["role", "email", "company"] as const) if (a[k] !== undefined) p[k] = str(a[k]);
    if (a.notes !== undefined) p.notes = a.notes?.trim() ? mdToHtml(a.notes) : undefined;
    if (a.account !== undefined) p.accountId = a.account === null ? null : findAccount(s, a.account).id;
    if (a.tags) p.tags = editList(undefined, a.tags.map(normTag));
    if (a.projects) p.projects = editList(undefined, a.projects.map((r) => findProject(s, r).id));
    if (a.slack) p.slack = a.slack.length ? a.slack : undefined;
    if (a.avatar !== undefined) p.avatar = a.avatar ?? undefined;
    if (a.reports_to !== undefined) p.managerId = a.reports_to === null ? undefined : findPerson(s, a.reports_to).id;
    return p;
  };
  /** Refuse a manager that would put someone above themselves. */
  const checkManager = (s: State, id: string, p: Partial<Person>) => {
    if (!p.managerId) return;
    const name = (pid: string) => s.people.find((x) => x.id === pid)?.name ?? pid;
    if (p.managerId === id) throw new UserError(`${name(id)} can't report to themselves.`);
    if (createsLoop(s.people, id, p.managerId)) throw new UserError(`${name(p.managerId)} already reports up to ${name(id)}, so ${name(id)} can't report to them.`);
  };
  const setPerson = (s: State, p: Person): State => ({ ...s, people: s.people.map((x) => (x.id === p.id ? p : x)) });

  server.registerTool("list_people", {
    title: "List people",
    description: "People you work with (CRM-lite), with role, tags, linked projects and open task counts. Filter by tag, project, account or text.",
    inputSchema: { tag: z.string().optional(), project: z.string().optional(), account: z.string().optional(), query: z.string().optional().describe("Matches name, role, email, company, notes") },
    annotations: RO,
  }, safe(async (a) => {
    const s = await load();
    const proj = a.project ? findProject(s, a.project).id : null, acct = a.account ? findAccount(s, a.account).id : null, tag = a.tag ? normTag(a.tag) : null;
    const q = a.query?.trim().toLowerCase();
    return s.people
      .filter((p) => (!tag || p.tags?.includes(tag)) && (!proj || p.projects?.includes(proj)) && (!acct || p.accountId === acct))
      .filter((p) => !q || [p.name, p.role, p.email, p.company, p.notes].some((v) => v?.toLowerCase().includes(q)))
      .sort((x, y) => x.name.localeCompare(y.name))
      .map((p) => personOut(s, p));
  }));
  server.registerTool("get_person", {
    title: "Get person", description: "A person's full details: notes and linked tasks. person = id, name, email or Slack id.", inputSchema: { person: z.string() }, annotations: RO,
  }, safe(async ({ person }) => { const s = await load(); return personOut(s, findPerson(s, person), true); }));
  server.registerTool("create_person", {
    title: "Create person",
    description: "Add a person. If one with the same Slack id or email already exists, it is updated instead (safe for repeated imports).",
    inputSchema: { name: z.string().min(1), ...personFields },
  }, safe(async ({ name, ...a }) => {
    let id = "";
    const s = await mutate((s) => {
      const existing = s.people.find((x) => (a.slack ?? []).some((k) => x.slack?.some((y) => y.workspace === k.workspace && y.id === k.id)) || (!!a.email && !!x.email && eq(x.email, a.email)));
      const p = personPatch(s, a);
      if (existing) {
        id = existing.id;
        checkManager(s, id, p);
        const slack = [...(existing.slack ?? []), ...(p.slack ?? []).filter((k) => !existing.slack?.some((y) => y.workspace === k.workspace && y.id === k.id))];
        return setPerson(s, { ...existing, ...p, name: name.trim(), tags: editList(existing.tags, undefined, p.tags), projects: editList(existing.projects, undefined, p.projects), slack: slack.length ? slack : undefined });
      }
      if (s.people.some((x) => eq(x.name, name))) throw new UserError(`"${name}" already exists. Use update_person, or give a different email / Slack id.`);
      return { ...s, people: [...s.people, { id: (id = uid()), name: name.trim(), created: Date.now(), ...p }] };
    });
    return personOut(s, findPerson(s, id), true);
  }));
  server.registerTool("update_person", {
    title: "Update person",
    description: "Edit a person. Tags and projects can be replaced (tags/projects) or adjusted (add_/remove_). append_notes adds to the notes.",
    inputSchema: {
      person: z.string(), name: z.string().min(1).optional(), ...personFields, append_notes: md.optional(),
      add_tags: tagsIn.optional(), remove_tags: tagsIn.optional(),
      add_projects: z.array(z.string()).optional(), remove_projects: z.array(z.string()).optional(),
      add_tasks: z.array(z.string()).optional().describe("Task ids to link this person to"), remove_tasks: z.array(z.string()).optional(),
    },
  }, safe(async ({ person, name, append_notes, add_tags, remove_tags, add_projects, remove_projects, add_tasks, remove_tasks, ...a }) => {
    let id = "";
    const s = await mutate((s) => {
      const cur = findPerson(s, person); id = cur.id;
      const p = personPatch(s, a);
      checkManager(s, cur.id, p);
      if (name) p.name = name.trim();
      if (append_notes) p.notes = (p.notes ?? cur.notes ?? "") + mdToHtml(append_notes);
      if (add_tags || remove_tags) p.tags = editList(p.tags ?? cur.tags, undefined, add_tags?.map(normTag), remove_tags?.map(normTag));
      if (add_projects || remove_projects) {
        p.projects = editList(p.projects ?? cur.projects, undefined, add_projects?.map((r) => findProject(s, r).id), remove_projects?.map((r) => findProject(s, r).id));
      }
      let next = setPerson(s, { ...cur, ...p });
      for (const tid of add_tasks ?? []) { const t = findTask(next, tid); next = patchTask(next, t.id, { people: editList(t.people, undefined, [cur.id]) }); }
      for (const tid of remove_tasks ?? []) { const t = findTask(next, tid); next = patchTask(next, t.id, { people: editList(t.people, undefined, undefined, [cur.id]) }); }
      return next;
    });
    return personOut(s, findPerson(s, id), true);
  }));
  server.registerTool("delete_person", {
    title: "Delete person", description: "Delete a person. They're removed from any tasks, and their direct reports move up to their manager.", inputSchema: { person: z.string() }, annotations: DESTRUCTIVE,
  }, safe(async ({ person }) => { let n = ""; await mutate((s) => { const p = findPerson(s, person); n = p.name; return deletePerson(s, p.id); }); return `Deleted ${n}.`; }));
  server.registerTool("get_org_chart", {
    title: "Get org chart",
    description: "Who's who at a customer: the people at an account (or a company with no account, e.g. your own) as a reporting tree, " +
      "plus the people not placed in it yet. Without org, lists every org with its head count. Set managers with update_person reports_to.",
    inputSchema: { org: z.string().optional().describe("Account name or id, or company name") },
    annotations: RO,
  }, safe(async ({ org }) => {
    const s = await load();
    if (!org) return orgs(s).map((o) => ({ org: o.name, ...(o.account ? { account: o.account.name } : { company: true }), people: o.people.length, reporting_lines: o.people.filter((p) => o.people.some((x) => x.id === p.managerId)).length }));
    const o = findOrg(s, org);
    if (!o) throw new UserError(`No account or company "${org}". Orgs: ${orgs(s).map((x) => x.name).join(", ") || "(none)"}`);
    const { roots, loose } = orgTree(o.people);
    const who = (p: Person) => ({ name: p.name, ...(p.role && { role: p.role }), ...(p.email && { email: p.email }) });
    const node = (n: OrgNode): unknown => ({ ...who(n.p), ...(n.p.managerId && !o.people.some((x) => x.id === n.p.managerId) && { reports_to: s.people.find((x) => x.id === n.p.managerId)?.name }), ...(n.reports.length && { reports: n.reports.map(node) }) });
    return { org: o.name, ...(o.account && { account: o.account.name, health: o.account.health }), people: o.people.length, chart: roots.map(node), not_placed: loose.map(who) };
  }));

  // ---- rules ----
  const findRule = (s: State, ref: string): Rule => {
    const r = findRuleRef(s, ref);
    if (!r) throw new UserError(`No rule "${ref}". Use list_rules.`);
    return r;
  };
  const ruleOut = (s: State, r: Rule) => {
    const st = ruleStatus(s, r), d = describeRule(s, r);
    return {
      ref: ruleRef(r), id: r.id, title: r.title, status: r.status, when: d.when, then: d.then, until: d.until, ...(r.note && { note: r.note }),
      applied_to: r.hits ?? 0, pending_subtasks: st.pending.map((t) => summary(s, t)), upcoming: st.upcoming.slice(0, 10).map((t) => ({ ref: taskRef(t), title: t.title, due: t.due })),
      ...(r.checkInId && { check_in_task: taskRef(s.tasks.find((t) => t.id === r.checkInId) ?? {}) || r.checkInId }),
    };
  };
  const ruleFields = {
    title: z.string().min(1).optional(), note: z.string().optional(),
    kind: z.enum(["meeting", "todo", "any"]).optional().describe("What it applies to. Default meeting"),
    roles: z.array(z.string()).optional().describe(`Match when an attendee / linked person's role contains one of these. "csm_ae" expands to ${CSM_AE_ROLES.join(", ")}`),
    with_people: peopleIn.optional().describe("Match when one of these people is on the call / linked"),
    tags: tagsIn.optional().describe("Match tasks with one of these tags"),
    title_contains: z.string().optional(), account: z.string().nullable().optional(),
    invite: z.string().nullable().optional().describe("Person to invite: adds an \"Invite <name> to this call\" subtask unless they're already on it, and links them"),
    add_subtasks: z.array(z.string()).optional().describe("Subtask titles to add to each matching task"),
    link_people: peopleIn.optional(), add_tags: tagsIn.optional(),
    until_date: z.string().nullable().optional(), until_count: z.number().int().min(1).nullable().optional().describe("Stop after this many tasks"),
  };
  type RuleArgs = { [K in keyof typeof ruleFields]?: z.infer<(typeof ruleFields)[K]> };
  const ruleFrom = (s: State, a: RuleArgs, cur?: Rule): Omit<Rule, "id" | "created" | "status"> => {
    const roles = a.roles?.flatMap((x) => (/^csm[_ /-]?ae$/i.test(x.trim()) ? CSM_AE_ROLES : [x.trim()])).filter(Boolean);
    const w = cur?.when ?? { kind: "meeting" as const }, t = cur?.then ?? {};
    const until = { ...cur?.until, ...(a.until_date !== undefined && { date: a.until_date ? toDate(a.until_date) : undefined }), ...(a.until_count !== undefined && { count: a.until_count ?? undefined }) };
    return {
      title: a.title?.trim() || cur?.title || "Untitled rule", ...((a.note ?? cur?.note) && { note: a.note ?? cur?.note }), num: cur?.num,
      when: {
        kind: a.kind ?? w.kind,
        ...((roles ?? w.roles)?.length && { roles: roles ?? w.roles }),
        ...((a.with_people ? personIds(s, a.with_people) : w.people)?.length && { people: a.with_people ? personIds(s, a.with_people) : w.people }),
        ...((a.tags?.map(normTag) ?? w.tags)?.length && { tags: a.tags?.map(normTag) ?? w.tags }),
        ...((a.title_contains ?? w.title) && { title: a.title_contains ?? w.title }),
        ...((a.account === undefined ? w.accountId : a.account && findAccount(s, a.account).id) && { accountId: a.account === undefined ? w.accountId : findAccount(s, a.account!).id }),
      },
      then: {
        ...((a.invite === undefined ? t.invite : a.invite && findPerson(s, a.invite).id) && { invite: a.invite === undefined ? t.invite : findPerson(s, a.invite!).id }),
        ...((a.add_subtasks ?? t.subtasks)?.length && { subtasks: a.add_subtasks ?? t.subtasks }),
        ...((a.link_people ? personIds(s, a.link_people) : t.people)?.length && { people: a.link_people ? personIds(s, a.link_people) : t.people }),
        ...((a.add_tags?.map(normTag) ?? t.tags)?.length && { tags: a.add_tags?.map(normTag) ?? t.tags }),
      },
      ...((until.date || until.count) && { until: { ...(until.date && { date: until.date }), ...(until.count && { count: until.count }) } }),
    };
  };
  server.registerTool("list_rules", {
    title: "List rules", description: "Standing rules (R-1, R-2…): what each matches, what it does, what it has applied to, pending subtasks.",
    inputSchema: { include_retired: z.boolean().optional() }, annotations: RO,
  }, safe(async ({ include_retired }) => {
    const s = await load();
    return (s.rules ?? []).filter((r) => include_retired || r.status !== "retired").map((r) => ruleOut(s, r));
  }));
  server.registerTool("create_rule", {
    title: "Create rule",
    description: "Create a standing rule. It applies right away to matching open tasks due today or later, and to new ones as they appear (e.g. meetings from the calendar sync).",
    inputSchema: { ...ruleFields, title: z.string().min(1), check_in: z.string().optional().describe("Also create a weekly to-do with this title asking whether the rule is still needed") },
  }, safe(async (a) => {
    const out: { id?: string } = {};
    const s = await mutate((s) => addRule(s, ruleFrom(s, a), a.check_in, out));
    return ruleOut(s, findRule(s, out.id!));
  }));
  server.registerTool("update_rule", {
    title: "Update rule",
    description: "Change a rule, pause/resume it, or mark it cleared (status retired: it stops applying and its check-in task is removed). Lists replace. Changes apply to tasks it hasn't applied to yet.",
    inputSchema: { rule: z.string().describe("R-ref, id or title"), status: z.enum(["active", "paused", "retired"]).optional(), ...ruleFields },
  }, safe(async ({ rule, status, ...a }) => {
    let id = "";
    const s = await mutate((s) => {
      const r = findRule(s, rule); id = r.id;
      const next = patchRule(s, r.id, { ...ruleFrom(s, a, r), until: ruleFrom(s, a, r).until });
      if (status === "retired") return retireRule(next, r.id);
      return status ? patchRule(next, r.id, { status }) : next;
    });
    return ruleOut(s, findRule(s, id));
  }));
  server.registerTool("delete_rule", {
    title: "Delete rule", description: "Delete a rule. Tasks keep what it added. Prefer update_rule status:retired to keep its history.",
    inputSchema: { rule: z.string() }, annotations: DESTRUCTIVE,
  }, safe(async ({ rule }) => { await mutate((s) => deleteRule(s, findRule(s, rule).id)); return "Rule deleted."; }));

  // ---- tickets ----
  const source = z.enum(["ce-request", "jira", "other"]);
  const ticketFields = {
    title: z.string().min(1).optional(), url: z.string().optional(), status: z.enum(["open", "closed"]).optional(), source: source.optional(),
    account: z.string().nullable().optional().describe("Link to an account (name or id); null unlinks"),
    requester: z.string().optional(), owner: z.string().optional().describe("AE/CSM or assignee"), products: z.array(z.string()).optional(),
    request_type: z.string().optional(), stage: z.string().optional(), opened_on: z.string().optional().describe("YYYY-MM-DD"),
    summary: md.optional().describe("The ask"), context: md.optional().describe("Added context, latest updates"), notes: md.optional().describe("Your own notes"),
  };
  type TF = { [K in keyof typeof ticketFields]?: z.infer<(typeof ticketFields)[K]> };
  const ticketPatch = (s: State, a: TF): Partial<Ticket> => {
    const p: Partial<Ticket> = {};
    if (a.title !== undefined) p.title = a.title.trim();
    if (a.url !== undefined) p.url = a.url.trim() || undefined;
    if (a.status !== undefined) { p.status = a.status; p.closedAt = a.status === "closed" ? Date.now() : undefined; }
    if (a.source !== undefined) p.source = a.source as TicketSource;
    if (a.account !== undefined) p.accountId = a.account === null ? null : findAccount(s, a.account).id;
    for (const k of ["requester", "owner", "summary", "context", "notes", "stage"] as const) if (a[k] !== undefined) p[k] = a[k]!.trim() || undefined;
    if (a.request_type !== undefined) p.requestType = a.request_type.trim() || undefined;
    if (a.products !== undefined) p.products = a.products.length ? a.products : undefined;
    if (a.opened_on !== undefined) p.openedOn = a.opened_on ? toDate(a.opened_on) : null;
    return p;
  };

  server.registerTool("list_tickets", {
    title: "List tickets",
    description: "Tickets stored in the app: every CE request in the org from #customerengineering (synced daily), plus Jira issues etc. you added. " +
      "view: open (default, all open org tickets), mine (open tickets claimed by you), unassigned, waiting, closed, all. Filter and sort like the Tickets page.",
    inputSchema: {
      view: z.enum(["open", "mine", "unassigned", "waiting", "closed", "all"]).optional(),
      status: z.enum(["open", "closed", "all"]).optional().describe("Deprecated: use view"), source: source.optional(),
      account: z.string().optional().describe("Account name as on the ticket, or an account id"), search: z.string().optional().describe("Matches title, summary, context, notes, people, products"),
      segment: z.string().optional().describe("Pre-Sales or Post-Sales"), product: z.string().optional(), tier: z.string().optional().describe('e.g. "Tier 1"'),
      request_type: z.string().optional(), assignee: z.string().optional().describe("CE emoji name, e.g. claire-rogers"),
      sort: z.enum(["newest", "oldest", "activity", "account", "tier"]).optional(), limit: z.number().int().min(1).max(200).optional().describe("Default 50"),
    },
    annotations: RO,
  }, safe(async (a) => {
    const s = await load();
    const acct = a.account ? s.accounts.find((x) => x.id === a.account || eq(x.name, a.account!)) : undefined;
    const tab = a.view ?? (a.status === "closed" ? "closed" : a.status === "all" ? "all" : "open");
    const list = filterTickets(s, { tab, q: a.search, segment: a.segment, product: a.product, tier: a.tier, type: a.request_type, assignee: a.assignee, sort: a.sort })
      .filter((t) => !a.source || t.source === a.source)
      .filter((t) => !a.account || (acct ? t.accountId === acct.id || eq(accountOf(s, t), acct.name) : eq(accountOf(s, t), a.account)));
    return {
      total: list.length,
      tickets: list.slice(0, a.limit ?? 50).map((t) => ({ ...ticketOut(s, t), tasks: s.tasks.filter((x) => x.tickets?.includes(t.id)).map((x) => ({ id: x.id, title: x.title, completed: x.done })) })),
    };
  }));
  server.registerTool("get_ticket", {
    title: "Get ticket", description: "Everything stored for a ticket: summary, context, your notes, linked tasks. Reference by id, key, URL or title.",
    inputSchema: { ticket: z.string() }, annotations: RO,
  }, safe(async ({ ticket }) => { const s = await load(); return ticketOut(s, findTicket(s, ticket), true); }));
  server.registerTool("create_ticket", {
    title: "Create ticket",
    description: "Store a ticket's details (e.g. a Jira issue or a Slack request) and optionally attach it to a task. The key de-duplicates: an existing ticket with the same key or URL is updated instead.",
    inputSchema: { ...ticketFields, title: z.string().min(1), key: z.string().optional().describe("External id like SUP-123; defaults to the URL"), task_id: z.string().optional().describe("Attach to this task") },
  }, safe(async (a) => {
    let id = "";
    const s = await mutate((s) => {
      const key = a.key?.trim() || (a.url ? ticketKey(a.url) : "") || uid();
      const existing = s.tickets.find((t) => t.key === key);
      const now = Date.now(), p = ticketPatch(s, a);
      let next: State;
      if (existing) { id = existing.id; next = { ...s, tickets: s.tickets.map((t) => (t.id === id ? { ...t, ...p, updated: now } : t)) }; }
      else {
        const t: Ticket = { id: (id = uid()), key, source: "other", status: "open", created: now, updated: now, ...p, title: a.title.trim() };
        next = { ...s, tickets: [...s.tickets, t] };
      }
      if (a.task_id) next = linkTicket(next, findTask(s, a.task_id).id, id);
      return next;
    });
    return ticketOut(s, findTicket(s, id), true);
  }));
  server.registerTool("update_ticket", {
    title: "Update ticket", description: "Change a ticket's stored details. Text fields replace; pass an empty string to clear.",
    inputSchema: { ticket: z.string().describe("Id, key, URL or title"), ...ticketFields, append_context: md.optional().describe("Appended to context"), append_notes: md.optional().describe("Appended to notes") },
  }, safe(async (a) => {
    let id = "";
    const s = await mutate((s) => {
      const t = findTicket(s, a.ticket); id = t.id;
      const p = ticketPatch(s, a);
      const add = (cur: string | undefined, x?: string) => (x?.trim() ? [cur, x.trim()].filter(Boolean).join("\n\n") : cur);
      if (a.append_context) p.context = add(p.context ?? t.context, a.append_context);
      if (a.append_notes) p.notes = add(p.notes ?? t.notes, a.append_notes);
      return { ...s, tickets: s.tickets.map((x) => (x.id === id ? { ...x, ...p, updated: Date.now() } : x)) };
    });
    return ticketOut(s, findTicket(s, id), true);
  }));
  server.registerTool("delete_ticket", {
    title: "Delete ticket", description: "Delete a stored ticket and unlink it from its tasks (the tasks stay).",
    inputSchema: { ticket: z.string() }, annotations: DESTRUCTIVE,
  }, safe(async ({ ticket }) => { await mutate((s) => deleteTicket(s, findTicket(s, ticket).id)); return "Ticket deleted."; }));
  server.registerTool("attach_ticket", {
    title: "Attach / detach ticket", description: "Link a stored ticket to a task (or unlink it with detach:true).",
    inputSchema: { task_id: z.string(), ticket: z.string().describe("Id, key, URL or title"), detach: z.boolean().optional() },
  }, safe(async ({ task_id, ticket, detach }) => {
    const s = await mutate((s) => linkTicket(s, findTask(s, task_id).id, findTicket(s, ticket).id, !detach));
    return detail(s, findTask(s, task_id)).tickets;
  }));
  server.registerTool("ce_import_status", {
    title: "CE ticket sync status", description: "Settings, progress and last result of the CE ticket sync (#customerengineering + #ce-postsales-recap).", annotations: RO,
  }, safe(async () => importStatus()));
  server.registerTool("import_ce_tickets", {
    title: "Sync CE tickets now",
    description: "Run the CE ticket sync now: Claude Sonnet reads every CE's open list in #ce-postsales-recap and the new request cards in #customerengineering, " +
      "stores every org ticket (status from reactions: unassigned, assigned, waiting, done), makes a task for each of your open tickets, and closes finished ones. " +
      "A few minutes on the first run (it reads a week of the hub), about a minute after that.",
  }, safe(async () => runImport()));

  // ---- daily sync (06:00: /daily-sync = /slack-sync then /google-sync) ----
  server.registerTool("daily_sync_status", {
    title: "Daily sync status", description: "Schedule and last result of the 06:00 daily sync, which runs /slack-sync (CE requests and their people) and then /google-sync (meetings).", annotations: RO,
  }, safe(async () => dailyStatus()));

  // ---- Gmail → ghost tasks ----
  server.registerTool("gmail_sync_status", {
    title: "Gmail sync status", description: "Settings, search window and last result of the Gmail ghost-task sync, plus how many ghost tasks are pending.", annotations: RO,
  }, safe(async () => gmailStatus()));
  server.registerTool("sync_gmail", {
    title: "Read new email into ghost tasks",
    description: "Read new inbox email (read-only) and propose a ghost task for each thread that needs the user to act. Ghost tasks wait for the user to accept or decline them; nothing becomes a real task here. With dry_run, returns what would be proposed without saving. Takes a minute or two.",
    inputSchema: { dry_run: z.boolean().optional() },
  }, safe(async ({ dry_run }) => runGmail({ dryRun: !!dry_run })));
  // ---- Confluence notes ----
  server.registerTool("notes_sync_status", {
    title: "Notes sync status", description: "Settings and last result of the Confluence notes sync, what's waiting in the notes inbox (folder, Loom, Slack), how many notes are mirrored, and how many ghost tasks from notes are pending.", annotations: RO,
  }, safe(async () => notesStatus()));
  server.registerTool("sync_notes", {
    title: "Sync Confluence notes",
    description: "Sync the user's notes: file new Loom meeting recordings and files in the notes inbox folder into their Confluence notes space, mirror new and changed pages as notes linked to accounts, people and meeting tasks, and propose a ghost task for each open action item the user owns and each customer meeting with no notes. Ghost tasks wait for the user to accept or decline them. With dry_run, skips filing and returns what the mirror would change without saving. Takes a minute or two.",
    inputSchema: { dry_run: z.boolean().optional() },
  }, safe(async ({ dry_run }) => runNotes({ dryRun: !!dry_run })));
  server.registerTool("list_notes", {
    title: "List notes",
    description: "Notes mirrored from Confluence, newest first: title, kind (meeting/account/person/daily), link, date, summary, and linked account, people and meeting task. Filter by kind, account, person or task. Open the url (getConfluenceContent) for the full page.",
    inputSchema: {
      kind: z.enum(["meeting", "account", "person", "daily"]).optional(), account: z.string().optional(), person: z.string().optional(),
      task: z.string().optional().describe("Task id or ref (T-42): its meeting notes"), limit: z.number().int().min(1).max(200).optional(),
    }, annotations: RO,
  }, safe(async ({ kind, account, person, task, limit }) => {
    const s = await load();
    const a = account ? findAccount(s, account) : undefined, p = person ? findPerson(s, person) : undefined, t = task ? findTask(s, task) : undefined;
    return (s.notes ?? [])
      .filter((n) => (!kind || n.kind === kind) && (!a || n.accountId === a.id) && (!p || n.people?.includes(p.id)) && (!t || n.taskId === t.id))
      .sort((x, y) => (y.date ?? y.updated ?? "").localeCompare(x.date ?? x.updated ?? ""))
      .slice(0, limit ?? 50).map((n) => noteOut(s, n));
  }));

  server.registerTool("list_suggestions", {
    title: "List ghost tasks", description: "Ghost tasks proposed from email and from action items in Confluence notes. Default: pending ones, newest first.", annotations: RO,
    inputSchema: { status: z.enum(["pending", "accepted", "declined", "all"]).optional() },
  }, safe(async ({ status }) => {
    const s = await load();
    return (s.suggestions ?? []).filter((g) => (status ?? "pending") === "all" || g.status === (status ?? "pending"))
      .sort((a, b) => b.created - a.created).map((g) => suggOut(s, g));
  }));
  server.registerTool("accept_suggestion", {
    title: "Accept ghost task",
    description: "Turn a pending ghost task into a real task, optionally changing its title, due date, priority, effort or project. Only when the user asks.",
    inputSchema: {
      id: z.string(), title: z.string().optional(), due: due.optional(), priority: pri.optional(), effort: effort.optional(), project: z.string().optional(),
      make_room: z.boolean().optional().describe("If its day would go over capacity, also apply the make-room plan (list_suggestions `if_accepted`): move lower-priority to-dos to days with room, or schedule it on the nearest day with room. The app's Accept has this as a checkbox."),
    },
  }, safe(async ({ id, title, due: d, priority, effort: e, project, make_room }) => {
    const out: { taskId?: string } = {};
    let plan: RoomPlan | undefined;
    const s = await mutate((s) => {
      const g = s.suggestions?.find((x) => x.id === id);
      if (!g) throw new UserError(`No ghost task "${id}". Use list_suggestions.`);
      if (g.status !== "pending") throw new UserError(`That ghost task was already ${g.status}.`);
      const edits = {
        ...(title && { title }), ...(d && { due: parse(d).due ?? (/^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null) }),
        ...(priority && { pri: priority }), ...(e && { loe: toEffort(e) }), ...(project && { projId: findProject(s, project).id }),
      };
      plan = make_room ? ghostPlan(s, g, edits.due !== undefined ? edits.due : g.due, edits.loe ?? g.loe, edits.pri ?? g.pri) : undefined;
      const moves = plan?.kind === "make-room" ? plan.moves.map((m) => ({ id: m.task.id, due: m.to })) : [];
      return acceptSuggestion(s, id, { ...edits, ...(plan?.kind === "move-it" && { due: plan.to }) }, out, moves);
    });
    const t = findTask(s, out.taskId!);
    return { ...summary(s, t), ...(plan && plan.kind !== "fits" && { made_room: planOut(plan) }), ...dayCapacity(s, t) };
  }));
  server.registerTool("decline_suggestion", {
    title: "Decline ghost task", description: "Decline a pending ghost task. It's remembered, so the same email thread isn't proposed again. Only when the user asks.",
    inputSchema: { id: z.string() },
  }, safe(async ({ id }) => {
    await mutate((s) => {
      const g = s.suggestions?.find((x) => x.id === id);
      if (!g) throw new UserError(`No ghost task "${id}". Use list_suggestions.`);
      if (g.status !== "pending") throw new UserError(`That ghost task was already ${g.status}.`);
      return declineSuggestion(s, id);
    });
    return "Declined.";
  }));

  // ---- Google Calendar ----
  server.registerTool("google_sync_status", {
    title: "Google Calendar sync status", description: "Settings and last result of the Google Calendar meeting sync.", annotations: RO,
  }, safe(async () => syncStatus()));
  server.registerTool("sync_google_calendar", {
    title: "Sync Google Calendar now",
    description: "Run the Google Calendar meeting sync now. Google Calendar is the source of truth: creates a task for each meeting from today through the sync window, rewrites tasks whose meeting changed, and deletes tasks whose meeting was deleted, cancelled or declined. Meetings before today are left alone. With dry_run, reports what would change without writing. Takes up to a minute.",
    inputSchema: { dry_run: z.boolean().optional().describe("Report the changes without applying them") },
  }, safe(async ({ dry_run }) => runSync({ dryRun: !!dry_run })));

  // ---- slack ----
  server.registerTool("slack_status", {
    title: "Slack status", description: "Which Slack features are configured (daily digest webhook, Save-as-task app) and when the last digest went out.", annotations: RO,
  }, safe(async () => slackStatus()));
  server.registerTool("preview_slack_digest", {
    title: "Preview Slack digest", description: "The daily digest message (Slack Block Kit JSON) without sending it.", annotations: RO,
  }, safe(async () => { const s = await load(); return digestMessage(s, await digestSignals(s)); }));
  server.registerTool("send_slack_digest", {
    title: "Send Slack digest", description: "Post today's digest (overdue, due today, renewals) to the configured Slack webhook now.",
  }, safe(async () => sendDigest()));

  // ---- DX (read-only aggregates; tokens are connected in the app UI only, never through MCP) ----
  server.registerTool("dx_status", {
    title: "DX status",
    description: "Which accounts are linked to DX: Staff Tools link, verified DX account, last refresh, signals and suggested health. Also whether the DX CLI is installed.",
    annotations: RO,
  }, safe(async () => {
    const [s, st] = await Promise.all([load(), dxStatus()]);
    return {
      cli: st.cli, keychain: st.keychain, cache_hours: st.cacheHours,
      accounts: s.accounts.filter((a) => a.dx).map((a) => {
        const x = st.accounts[a.id];
        return {
          account: a.name, staff_url: x?.staffUrl ?? null, connected: isConnected(a) && !!x?.token,
          verified_dx_account: a.dx?.accountId ? `${a.dx.accountName} (${a.dx.accountId})` : null,
          last_refreshed: x?.summary ? new Date(x.summary.at).toISOString() : null, error: x?.error ?? null,
          signals: x?.signals.map((g) => g.text) ?? [], suggested_health: x?.hint ?? null,
        };
      }),
    };
  }));
  server.registerTool("dx_account_summary", {
    title: "DX account summary",
    description: "DX snapshot aggregates for one connected account: verified DX account, latest/open snapshot and participation, DXI, driver scores with change vs previous snapshot, scorecard counts, signals and a suggested health (a suggestion only). Never includes survey comments. Served from cache unless refresh is true.",
    inputSchema: { account: z.string(), refresh: z.boolean().optional().describe("Fetch fresh data from DX now (slower)") }, annotations: RO,
  }, safe(async ({ account, refresh }) => {
    const a = findAccount(await load(), account);
    if (!isConnected(a)) throw new UserError(`${a.name} isn't connected to DX. Connect a token from the account page in the app.`);
    const sum = await summaryFor(a.id, !!refresh);
    const signals = dxSignals(sum, dxThresholds());
    const part = (x: typeof sum.latest) => (x?.total ? Math.round(((x.completed ?? 0) / x.total) * 100) : null);
    return {
      verified_dx_account: `${sum.account.name} (${sum.account.id})`, as_of: new Date(sum.at).toISOString(), staff_url: staffLink(STAFF_URL(), a),
      open_snapshot: sum.current && !sum.current.completedAt ? { id: sum.current.id, scheduled_for: sum.current.scheduledFor, participation_pct: part(sum.current) } : null,
      latest_snapshot: sum.latest && { id: sum.latest.id, completed_at: sum.latest.completedAt, participation_pct: part(sum.latest) },
      dxi: sum.dxi, drivers: sum.drivers.map((d) => ({ name: d.name, score: d.score, vs_prev: d.vsPrev, vs_p50: d.vsP50 })),
      scorecards: sum.scorecards, signals: signals.map((g) => `${g.tone === "bad" ? "⚠️ " : ""}${g.text}`),
      suggested_health: healthHint(signals, a.health), current_health: a.health, ...(sum.errors.length && { partial_errors: sum.errors }),
    };
  }));

  server.registerTool("export_data", {
    title: "Export all data", description: "The complete raw data file (same as the app's Export button).", annotations: RO,
  }, safe(async () => load()));

  return server;
}
