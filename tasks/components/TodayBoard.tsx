"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw, Sparkles } from "lucide-react";
import { Dot } from "./ui";
import { useTaskMenu } from "./menus";
import { DayCapacity } from "./Capacity";
import { dayLoad, indexTasks } from "@/lib/capacity";
import type { SummaryResult } from "@/lib/ai";
import type { State } from "@/lib/model";

const CACHE_KEY = "tasks-today-summary-v1";
type Cached = { date: string; sig: string; at: number; data: SummaryResult };

/** Today dashboard: quick counts, plus (in Claude mode) a Haiku-written summary of what to do first. */
export default function TodayBoard({ S, today, claude, open }: { S: State; today: string; claude: boolean; open: (id: string) => void }) {
  const live = S.tasks.filter((t) => !t.done && !t.parentId);
  const overdue = live.filter((t) => t.due && t.due < today).length;
  const dueToday = live.filter((t) => t.due === today).length;
  const p1 = live.filter((t) => t.pri === 1).length;
  const doneToday = S.tasks.filter((t) => (t.done && t.doneOn === today) || (!t.done && t.doneLog?.at(-1) === today)).length;

  // Regenerate only when what matters to the summary changes (not on every edit).
  const sig = live.filter((t) => (t.due && t.due <= today) || t.pri <= 2).map((t) => `${t.id}:${t.pri}:${t.due ?? ""}:${t.loe ?? ""}`).sort().join(",") + `|${doneToday}|${S.prefs?.dayHours ?? ""}`;
  const load = useMemo(() => dayLoad(S, today, today, indexTasks(S.tasks)), [S, today]);
  const [sum, setSum] = useState<Cached | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const req = useRef(0);
  const taskMenu = useTaskMenu();

  const run = async () => {
    const n = ++req.current;
    setBusy(true); setErr("");
    try {
      const r = await fetch("/api/ai", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "summary", today }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "Summary failed");
      if (n !== req.current) return;
      const c: Cached = { date: today, sig, at: Date.now(), data: j };
      setSum(c);
      try { localStorage.setItem(CACHE_KEY, JSON.stringify(c)); } catch {}
    } catch (e) {
      if (n === req.current) setErr((e as Error).message);
    } finally {
      if (n === req.current) setBusy(false);
    }
  };

  useEffect(() => {
    if (!claude) return;
    let c: Cached | null = sum;
    if (!c) try { c = JSON.parse(localStorage.getItem(CACHE_KEY) || "null"); if (c) setSum(c); } catch {}
    if (c && c.date === today && c.sig === sig) return;
    const t = setTimeout(run, c ? 2000 : 0); // debounce bursts of edits
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [claude, today, sig]);

  const data = sum?.date === today ? sum.data : null;
  const byId = (id: string) => S.tasks.find((t) => t.id === id);

  return (
    <section className="today-board">
      <div className="stats">
        <div className={`stat ${overdue ? "danger" : ""}`}><span className="stat-label">Overdue</span><span className="stat-value">{overdue}</span></div>
        <div className="stat"><span className="stat-label">Due today</span><span className="stat-value">{dueToday}</span></div>
        <div className="stat"><span className="stat-label">Open P1</span><span className="stat-value">{p1}</span></div>
        <div className={`stat ${doneToday ? "ok" : ""}`}><span className="stat-label">Done today</span><span className="stat-value">{doneToday}</span></div>
      </div>

      <DayCapacity L={load} today={today} open={open} title="Today's capacity" />

      {claude && (
        <div className="card ai-card" aria-busy={busy}>
          <header>
            <h3><Sparkles size={15} className="ai-icon" />Your day</h3>
            <button type="button" className="tbtn" onClick={run} disabled={busy} data-tip="Regenerate with Claude">
              <RefreshCw size={13} className={busy ? "spin" : ""} />{busy ? "Thinking…" : sum ? `Updated ${new Date(sum.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : "Summarize"}
            </button>
          </header>
          {err && <p className="ai-err">{err}</p>}
          {!data && !err && <p className="ai-muted">{busy ? "Claude is reading your tasks…" : "No summary yet."}</p>}
          {data && <>
            <p className="ai-headline">{data.headline}</p>
            {data.focus.length > 0 && <ol className="ai-focus">
              {data.focus.map((f) => {
                const t = byId(f.id);
                if (!t) return null;
                const p = S.projects.find((x) => x.id === t.projId);
                return (
                  <li key={f.id}>
                    <button type="button" className={`ai-task ${t.done ? "is-done" : ""}`} onClick={() => open(t.id)} onContextMenu={(e) => taskMenu(e, t)}>
                      <span className={`ai-pri pri-${t.pri}`}>P{t.pri}</span><span className="ai-title">{t.title}</span>
                      {p && <span className="ai-proj"><Dot color={p.color} />{p.name}</span>}
                    </button>
                    <span className="ai-why">{f.why}</span>
                  </li>
                );
              })}
            </ol>}
            {data.notes.length > 0 && <ul className="ai-notes">{data.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
          </>}
        </div>
      )}
    </section>
  );
}
