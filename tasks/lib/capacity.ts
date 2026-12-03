// Capacity planning (pure; client and server): how much of each day is booked by meetings and by sized to-dos.
//
// Sizes are `task.loe` (LOE in lib/model.ts), each budgeted at the top of its range; XS counts as 0.
// - Subtasks roll up: a task with sized subtasks is planned as their sum, and its size is the smallest one that holds it
//   (withRollup keeps task.loe in step). Each subtask counts on its own day, or its parent's when undated. A task's own size
//   only counts when none of its subtasks are sized. Over 8 hours rolls up to an Epic that's too big: split it.
// - Open to-dos due before today are carried into today ("overdue"). Today also counts what was completed today.
// - Meetings count their calendar time (overlaps merged). Recurring to-dos also count on their upcoming repeat dates.
// - An Epic with fewer than two subtasks still needs breaking down (at least two XL, ideally L and M).
// - roomPlan: when adding work to a day would put it over, which lower-priority to-dos to move (and where), or a day with room.
import { DAY_HOURS, LOE, addDays, occurrences, toLoe, ymd, type Loe, type State, type Task } from "./model";

export type DayLoad = {
  date: string;
  capacity: number; // minutes of work in the day (prefs.dayHours)
  meetings: number; // minutes of meetings that day
  todo: number; // open to-dos planned for that day
  overdue: number; // today only: open to-dos from earlier days, carried into today
  done: number; // today only: to-dos completed today
  booked: number; free: number; over: number; // booked = meetings + todo + overdue + done
  sized: number; // open to-dos (leaves) with a size, XS included
  unsized: Task[]; // open to-dos (leaves) with no size yet
  epics: Task[]; // open Epics that still need breaking down
};

export const dayHours = (s: Pick<State, "prefs">) => {
  const h = s.prefs?.dayHours;
  return typeof h === "number" && h > 0 && h <= 24 ? h : DAY_HOURS;
};
export const capacityOf = (s: Pick<State, "prefs">) => Math.round(dayHours(s) * 60);

/** "45m", "2h", "2h 30m". */
export function fmtMin(m: number) {
  const n = Math.max(0, Math.round(m));
  if (n < 60) return `${n}m`;
  return n % 60 ? `${Math.floor(n / 60)}h ${n % 60}m` : `${n / 60}h`;
}

const planOf = (t: Task) => (t.loe && LOE[t.loe] ? LOE[t.loe].plan : 0);

/** Index of a task list: children by parent, tasks by id. Build once per render / call. */
export type Index = { kids: Map<string, Task[]>; byId: Map<string, Task> };
export function indexTasks(tasks: Task[]): Index {
  const kids = new Map<string, Task[]>(), byId = new Map<string, Task>();
  for (const t of tasks) {
    byId.set(t.id, t);
    if (t.parentId) { const k = kids.get(t.parentId); if (k) k.push(t); else kids.set(t.parentId, [t]); }
  }
  return { kids, byId };
}

/** A task or any of its subtasks (at any depth) has a size. */
function sizedTree(t: Task, ix: Index, depth = 0): boolean {
  return !!t.loe || (depth < 20 && (ix.kids.get(t.id) ?? []).some((k) => sizedTree(k, ix, depth + 1)));
}
/** Its size comes from its subtasks: it's a to-do with at least one sized subtask (done ones included). Meetings never roll up. */
export const rollsUp = (t: Task, ix: Index) => !t.meeting && (ix.kids.get(t.id) ?? []).some((k) => sizedTree(k, ix));
/** The whole task's estimate in minutes: what its subtasks add up to when they're sized, else its own size. */
export function estimate(t: Task, ix: Index, seen = new Set<string>()): number {
  if (seen.has(t.id)) return 0;
  seen.add(t.id);
  if (!rollsUp(t, ix)) return planOf(t);
  return (ix.kids.get(t.id) ?? []).reduce((n, k) => n + estimate(k, ix, seen), 0);
}
/** Minutes counted on the task's own day: its size, unless its subtasks carry it (they count on their own). */
export const ownMinutes = (t: Task, ix: Index): number => (t.meeting || rollsUp(t, ix) ? 0 : planOf(t));
/** The size a rolled-up task should have: the smallest that holds its subtasks (XS when they're all trivial). */
export function rolledLoe(t: Task, ix: Index): Loe | null {
  if (!rollsUp(t, ix)) return null;
  const m = estimate(t, ix);
  return m <= 0 ? "xs" : toLoe(`${m}m`);
}
/**
 * Keep every rolled-up task's size in step with its subtasks (run on every save, like withDue). Returns `s` itself when
 * nothing changes. Deepest tasks are rolled first, so a sub-subtask's change reaches the top in one pass.
 */
export function withRollup(s: State): State {
  const ix = indexTasks(s.tasks);
  const next = new Map<string, Loe>();
  for (const t of s.tasks) {
    const l = rolledLoe(t, ix);
    if (l && l !== t.loe) next.set(t.id, l);
  }
  return next.size ? { ...s, tasks: s.tasks.map((t) => (next.has(t.id) ? { ...t, loe: next.get(t.id) } : t)) } : s;
}
/** Open minutes left in a task: its own share plus its open subtasks'. */
export function remaining(t: Task, ix: Index, seen = new Set<string>()): number {
  if (t.done || seen.has(t.id)) return 0;
  seen.add(t.id);
  return ownMinutes(t, ix) + (ix.kids.get(t.id) ?? []).reduce((n, k) => n + remaining(k, ix, seen), 0);
}
/** Open minutes left across a set of tasks; a subtask listed alongside its parent counts once. */
export function remainingOf(ts: Task[], ix: Index): number {
  const seen = new Set<string>();
  return ts.reduce((n, t) => n + remaining(t, ix, seen), 0);
}

/** An Epic that isn't broken down yet: it needs at least two subtasks (each XL or smaller). */
export const needsBreakdown = (t: Task, ix: Index) => !t.done && !t.meeting && t.loe === "epic" && (ix.kids.get(t.id)?.length ?? 0) < 2;
/** An open to-do with no open subtasks: where effort actually gets spent. */
const isLeaf = (t: Task, ix: Index) => !(ix.kids.get(t.id) ?? []).some((k) => !k.done);

/** The day a to-do's effort lands on: its due date, else its parent's (subtasks ride on their parent). */
export function planDate(t: Task, ix: Index): string | null {
  for (let x: Task | undefined = t, i = 0; x && i < 20; x = x.parentId ? ix.byId.get(x.parentId) : undefined, i++) if (x.due) return x.due;
  return null;
}

/** Calendar minutes of a meeting (null for all-day or broken times). */
export function meetingSpan(t: Task): [number, number] | null {
  const m = t.meeting;
  if (!m || !m.start?.includes("T") || !m.end?.includes("T")) return null;
  const a = Date.parse(m.start), b = Date.parse(m.end);
  return Number.isFinite(a) && Number.isFinite(b) && b > a && b - a <= 12 * 3600e3 ? [a, b] : null;
}
function mergedMinutes(spans: [number, number][]) {
  let total = 0, end = -Infinity;
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    if (b <= end) continue;
    total += b - Math.max(a, end);
    end = b;
  }
  return Math.round(total / 60000);
}

const nextDay = (d: string) => { const x = new Date(d + "T00:00"); x.setDate(x.getDate() + 1); return ymd(x); };

/** Load for every day from `from` to `to` (inclusive, at most 62 days). */
export function loadByDay(S: State, from: string, to: string, today = addDays(0), ix = indexTasks(S.tasks)): Map<string, DayLoad> {
  const cap = capacityOf(S);
  const out = new Map<string, DayLoad>();
  for (let d = from, i = 0; d <= to && i < 62; d = nextDay(d), i++)
    out.set(d, { date: d, capacity: cap, meetings: 0, todo: 0, overdue: 0, done: 0, booked: 0, free: 0, over: 0, sized: 0, unsized: [], epics: [] });
  const spans = new Map<string, [number, number][]>();

  for (const t of S.tasks) {
    if (t.meeting) {
      const sp = meetingSpan(t);
      if (sp && t.due && out.has(t.due)) (spans.get(t.due) ?? spans.set(t.due, []).get(t.due)!).push(sp);
      continue;
    }
    const own = ownMinutes(t, ix);
    // Completed today (recurring ones advance instead of closing, so check their log too).
    if ((t.done && t.doneOn === today) || (!t.done && t.doneLog?.at(-1) === today)) { const L = out.get(today); if (L) L.done += own; }
    if (t.done) continue;
    const d = planDate(t, ix);
    if (!d) continue;
    const L = out.get(d < today ? today : d);
    if (L) {
      if (d < today) L.overdue += own; else L.todo += own;
      if (isLeaf(t, ix)) { if (t.loe) L.sized++; else L.unsized.push(t); }
      if (needsBreakdown(t, ix)) L.epics.push(t);
    }
    // Upcoming repeats of a recurring to-do (as the calendar projects them).
    if (t.recur && t.due && own) for (const r of occurrences(t.recur, t.due, to).slice(1)) if (r > today) { const R = out.get(r); if (R) R.todo += own; }
  }
  for (const [d, sp] of spans) out.get(d)!.meetings = mergedMinutes(sp);
  for (const L of out.values()) {
    L.booked = L.meetings + L.todo + L.overdue + L.done;
    L.free = Math.max(0, L.capacity - L.booked);
    L.over = Math.max(0, L.booked - L.capacity);
  }
  return out;
}
export const dayLoad = (S: State, date: string, today = addDays(0), ix?: Index) => loadByDay(S, date, date, today, ix).get(date)!;

/** How a task's size compares with its subtasks (for the detail panel). */
export function sizeInfo(t: Task, ix: Index) {
  const kids = (ix.kids.get(t.id) ?? []).filter((k) => !k.done || sizedTree(k, ix)); // done ones never sized don't count
  const kidsMin = kids.reduce((n, k) => n + estimate(k, ix), 0);
  const rolled = rollsUp(t, ix);
  return {
    kids: kids.length, kidsSized: kids.filter((k) => sizedTree(k, ix)).length, kidsMin,
    rolled, // its size comes from its subtasks
    tooBig: kids.filter((k) => k.loe === "epic"), // subtasks of a breakdown should be XL or smaller
    overflow: rolled && kidsMin > LOE.epic.max, // the subtasks add up to more than a day: split it into separate tasks
    needsBreakdown: needsBreakdown(t, ix), left: remaining(t, ix),
  };
}

// ---------- making room ----------
export type Move = { task: Task; from: string; to: string; minutes: number };
export type RoomPlan =
  | { kind: "fits"; date: string; free: number }
  | { kind: "make-room"; date: string; over: number; moves: Move[] } // move lower-priority to-dos off the day
  | { kind: "move-it"; date: string; over: number; to: string } // put the new work on the nearest workday with room
  | { kind: "no-room"; date: string; over: number };

const isWorkday = (d: string) => { const w = new Date(d + "T00:00").getDay(); return w > 0 && w < 6; };
/** Minutes that leave a day when this task moves: its own share plus its open undated subtasks' (they ride on it). */
function ridingMinutes(t: Task, ix: Index, depth = 0): number {
  return ownMinutes(t, ix) + (depth < 20 ? (ix.kids.get(t.id) ?? []).filter((k) => !k.done && !k.due).reduce((n, k) => n + ridingMinutes(k, ix, depth + 1), 0) : 0);
}

/**
 * Adding `minutes` of work at priority `pri` to `date` (0 when the task is already saved and counted there): does the day still
 * fit? If not, and the date is firm, the lower-priority to-dos to move off it (least important first, then biggest), each to the
 * next workday with room. If that isn't enough, or the date isn't firm (`flexible`: nobody chose it), the nearest workday with
 * room for the new work instead: before a firm date if possible, else after it. Recurring tasks, meetings, subtasks, P1s and
 * anything as or more important than the new work are never moved.
 */
export function roomPlan(S: State, o: { date: string; minutes: number; pri: number; exclude?: string; flexible?: boolean }, today = addDays(0), ix = indexTasks(S.tasks)): RoomPlan {
  const date = o.date < today ? today : o.date;
  const end = (() => { const x = new Date(date + "T00:00"); x.setDate(x.getDate() + 28); return ymd(x); })();
  const loads = loadByDay(S, today, end, today, ix);
  const L = loads.get(date)!;
  const over = L.booked + o.minutes - L.capacity;
  if (over <= 0) return { kind: "fits", date, free: -over };
  const extra = new Map<string, number>(); // minutes this plan adds to each day
  const room = (d: string) => { const x = loads.get(d); return x ? x.capacity - x.booked - (extra.get(d) ?? 0) : 0; };
  const after = (d: string) => [...loads.keys()].filter((x) => x > d && isWorkday(x));

  if (!o.flexible) {
    const movable = S.tasks
      .filter((t) => !t.done && !t.meeting && !t.parentId && !t.recur && t.id !== o.exclude && t.pri > Math.max(1, o.pri) && t.due)
      .filter((t) => (date === today ? t.due! <= today : t.due === date))
      .map((t) => ({ t, m: ridingMinutes(t, ix) })).filter((x) => x.m > 0)
      .sort((a, b) => b.t.pri - a.t.pri || b.m - a.m);
    const moves: Move[] = [];
    let freed = 0;
    for (const { t, m } of movable) {
      if (freed >= over) break;
      const to = after(date).find((d) => room(d) >= m);
      if (!to) continue;
      extra.set(to, (extra.get(to) ?? 0) + m);
      moves.push({ task: t, from: t.due!, to, minutes: m });
      freed += m;
    }
    if (freed >= over) return { kind: "make-room", date, over, moves };
    extra.clear();
  }
  if (o.minutes > 0) {
    const days = [...loads.keys()].filter((d) => d !== date && isWorkday(d));
    const before = o.flexible ? [] : days.filter((d) => d < date);
    const to = [...before, ...days.filter((d) => d > date)].find((d) => room(d) >= o.minutes);
    if (to) return { kind: "move-it", date, over, to };
  }
  return { kind: "no-room", date, over };
}

/** One line about a plan, for toasts and tools: "Fri is over by 2h. Move T-12 (S) to Mon and T-15 (M) to Tue." */
export function describePlan(p: RoomPlan, label: (d: string) => string, ref: (t: Task) => string = (t) => t.title): string {
  if (p.kind === "fits") return `${label(p.date)} has room (${fmtMin(p.free)} free after this).`;
  const head = `${label(p.date)} would be over capacity by ${fmtMin(p.over)}.`;
  if (p.kind === "make-room") return `${head} Make room: move ${p.moves.map((m) => `${ref(m.task)} (${fmtMin(m.minutes)}) to ${label(m.to)}`).join(", ")}.`;
  if (p.kind === "move-it") return `${head} ${label(p.to)} is the nearest workday with room for it.`;
  return `${head} No workday in the next four weeks has room; consider splitting or dropping something.`;
}
