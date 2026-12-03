// Lightweight analytics shared by the Analytics tab and the MCP get_analytics tool.
import { addDays, daysUntil, HEALTH, type Health, type State, type Task } from "./model";
import { loadByDay } from "./capacity";

export function analytics(S: State) {
  const today = addDays(0);
  const done = new Map<string, number>();
  const bump = (d: string) => done.set(d, (done.get(d) ?? 0) + 1);
  for (const t of S.tasks) { if (t.done && t.doneOn) bump(t.doneOn); (t.doneLog ?? []).forEach(bump); }

  const daily = Array.from({ length: 30 }, (_, i) => { const date = addDays(i - 29); return { date, count: done.get(date) ?? 0 }; });
  const sum = (a: { count: number }[]) => a.reduce((n, x) => n + x.count, 0);
  let streak = 0;
  for (let i = daily.length - 1; i >= 0; i--) { if (daily[i].count) streak++; else if (i < daily.length - 1) break; }

  const open = S.tasks.filter((t) => !t.done);
  const week = addDays(6);
  const tagCounts = new Map<string, number>();
  open.forEach((t) => t.tags?.forEach((g) => tagCounts.set(g, (tagCounts.get(g) ?? 0) + 1)));

  return {
    today,
    completed_7d: sum(daily.slice(-7)), completed_prev_7d: sum(daily.slice(-14, -7)), completed_30d: sum(daily),
    streak_days: streak, open: open.length,
    overdue: open.filter((t) => t.due && t.due < today).length,
    due_today: open.filter((t) => t.due === today).length,
    due_next_7d: open.filter((t) => t.due && t.due >= today && t.due <= week).length,
    daily,
    load: (() => {
      // Tasks due each day, plus booked minutes against the workday (meetings + sized to-dos; lib/capacity.ts).
      const L = loadByDay(S, today, addDays(13), today);
      return Array.from({ length: 14 }, (_, i) => {
        const date = addDays(i), x = L.get(date);
        return { date, count: open.filter((t) => t.due === date).length, booked_min: x?.booked ?? 0, capacity_min: x?.capacity ?? 0, unsized: x?.unsized.length ?? 0 };
      });
    })(),
    by_project: [
      { name: "No project", color: "#8c9bab", count: open.filter((t) => !t.projId).length },
      ...S.projects.map((p) => ({ name: p.name, color: p.color, count: open.filter((t) => t.projId === p.id).length })),
    ].filter((x) => x.count).sort((a, b) => b.count - a.count),
    by_priority: [1, 2, 3, 4].map((p) => ({ priority: p, count: open.filter((t) => t.pri === p).length })),
    by_tag: [...tagCounts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count).slice(0, 10),
    accounts: {
      total: S.accounts.length,
      arr: S.accounts.filter((a) => a.health !== "churned").reduce((n, a) => n + (a.arr ?? 0), 0),
      by_health: (Object.keys(HEALTH) as Health[]).map((h) => ({ health: h, count: S.accounts.filter((a) => a.health === h).length })),
      renewing_90d: S.accounts.filter((a) => a.renewal && daysUntil(a.renewal) >= 0 && daysUntil(a.renewal) <= 90)
        .sort((a, b) => a.renewal!.localeCompare(b.renewal!))
        .map((a) => ({ id: a.id, name: a.name, renewal: a.renewal!, days: daysUntil(a.renewal!), health: a.health, arr: a.arr ?? null })),
    },
  };
}
export type Analytics = ReturnType<typeof analytics>;

// ---------- scoped analytics (the Analytics tab on Today, a project, or an initiative) ----------
export type Scope = { kind: "today" } | { kind: "project"; projId: string } | { kind: "initiative"; projId: string; initId: string };

const hoursOf = (t: Task) => (t.meeting ? Math.max(0, (Date.parse(t.meeting.end) - Date.parse(t.meeting.start)) / 3_600_000) : 0);
const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Charts for one scope. To-dos and meetings are counted separately: to-do charts count tasks, meeting charts count hours.
 * Top-level tasks only (subtasks ride on their parent), so numbers match the list.
 */
export function scopeAnalytics(S: State, scope: Scope, today = addDays(0)) {
  const top = S.tasks.filter((t) => !t.parentId);
  const inScope = scope.kind === "today" ? top
    : scope.kind === "project" ? top.filter((t) => t.projId === scope.projId)
    : top.filter((t) => t.initId === scope.initId);
  const todos = inScope.filter((t) => !t.meeting), meetings = inScope.filter((t) => !!t.meeting);
  const open = todos.filter((t) => !t.done);

  // Completions per day (a recurring task counts once per completion).
  const doneBy = new Map<string, number>();
  const bump = (d: string) => doneBy.set(d, (doneBy.get(d) ?? 0) + 1);
  for (const t of todos) { if (t.done && t.doneOn) bump(t.doneOn); (t.doneLog ?? []).forEach(bump); }
  const daily = Array.from({ length: 30 }, (_, i) => { const date = addDays(i - 29); return { date, count: doneBy.get(date) ?? 0 }; });
  const sum = (a: { count: number }[]) => a.reduce((n, x) => n + x.count, 0);

  const week = addDays(6);
  const progressBase = todos.filter((t) => !t.recur); // a repeating task is never "finished", so it doesn't count toward progress
  const progress = { done: progressBase.filter((t) => t.done).length, total: progressBase.length };

  // Breakdowns: on Today, just today's plate (due today or overdue); elsewhere, every open to-do in scope.
  const focus = scope.kind === "today" ? open.filter((t) => !!t.due && t.due <= today) : open;
  const tagCounts = new Map<string, number>(), personCounts = new Map<string, number>();
  for (const t of focus) {
    t.tags?.forEach((g) => tagCounts.set(g, (tagCounts.get(g) ?? 0) + 1));
    t.people?.forEach((p) => personCounts.set(p, (personCounts.get(p) ?? 0) + 1));
  }
  const age = (t: Task) => Math.floor((Date.parse(today + "T00:00") - t.created) / 86_400_000);
  const proj = scope.kind !== "today" ? S.projects.find((p) => p.id === scope.projId) : undefined;

  // Today: what's on today's plate, and meeting hours for the week ahead.
  const todayTodos = todos.filter((t) => (t.done ? t.doneOn === today : !!t.due && t.due <= today));
  const meetingDays = Array.from({ length: 7 }, (_, i) => {
    const date = addDays(i);
    const list = meetings.filter((m) => m.due === date);
    return { date, count: round1(list.reduce((n, m) => n + hoursOf(m), 0)), meetings: list.length };
  });

  return {
    today, scope: scope.kind,
    open: open.length, done: todos.filter((t) => t.done).length,
    overdue: open.filter((t) => t.due && t.due < today).length,
    due_today: open.filter((t) => t.due === today).length,
    due_next_7d: open.filter((t) => t.due && t.due > today && t.due <= week).length,
    progress,
    completed_7d: sum(daily.slice(-7)), completed_prev_7d: sum(daily.slice(-14, -7)), completed_30d: sum(daily),
    daily,
    load: Array.from({ length: 14 }, (_, i) => { const date = addDays(i); return { date, count: open.filter((t) => t.due === date).length }; }),
    focus_open: focus.length,
    by_priority: [1, 2, 3, 4].map((p) => ({ priority: p, count: focus.filter((t) => t.pri === p).length })),
    by_tag: [...tagCounts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count).slice(0, 8),
    by_person: [...personCounts].map(([id, count]) => ({ id, name: S.people.find((p) => p.id === id)?.name ?? "Someone", count }))
      .sort((a, b) => b.count - a.count).slice(0, 8),
    by_age: [
      { label: "This week", count: focus.filter((t) => age(t) < 7).length },
      { label: "1–4 weeks", count: focus.filter((t) => age(t) >= 7 && age(t) < 30).length },
      { label: "1–3 months", count: focus.filter((t) => age(t) >= 30 && age(t) < 90).length },
      { label: "Older", count: focus.filter((t) => age(t) >= 90).length },
    ],
    // Project scope: progress per initiative (tasks without one are "No initiative").
    by_initiative: scope.kind === "project" && proj ? [
      ...proj.initiatives.map((i) => ({ id: i.id, name: i.name, tasks: todos.filter((t) => t.initId === i.id && !t.recur) })),
      { id: "", name: "No initiative", tasks: todos.filter((t) => (!t.initId || !proj.initiatives.some((i) => i.id === t.initId)) && !t.recur) },
    ].filter((x) => x.tasks.length).map((x) => ({ id: x.id, name: x.name, done: x.tasks.filter((t) => t.done).length, total: x.tasks.length })) : [],
    today_plan: { done: todayTodos.filter((t) => t.done).length, total: todayTodos.length },
    meetings_today: meetingDays[0].meetings, meeting_hours_today: meetingDays[0].count,
    meeting_hours_7d: round1(meetingDays.reduce((n, d) => n + d.count, 0)),
    meeting_days: meetingDays,
    has_meetings: meetings.length > 0,
  };
}
export type ScopeAnalytics = ReturnType<typeof scopeAnalytics>;
