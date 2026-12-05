"use client";
// A filter dropdown with a checklist: search the options, tick several, include or exclude them,
// and (for fields that hold several values) match any or all of them. Each option shows how many items it would give.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, Search } from "lucide-react";

export type MultiOption = { value: string; count?: number; label?: ReactNode; text?: string };

export function MultiSelect({ label, options, value, onChange, exclude, onExclude, matchAll, onMatchAll, icon }: {
  label: string; options: MultiOption[]; value: string[]; onChange: (v: string[]) => void;
  exclude?: boolean; onExclude?: (v: boolean) => void; // shows an Include/Exclude switch when given
  matchAll?: boolean; onMatchAll?: (v: boolean) => void; // shows an Any/All switch when given
  icon?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [cursor, setCursor] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) { setQ(""); return; }
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", down);
    requestAnimationFrame(() => input.current?.focus());
    return () => document.removeEventListener("mousedown", down);
  }, [open]);

  const sel = useMemo(() => new Set(value.map((v) => v.toLowerCase())), [value]);
  const isOn = (v: string) => sel.has(v.toLowerCase());
  const text = (o: MultiOption) => o.text ?? o.value;
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? options.filter((o) => text(o).toLowerCase().includes(s)) : options;
  }, [options, q]);
  useEffect(() => setCursor(0), [q]);

  const toggle = (v: string) => onChange(isOn(v) ? value.filter((x) => x.toLowerCase() !== v.toLowerCase()) : [...value, v]);
  const only = (v: string) => onChange([v]);
  const addShown = () => onChange([...value, ...shown.map((o) => o.value).filter((v) => !isOn(v))]);
  const dropShown = () => { const drop = new Set(shown.map((o) => o.value.toLowerCase())); onChange(value.filter((v) => !drop.has(v.toLowerCase()))); };

  const first = options.find((o) => isOn(o.value));
  const summary = !value.length ? null : value.length === 1 && first ? (first.label ?? text(first)) : `${value.length}`;
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); setOpen(false); }
    else if (e.key === "ArrowDown") { e.preventDefault(); setCursor((c) => Math.min(shown.length - 1, c + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setCursor((c) => Math.max(0, c - 1)); }
    else if (e.key === "Enter" && shown[cursor]) { e.preventDefault(); toggle(shown[cursor].value); }
  };

  return (
    <div className="ms" ref={ref} onKeyDown={onKey}>
      <button type="button" className={`ms-btn ${value.length ? "is-set" : ""} ${exclude && value.length ? "is-not" : ""}`} aria-expanded={open} aria-haspopup="listbox" onClick={() => setOpen(!open)}>
        {icon}<span className="ms-label">{label}</span>
        {summary != null && <span className="ms-sum">{exclude ? "not " : ""}{summary}</span>}
        <ChevronDown size={13} className="ms-chev" />
      </button>
      {open && (
        <div className="ms-panel" role="dialog" aria-label={`${label} filter`}>
          {options.length > 6 && (
            <label className="ms-search"><Search size={13} />
              <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Find ${label.toLowerCase()}…`} aria-label={`Find ${label}`} />
            </label>
          )}
          {(onExclude || onMatchAll) && (
            <div className="ms-modes">
              {onExclude && <span className="ms-seg" role="group" aria-label="Include or exclude">
                <button type="button" className={!exclude ? "is-on" : ""} onClick={() => onExclude(false)}>Include</button>
                <button type="button" className={exclude ? "is-on" : ""} onClick={() => onExclude(true)}>Exclude</button>
              </span>}
              {onMatchAll && <span className="ms-seg" role="group" aria-label="Match any or all" data-tip="Tickets can have several: match any selected, or require all of them">
                <button type="button" className={!matchAll ? "is-on" : ""} onClick={() => onMatchAll(false)}>Any</button>
                <button type="button" className={matchAll ? "is-on" : ""} onClick={() => onMatchAll(true)}>All</button>
              </span>}
            </div>
          )}
          <div className="ms-bulk">
            <button type="button" onClick={addShown} disabled={!shown.length}>{q ? "Select matches" : "Select all"}</button>
            <button type="button" onClick={q ? dropShown : () => onChange([])} disabled={!value.length}>{q ? "Clear matches" : "Clear"}</button>
            <span className="muted">{value.length ? `${value.length} selected` : `${options.length}`}</span>
          </div>
          <div className="ms-list" role="listbox" aria-multiselectable="true">
            {shown.map((o, i) => {
              const on = isOn(o.value);
              return (
                <div key={o.value} role="option" aria-selected={on} className={`ms-opt ${on ? "is-on" : ""} ${i === cursor ? "is-cursor" : ""} ${o.count === 0 && !on ? "is-empty" : ""}`}
                  onMouseEnter={() => setCursor(i)} onClick={() => toggle(o.value)}>
                  <span className="ms-box">{on && <Check size={11} strokeWidth={3} />}</span>
                  <span className="ms-text">{o.label ?? text(o)}</span>
                  <button type="button" className="ms-only" onClick={(e) => { e.stopPropagation(); only(o.value); }}>Only</button>
                  {o.count != null && <span className="ms-count">{o.count}</span>}
                </div>
              );
            })}
            {!shown.length && <div className="ms-none muted">No matches</div>}
          </div>
        </div>
      )}
    </div>
  );
}

/** A compact single-choice dropdown that reads like the multi-selects ("Posted: Last 7 days"). */
export function ChoiceSelect<T extends string>({ label, options, value, onChange }: {
  label: string; options: [T, string][]; value?: T; onChange: (v: T | undefined) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", down); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", down); document.removeEventListener("keydown", key); };
  }, [open]);
  const cur = options.find(([k]) => k === value);
  return (
    <div className="ms" ref={ref}>
      <button type="button" className={`ms-btn ${cur ? "is-set" : ""}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="ms-label">{label}</span>{cur && <span className="ms-sum">{cur[1]}</span>}<ChevronDown size={13} className="ms-chev" />
      </button>
      {open && (
        <div className="ms-panel ms-panel-sm" role="listbox">
          <div className="ms-list">
            <div role="option" aria-selected={!cur} className={`ms-opt ${!cur ? "is-on" : ""}`} onClick={() => { onChange(undefined); setOpen(false); }}>
              <span className="ms-radio" /><span className="ms-text">Any</span></div>
            {options.map(([k, l]) => (
              <div key={k} role="option" aria-selected={k === value} className={`ms-opt ${k === value ? "is-on" : ""}`} onClick={() => { onChange(k); setOpen(false); }}>
                <span className="ms-radio" /><span className="ms-text">{l}</span></div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
