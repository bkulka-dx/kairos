"use client";
// Effort (LOE) and capacity UI: the size chip on rows, the size picker, the per-day load meter (group headers, calendar
// cells) and the day capacity card (Today, Day calendar). The math is in lib/capacity.ts.
import { type CSSProperties } from "react";
import { CircleAlert, Gauge, Scissors, Sparkles } from "lucide-react";
import { ctxItem, useAsk } from "./ask";
import { fmtMin, type DayLoad, type Index, needsBreakdown } from "@/lib/capacity";
import { LOE, LOE_SIZES, dateLabel, taskRef, type Loe, type Task } from "@/lib/model";

const tipOf = (l: Loe) => `Effort ${LOE[l].label} · ${LOE[l].range}`;

/** The size on a task row or chip. Epics that still need breaking down show a warning. Nothing for unsized tasks. */
export function LoeChip({ t, ix, className = "" }: { t: Task; ix: Index; className?: string }) {
  if (!t.loe || t.meeting) return null;
  const split = needsBreakdown(t, ix);
  return (
    <span className={`meta loe loe-${t.loe} ${split ? "is-warn" : ""} ${className}`}
      data-tip={split ? "Epic: break it into subtasks of XL or smaller (L and M are ideal)" : tipOf(t.loe)}>
      {split && <Scissors size={11} />}{LOE[t.loe].label}
    </span>
  );
}

/** XS S M L XL Epic, as a segmented control. Clicking the current size clears it. */
export function LoePicker({ value, onChange, label = "Effort" }: { value?: Loe | null; onChange: (l: Loe | null) => void; label?: string }) {
  return (
    <div className="seg loe-seg" role="radiogroup" aria-label={label}>
      {LOE_SIZES.map((l) => (
        <button key={l} type="button" role="radio" aria-checked={value === l} className={`loe-${l} ${value === l ? "is-on" : ""}`}
          data-tip={value === l ? `${tipOf(l)} · click again to clear` : tipOf(l)} onClick={() => onChange(value === l ? null : l)}>
          {LOE[l].label}
        </button>
      ))}
    </div>
  );
}

/** Booked against capacity as a tiny bar plus "5h / 8h". `tone`: over capacity turns red, nearly full amber. */
export function LoadMeter({ L, today, label = true }: { L: DayLoad; today: string; label?: boolean }) {
  if (!L.booked && !L.unsized.length) return null;
  const pct = (n: number) => `${Math.min(100, (n / Math.max(L.capacity, 1)) * 100)}%`;
  const tone = L.over ? "is-over" : L.booked >= L.capacity * 0.85 ? "is-full" : "";
  const parts = [
    L.meetings && `${fmtMin(L.meetings)} meetings`, L.todo && `${fmtMin(L.todo)} to-dos`,
    L.overdue && `${fmtMin(L.overdue)} overdue`, L.done && `${fmtMin(L.done)} done`,
  ].filter(Boolean).join(" + ");
  const tip = `${L.date === today ? "Today" : dateLabel(L.date)}: ${parts || "nothing sized"} = ${fmtMin(L.booked)} of ${fmtMin(L.capacity)}`
    + (L.over ? ` · over by ${fmtMin(L.over)}` : ` · ${fmtMin(L.free)} free`) + (L.unsized.length ? ` · ${L.unsized.length} not sized` : "");
  return (
    <span className={`load-meter ${tone}`} data-tip={tip} aria-label={tip}>
      <span className="load-bar" aria-hidden>
        <span className="seg-mtg" style={{ width: pct(L.meetings) }} />
        <span className="seg-todo" style={{ width: pct(L.todo + L.overdue + L.done) }} />
      </span>
      {label && <span className="load-text">{fmtMin(L.booked)}<small>/{fmtMin(L.capacity)}</small></span>}
      {label && L.unsized.length > 0 && <span className="load-unsized" aria-hidden>+{L.unsized.length}?</span>}
    </span>
  );
}

/**
 * A day's capacity: one bar split into meetings, done, overdue carried in and to-dos, against the workday; then what's
 * free or over, and what still needs sizing or breaking down (with a one-click ask to benbot).
 */
export function DayCapacity({ L, today, open, title }: { L: DayLoad; today: string; open: (id: string) => void; title?: string }) {
  const ask = useAsk();
  const isToday = L.date === today;
  const total = Math.max(L.capacity, L.booked, 1);
  const w = (n: number) => ({ width: `${(n / total) * 100}%` } as CSSProperties);
  const day = isToday ? "today" : dateLabel(L.date);
  const rows: [string, string, number][] = [
    ["mtg", "Meetings", L.meetings], ["done", "Done", L.done], ["overdue", "Overdue", L.overdue], ["todo", isToday ? "To do" : "Planned", L.todo],
  ];
  const sizeIt = () => ask?.(ctxItem.day(L.date, isToday ? "Today" : dateLabel(L.date)),
    `Estimate an effort size for each unsized to-do on ${day} and set them with size_tasks. Then tell me whether ${day} fits my capacity.`);
  const splitIt = (t: Task) => ask?.(ctxItem.task(t),
    "Break this Epic into subtasks of XL or smaller (ideally L and M), each with an effort size, and add them as subtasks.");
  return (
    <div className={`card capacity ${L.over ? "is-over" : ""}`}>
      <header>
        <h3><Gauge size={15} />{title ?? "Capacity"}</h3>
        <span className={`cap-status ${L.over ? "danger" : L.free ? "" : "warn"}`}>
          {fmtMin(L.booked)} of {fmtMin(L.capacity)} · {L.over ? `over by ${fmtMin(L.over)}` : L.free ? `${fmtMin(L.free)} free` : "full"}
        </span>
      </header>
      <div className="cap-bar" role="img" aria-label={rows.filter((r) => r[2]).map((r) => `${r[1]} ${fmtMin(r[2])}`).join(", ") || "Nothing booked"}>
        {rows.map(([k, , n]) => n > 0 && <span key={k} className={`cap-${k}`} style={w(n)} />)}
        {L.over > 0 && <span className="cap-line" style={{ left: `${(L.capacity / total) * 100}%` }} aria-hidden />}
      </div>
      <ul className="cap-legend">
        {rows.filter((r) => r[2] > 0).map(([k, label, n]) => <li key={k}><span className={`cap-key cap-${k}`} />{label} <strong>{fmtMin(n)}</strong></li>)}
        {!rows.some((r) => r[2] > 0) && <li className="muted">Nothing booked yet</li>}
      </ul>
      {(L.unsized.length > 0 || L.epics.length > 0) && (
        <div className="cap-notes">
          {L.unsized.length > 0 && (
            <p><CircleAlert size={13} />
              <span>{L.unsized.length} to-do{L.unsized.length > 1 ? "s aren't" : " isn't"} sized, so {day} may be busier than this:{" "}
                {L.unsized.slice(0, 4).map((t, i) => <span key={t.id}>{i > 0 && ", "}<button type="button" className="link-btn" onClick={() => open(t.id)}>{taskRef(t) || t.title}</button></span>)}
                {L.unsized.length > 4 && ` +${L.unsized.length - 4}`}</span>
              {ask && <button type="button" className="tbtn" onClick={sizeIt}><Sparkles size={13} />Size them</button>}
            </p>
          )}
          {L.epics.map((t) => (
            <p key={t.id}><Scissors size={13} />
              <span><button type="button" className="link-btn" onClick={() => open(t.id)}>{t.title}</button> is an Epic: break it into subtasks of XL or smaller.</span>
              {ask && <button type="button" className="tbtn" onClick={() => splitIt(t)}><Sparkles size={13} />Break it down</button>}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}
