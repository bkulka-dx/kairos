"use client";
// The Analytics tab on Today, a project, or an initiative: the same chart pieces as the Analytics page, scoped to that view.
// To-dos and meetings are measured separately (task counts vs. meeting hours), never on one axis.
import type { CSSProperties, ReactNode } from "react";
import { CalendarClock, Flag, Flame, Target, TrendingDown, TrendingUp } from "lucide-react";
import { scopeAnalytics, type Scope } from "@/lib/analytics";
import type { State } from "@/lib/model";
import { Columns, HBars, Stat, short } from "./Analytics";

const pct = (done: number, total: number) => (total ? Math.round((done / total) * 100) : 0);
const hrs = (n: number) => (n ? `${Math.round(n * 10) / 10}h` : "0");

/** Collapsible table under a chart, so the numbers are readable without the bars. */
function DataTable({ rows }: { rows: [ReactNode, ReactNode][] }) {
  if (!rows.length) return null;
  return (
    <details className="data-table">
      <summary>Show data</summary>
      <table><tbody>{rows.map(([a, b], i) => <tr key={i}><td>{a}</td><td>{b}</td></tr>)}</tbody></table>
    </details>
  );
}

/** Done / total per row (e.g. initiatives), one bar each. */
function ProgressRows({ rows, color, open }: { rows: { id: string; name: string; done: number; total: number }[]; color: string; open?: (id: string) => void }) {
  if (!rows.length) return <p className="muted small">Nothing yet.</p>;
  return (
    <div className="hbars">
      {rows.map((r) => {
        const label = open && r.id
          ? <button type="button" className="linkish" onClick={() => open(r.id)}><Target size={12} />{r.name}</button>
          : <span>{r.name}</span>;
        return (
          <div className="hbar progress-row" key={r.id || r.name} data-tip={`${r.done} of ${r.total} done · ${pct(r.done, r.total)}%`}>
            <span className="hbar-label">{label}</span>
            <span className="hbar-track"><span className="hbar-fill" style={{ width: `${pct(r.done, r.total)}%`, background: color }} /></span>
            <span className="hbar-val">{r.done}/{r.total}</span>
          </div>
        );
      })}
    </div>
  );
}

export default function ScopeAnalytics({ S, scope, today, openInitiative }: { S: State; scope: Scope; today: string; openInitiative?: (id: string) => void }) {
  const a = scopeAnalytics(S, scope, today);
  const color = "var(--view, var(--accent))";
  const delta = a.completed_7d - a.completed_prev_7d;
  const trend = delta === 0 ? <span>Same as prior week</span>
    : <span className={delta > 0 ? "up" : "down"}>{delta > 0 ? <TrendingUp size={13} /> : <TrendingDown size={13} />}{delta > 0 ? "+" : ""}{delta} vs prior week</span>;
  const overdue = <Stat label="Overdue" value={a.overdue} tone={a.overdue ? "danger" : "ok"} sub={a.overdue ? "need attention" : "nothing late"} />;
  const priority = (
    <section className="card">
      <header><h3>Open by priority</h3><span className="muted">{a.scope === "today" ? `${a.focus_open} due today or overdue` : `${a.open} open to-dos`}</span></header>
      <HBars rows={a.by_priority.map((p) => ({
        key: "p" + p.priority, count: p.count, color: `var(--p${p.priority})`,
        label: <span className={`pri-${p.priority} pri-label`}><Flag size={12} fill={p.priority < 4 ? "currentColor" : "none"} />P{p.priority}</span>,
      }))} />
    </section>
  );
  const load = (
    <section className="card">
      <header><h3>To-dos due</h3><span className="muted">{a.scope === "today" ? "All projects · next 14 days" : "Next 14 days"}</span></header>
      <Columns data={a.load} color="var(--accent)" noun="due" />
      <DataTable rows={a.load.filter((d) => d.count).map((d) => [short(d.date), d.count])} />
    </section>
  );
  const completions = (
    <section className="card">
      <header><h3>Completions</h3><span className="muted">Last 30 days · {a.completed_30d} total</span></header>
      <Columns data={a.daily} color={color} noun="completed" />
      <DataTable rows={a.daily.filter((d) => d.count).map((d) => [short(d.date), d.count])} />
    </section>
  );
  const ageAndTags = (
    <div className="card-row">
      <section className="card">
        <header><h3>Open to-dos by age</h3><span className="muted">{a.scope === "today" ? "Today's plate · since created" : "Since created"}</span></header>
        <HBars rows={a.by_age.map((x) => ({ key: x.label, label: x.label, count: x.count, color: "var(--accent)" }))} />
      </section>
      <section className="card">
        <header><h3>Top tags</h3><span className="muted">{a.scope === "today" ? "Today's plate" : "Open to-dos"}</span></header>
        <HBars rows={a.by_tag.map((t) => ({ key: t.tag, label: "#" + t.tag, count: t.count, color: "var(--accent-2)" }))} />
      </section>
    </div>
  );

  if (a.scope === "today") {
    return (
      <div className="analytics scope-analytics">
        <div className="stats">
          <Stat label="Today's to-dos" value={<>{a.today_plan.done}<small> / {a.today_plan.total}</small></>}
            sub={a.today_plan.total ? `${pct(a.today_plan.done, a.today_plan.total)}% done · incl. overdue` : "nothing due"} />
          {overdue}
          <Stat label="Meetings today" value={<>{a.meetings_today}<small> · {hrs(a.meeting_hours_today)}</small></>}
            sub={<span><CalendarClock size={13} />{hrs(a.meeting_hours_7d)} in the next 7 days</span>} />
          <Stat label="Completed · 7 days" value={a.completed_7d} sub={trend} />
        </div>
        {a.has_meetings && (
          <section className="card">
            <header><h3>Meeting time</h3><span className="muted">Hours per day, next 7 days · {hrs(a.meeting_hours_7d)} total</span></header>
            <Columns data={a.meeting_days} color="var(--accent-2)" noun="in meetings" fmt={hrs} />
            <DataTable rows={a.meeting_days.map((d) => [short(d.date), `${d.meetings} meetings · ${hrs(d.count)}`])} />
          </section>
        )}
        <div className="card-row">{load}{priority}</div>
        {completions}
        {ageAndTags}
      </div>
    );
  }

  // Project or initiative
  return (
    <div className="analytics scope-analytics">
      <div className="stats">
        <Stat label="Progress" value={<>{pct(a.progress.done, a.progress.total)}<small>%</small></>}
          sub={<span className="progress-sub"><span className="mini-track"><span style={{ width: `${pct(a.progress.done, a.progress.total)}%`, background: color } as CSSProperties} /></span>{a.progress.done} of {a.progress.total} done</span>} />
        <Stat label="Open" value={a.open} sub={`${a.due_today} due today · ${a.due_next_7d} this week`} />
        {overdue}
        <Stat label="Completed · 7 days" value={a.completed_7d} sub={a.completed_7d || a.completed_prev_7d ? trend : <span><Flame size={13} />none yet</span>} />
      </div>
      {a.scope === "project" && a.by_initiative.length > 0 && (
        <section className="card">
          <header><h3>Progress by initiative</h3><span className="muted">Done of total (repeating to-dos excluded)</span></header>
          <ProgressRows rows={a.by_initiative} color={color} open={openInitiative} />
        </section>
      )}
      {completions}
      <div className="card-row">{load}{priority}</div>
      {ageAndTags}
      {a.by_person.length > 0 && (
        <section className="card">
          <header><h3>People on open to-dos</h3></header>
          <HBars rows={a.by_person.map((p) => ({ key: p.id, label: p.name, count: p.count, color: "var(--accent)" }))} />
        </section>
      )}
    </div>
  );
}
