"use client";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { ChartColumn, Flag, Flame, Sparkles, TrendingDown, TrendingUp } from "lucide-react";
import AiUsageTab from "./AiUsage";
import { analytics } from "@/lib/analytics";
import { HEALTH_ICON } from "./healthIcons";
import { HEALTH, money, type State } from "@/lib/model";

export const short = (d: string) => new Date(d + "T00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" });

export function Stat({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: "danger" | "ok" }) {
  return (
    <div className={`stat ${tone ?? ""}`}>
      <span className="stat-label">{label}</span>
      <strong className="stat-value">{value}</strong>
      {sub && <span className="stat-sub">{sub}</span>}
    </div>
  );
}

/** Single-series column chart with a hover tooltip. `fmt` formats values (axis and tooltip), e.g. hours. */
export function Columns({ data, color, noun, fmt = String }: { data: { date: string; count: number }[]; color: string; noun: string; fmt?: (n: number) => string }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...data.map((d) => d.count));
  const top = Math.ceil(max / 2) * 2;
  return (
    <div className="cols" onMouseLeave={() => setHover(null)}>
      <div className="cols-plot">
        {[top / 2, top].map((v) => <div key={v} className="cols-grid" style={{ bottom: `${(v / top) * 100}%` }}><span>{fmt(v)}</span></div>)}
        {data.map((d, i) => (
          <div key={d.date} className={`col ${hover === i ? "is-hover" : ""}`} onMouseEnter={() => setHover(i)} style={{ "--si": i } as CSSProperties}>
            <span className="col-bar" style={{ height: `${(d.count / top) * 100}%`, background: color }} />
          </div>
        ))}
        {hover !== null && (
          <div className="tip" style={{ left: `${((hover + 0.5) / data.length) * 100}%` }}>
            <strong>{fmt(data[hover].count)}</strong> {noun} · {short(data[hover].date)}
          </div>
        )}
      </div>
      <div className="cols-axis"><span>{short(data[0].date)}</span><span>{short(data[data.length - 1].date)}</span></div>
    </div>
  );
}

export function HBars({ rows, noun = "open", fmt = String }: { rows: { key: string; label: ReactNode; count: number; color: string }[]; noun?: string; fmt?: (n: number) => string }) {
  const max = Math.max(1, ...rows.map((r) => r.count));
  if (!rows.length) return <p className="muted small">Nothing yet.</p>;
  return (
    <div className="hbars">
      {rows.map((r) => (
        <div className="hbar" key={r.key} data-tip={`${fmt(r.count)} ${noun}`}>
          <span className="hbar-label">{r.label}</span>
          <span className="hbar-track"><span className="hbar-fill" style={{ width: `${(r.count / max) * 100}%`, background: r.color }} /></span>
          <span className="hbar-val">{fmt(r.count)}</span>
        </div>
      ))}
    </div>
  );
}

/** The Analytics page: Overview (tasks and accounts) and AI usage (model calls, tokens, cost, what AI did to tasks). */
export default function Analytics({ S, openAccount }: { S: State; openAccount: (id: string) => void }) {
  const [tab, setTab] = useState<"overview" | "ai">("overview");
  useEffect(() => { try { if (localStorage.getItem("tasks-analytics-tab") === "ai") setTab("ai"); } catch {} }, []);
  const pick = (t: "overview" | "ai") => { setTab(t); try { localStorage.setItem("tasks-analytics-tab", t); } catch {} };
  return (
    <>
      <div className="view-tabs" role="tablist" aria-label="Analytics">
        {([["overview", "Overview", ChartColumn], ["ai", "AI usage", Sparkles]] as const).map(([k, l, Icon]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? "is-on" : ""} onClick={() => pick(k)}><Icon size={14} />{l}</button>
        ))}
      </div>
      {tab === "ai" ? <AiUsageTab /> : <Overview S={S} openAccount={openAccount} />}
    </>
  );
}

function Overview({ S, openAccount }: { S: State; openAccount: (id: string) => void }) {
  const a = analytics(S);
  const delta = a.completed_7d - a.completed_prev_7d;
  return (
    <div className="analytics">
      <div className="stats">
        <Stat label="Completed · 7 days" value={a.completed_7d}
          sub={delta === 0 ? <span>Same as prior week</span>
            : <span className={delta > 0 ? "up" : "down"}>{delta > 0 ? <TrendingUp size={13} /> : <TrendingDown size={13} />}{delta > 0 ? "+" : ""}{delta} vs prior week</span>} />
        <Stat label="Streak" value={<>{a.streak_days}<small> days</small></>} sub={<span><Flame size={13} />in a row with a completion</span>} />
        <Stat label="Open" value={a.open} sub={`${a.due_today} due today · ${a.due_next_7d} this week`} />
        <Stat label="Overdue" value={a.overdue} tone={a.overdue ? "danger" : "ok"} sub={a.overdue ? "need attention" : "nothing late"} />
      </div>

      <section className="card">
        <header><h3>Completions</h3><span className="muted">Last 30 days · {a.completed_30d} total</span></header>
        <Columns data={a.daily} color="var(--ok)" noun="completed" />
        <details className="data-table">
          <summary>Show data</summary>
          <table><tbody>{a.daily.filter((d) => d.count).map((d) => <tr key={d.date}><td>{short(d.date)}</td><td>{d.count}</td></tr>)}</tbody></table>
        </details>
      </section>

      <div className="card-row">
        <section className="card">
          <header><h3>Upcoming load</h3><span className="muted">Open tasks due, next 14 days</span></header>
          <Columns data={a.load} color="var(--accent)" noun="due" />
        </section>
        <section className="card">
          <header><h3>Open by priority</h3></header>
          <HBars rows={a.by_priority.map((p) => ({
            key: "p" + p.priority, count: p.count, color: `var(--p${p.priority})`,
            label: <span className={`pri-${p.priority} pri-label`}><Flag size={12} fill={p.priority < 4 ? "currentColor" : "none"} />P{p.priority}</span>,
          }))} />
        </section>
      </div>

      <div className="card-row">
        <section className="card">
          <header><h3>Open by project</h3></header>
          <HBars rows={a.by_project.map((p) => ({ key: p.name, label: p.name, count: p.count, color: p.color }))} />
        </section>
        <section className="card">
          <header><h3>Top tags</h3></header>
          <HBars rows={a.by_tag.map((t) => ({ key: t.tag, label: "#" + t.tag, count: t.count, color: "var(--accent-2)" }))} />
        </section>
      </div>

      {a.accounts.total > 0 && (
        <section className="card">
          <header><h3>Accounts</h3><span className="muted">{a.accounts.total} accounts · {money(a.accounts.arr)} ARR</span></header>
          <div className="health-row">
            {a.accounts.by_health.map(({ health, count }) => {
              const Icon = HEALTH_ICON[health];
              return <span key={health} className="health" style={{ "--hc": HEALTH[health].color } as CSSProperties}><Icon size={13} />{HEALTH[health].label}<b>{count}</b></span>;
            })}
          </div>
          {a.accounts.renewing_90d.length > 0 && (
            <ul className="renewals">
              {a.accounts.renewing_90d.map((r) => (
                <li key={r.id}><button type="button" onClick={() => openAccount(r.id)}>
                  <span>{r.name}</span><span className="muted">{money(r.arr)}</span>
                  <span className={r.days <= 30 ? "danger" : "muted"}>renews {short(r.renewal)} · {r.days}d</span>
                </button></li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
