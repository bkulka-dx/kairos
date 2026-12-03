"use client";
import { useState, type CSSProperties } from "react";
import { CalendarCheck, CalendarDays, ChevronLeft, ChevronRight, Plus, Repeat } from "lucide-react";
import TaskList from "./TaskList";
import { useContextMenu } from "./interact";
import { askItems, ctxItem, useAsk } from "./ask";
import { useTaskMenu } from "./menus";
import { DayCapacity, LoadMeter } from "./Capacity";
import { indexTasks, loadByDay } from "@/lib/capacity";
import { LOE, byTimeThenPri, isRecurring, occurrences, sortTasks, ymd, type Group, type State, type Task } from "@/lib/model";

export type CalMode = "day" | "week" | "month";
const D = (d: string) => new Date(d + "T00:00");
const shift = (d: string, n: number) => { const x = D(d); x.setDate(x.getDate() + n); return ymd(x); };
const weekStart = (d: string) => shift(d, -((D(d).getDay() + 6) % 7)); // Monday
const fmt = (d: string, o: Intl.DateTimeFormatOptions) => D(d).toLocaleDateString(undefined, o);
const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

type Entry = { t: Task; ghost: boolean };
type Props = {
  S: State; today: string; mode: CalMode; setMode: (m: CalMode) => void; anchor: string; setAnchor: (d: string) => void;
  selected: string | null; onOpen: (id: string) => void; onToggle: (t: Task) => void; onMove: (id: string, date: string) => void;
  plan?: State; // the unfiltered state, for each day's capacity (S may be filtered); defaults to S
};

export default function Calendar(p: Props) {
  const { S, today, mode, anchor } = p;
  const [drop, setDrop] = useState<string | null>(null);
  const menu = useContextMenu();
  const ask = useAsk();
  const taskMenu = useTaskMenu();

  const days = mode === "day" ? [anchor]
    : mode === "week" ? Array.from({ length: 7 }, (_, i) => shift(weekStart(anchor), i))
    : Array.from({ length: 42 }, (_, i) => shift(weekStart(anchor.slice(0, 8) + "01"), i));
  const from = days[0], to = days[days.length - 1];
  // Capacity per day, today onwards (lib/capacity.ts), from the unfiltered state.
  const plan = p.plan ?? S;
  const loads = to >= today ? loadByDay(plan, from > today ? from : today, to, today, indexTasks(plan.tasks)) : new Map();

  // Real tasks on their due date, plus projected future occurrences of recurring tasks ("ghosts").
  const byDate = new Map<string, Entry[]>();
  const put = (d: string, e: Entry) => { if (d >= from && d <= to) (byDate.get(d) ?? byDate.set(d, []).get(d)!).push(e); };
  for (const t of S.tasks) {
    if (!t.due) continue;
    put(t.due, { t, ghost: false });
    // Only project forward: an overdue daily task shouldn't fill the past days it was missed.
    if (t.recur && !t.done) occurrences(t.recur, t.due, to).slice(1).filter((d) => d > today).forEach((d) => put(d, { t, ghost: true }));
  }
  const entries = (d: string) => (byDate.get(d) ?? []).sort((a, b) => +a.t.done - +b.t.done || byTimeThenPri(a.t, b.t) || +a.ghost - +b.ghost);

  const step = (dir: number) => {
    if (mode === "day") return p.setAnchor(shift(anchor, dir));
    if (mode === "week") return p.setAnchor(shift(anchor, 7 * dir));
    const x = D(anchor); x.setDate(1); x.setMonth(x.getMonth() + dir); p.setAnchor(ymd(x));
  };
  const title = mode === "day" ? fmt(anchor, { weekday: "long", month: "long", day: "numeric" })
    : mode === "week" ? `${fmt(from, { month: "short", day: "numeric" })} – ${fmt(to, { month: "short", day: "numeric", year: "numeric" })}`
    : fmt(anchor, { month: "long", year: "numeric" });

  const header = (
    <div className="cal-head">
      <div className="cal-nav">
        <button type="button" className="icon-btn" aria-label={`Previous ${mode}`} onClick={() => step(-1)}><ChevronLeft size={16} /></button>
        <button type="button" className="tbtn" onClick={() => p.setAnchor(today)} data-tip="Jump to today">Today</button>
        <button type="button" className="icon-btn" aria-label={`Next ${mode}`} onClick={() => step(1)}><ChevronRight size={16} /></button>
      </div>
      <h2 className="cal-title">{title}</h2>
    </div>
  );

  if (mode === "day") {
    const list = entries(anchor);
    const overdue = anchor === today ? sortTasks(S.tasks.filter((t) => !t.done && t.due && t.due < today), "due", "asc") : [];
    const groups: Group[] = [
      { key: "overdue", label: "Overdue", tone: "danger" as const, tasks: overdue },
      { key: "due", label: overdue.length ? "Due" : "", tasks: list.filter((e) => !e.ghost).map((e) => e.t) },
      { key: "rep", label: "Repeats on this day", tasks: list.filter((e) => e.ghost).map((e) => e.t) },
    ].filter((g) => g.tasks.length);
    return (
      <div className="cal">
        {header}
        {loads.get(anchor) && <DayCapacity L={loads.get(anchor)!} today={today} open={p.onOpen} title={anchor === today ? "Today's capacity" : "Capacity"} />}
        {groups.length
          ? <TaskList groups={groups} S={S} today={today} selected={p.selected} onOpen={p.onOpen} onToggle={p.onToggle} hideProject={false} hideInit={false} />
          : <div className="empty"><p>Nothing scheduled. Add a task above to put it on this day.</p></div>}
      </div>
    );
  }

  const max = mode === "month" ? 3 : 40;
  return (
    <div className={`cal cal-${mode}`}>
      {header}
      <div className="cal-dow">{DOW.map((d) => <span key={d}>{d}</span>)}</div>
      <div className="cal-grid">
        {days.map((d, di) => {
          const list = entries(d), out = mode === "month" && d.slice(0, 7) !== anchor.slice(0, 7);
          return (
            <div key={d} className={`cal-cell ${d === today ? "is-today" : ""} ${out ? "is-out" : ""} ${drop === d ? "is-drop" : ""} ${d < today ? "is-past" : ""}`}
              style={{ "--si": di } as CSSProperties}
              onContextMenu={(e) => menu(e, [
                { heading: fmt(d, { weekday: "long", month: "long", day: "numeric" }) + (list.length ? ` · ${list.length} task${list.length > 1 ? "s" : ""}` : "") },
                { label: "Open day", icon: <CalendarDays size={14} />, onSelect: () => { p.setAnchor(d); p.setMode("day"); } },
                ...askItems(ask, ctxItem.day(d, fmt(d, { weekday: "short", month: "short", day: "numeric" }))),
                { label: "Add a task on this day", icon: <Plus size={14} />, onSelect: () => { p.setAnchor(d); setTimeout(() => document.querySelector<HTMLInputElement>(".composer input")?.focus(), 30); } },
                ...(d !== today ? ["sep" as const, { label: "Jump to today", icon: <CalendarCheck size={14} />, onSelect: () => p.setAnchor(today) }] : []),
              ])}
              onDragOver={(e) => { e.preventDefault(); setDrop(d); }} onDragLeave={() => setDrop((x) => (x === d ? null : x))}
              onDrop={(e) => { e.preventDefault(); const id = e.dataTransfer.getData("text/plain"); if (id) p.onMove(id, d); setDrop(null); }}>
              <button type="button" className="cal-date" data-tip="Open day" onClick={() => { p.setAnchor(d); p.setMode("day"); }}>
                {mode === "week" && <span>{fmt(d, { weekday: "short" })}</span>}<strong>{D(d).getDate()}</strong>
              </button>
              {loads.get(d) && <LoadMeter L={loads.get(d)!} today={today} label={mode === "week"} />}
              <div className="cal-items">
                {list.slice(0, max).map(({ t, ghost }, i) => (
                  <div key={t.id + (ghost ? ":" + i : "")} role="button" tabIndex={0} data-tip={ghost ? `${t.title} · repeats` : t.title}
                    onContextMenu={(e) => taskMenu(e, t)}
                    className={`cal-chip pri-${t.pri} ${t.done ? "is-done" : ""} ${ghost ? "is-ghost" : ""} ${p.selected === t.id ? "is-selected" : ""}`}
                    draggable={!ghost && !t.done} onDragStart={(e) => e.dataTransfer.setData("text/plain", t.id)}
                    onClick={() => p.onOpen(t.id)} onKeyDown={(e) => e.key === "Enter" && p.onOpen(t.id)}>
                    <span className="cal-pip" />{isRecurring(t) && <Repeat size={10} />}<span className="cal-chip-title">{t.title}</span>
                    {t.loe && !t.meeting && mode === "week" && <span className={`cal-loe loe-${t.loe}`}>{LOE[t.loe].label}</span>}
                  </div>
                ))}
                {list.length > max && (
                  <button type="button" className="cal-more" onClick={() => { p.setAnchor(d); p.setMode("day"); }}>+{list.length - max} more</button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
