"use client";
// The AI usage tab on the Analytics page: model calls, tokens and cost (from the usage log, lib/aiUsageStore.ts, plus
// Claude Code development sessions, lib/devUsage.ts), and what AI did to your tasks. Same pieces as the Analytics tab
// (Stat, HBars, Columns styling). Filters (call types to ignore, models, status) apply to every call number and persist.
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, ChevronDown, Bot, Coins, Cpu, RotateCcw, Search, Sparkles } from "lucide-react";
import type { AiUsage } from "@/lib/aiUsage";
import { HBars, Stat, short } from "./Analytics";

const RANGES = [[7, "7 days"], [30, "30 days"], [90, "90 days"]] as const;
const PERIODS = [["d7", "7 days"], ["d30", "30 days"], ["all", "All time"]] as const;

/** Token kinds, in stack order (bottom first). Colors: --tok-* in globals.css (validated categorical slots 1-4). */
const KINDS = [
  { key: "input", label: "Input", color: "var(--tok-input)" },
  { key: "output", label: "Output", color: "var(--tok-output)" },
  { key: "cache_read", label: "Cache read", color: "var(--tok-cache-read)" },
  { key: "cache_write", label: "Cache write", color: "var(--tok-cache-write)" },
] as const;
type Kind = (typeof KINDS)[number]["key"];

/** Model colors follow the model, never its rank (--model-* in globals.css; validated). Anything else is gray. */
const MODEL_COLOR: [RegExp, string][] = [[/opus/, "var(--model-opus)"], [/sonnet/, "var(--model-sonnet)"], [/haiku/, "var(--model-haiku)"]];
const modelColor = (m: string) => MODEL_COLOR.find(([re]) => re.test(m))?.[1] ?? "var(--p4)";
const MODEL_ORDER = (m: string) => { const i = MODEL_COLOR.findIndex(([re]) => re.test(m)); return i < 0 ? 9 : i; };

export const FEATURES: Record<string, string> = {
  "claude-code": "Claude Code (development)", "benbot-chat": "benbot chat", "benbot-code": "benbot code changes", "claude-triage": "Claude quick add",
  "today-summary": "Today summary", "daily-sync": "Daily sync", "slack-sync": "Slack sync", "ce-import": "CE ticket import",
  "gmail-sync": "Gmail → ghost tasks", "gcal-sync": "Calendar sync", "notes-sync": "Notes sync", "notes-inbox": "Notes inbox", "docs-read": "Doc reads",
  "link-titles": "Link titles", structured: "Other",
};
const featureLabel = (f: string) => FEATURES[f] ?? f;
const modelLabel = (m: string) => m.replace(/^claude-/, "").replace(/-(\d+)-(\d+)$/, " $1.$2").replace(/^./, (c) => c.toUpperCase());

export const fmtTokens = (n: number) => n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}k` : String(Math.round(n));
export const fmtCost = (n: number) => n === 0 ? "$0" : n < 0.01 ? "<$0.01" : n < 100 ? `$${n.toFixed(2)}` : `$${Math.round(n).toLocaleString()}`;
const fmtPct = (n: number | null) => (n === null ? "—" : `${Math.round(n * 100)}%`);
const fmtWhen = (ts: number) => new Date(ts).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const fmtDur = (ms: number) => ms >= 3_600_000 ? `${(ms / 3_600_000).toFixed(1)}h` : ms >= 60_000 ? `${Math.round(ms / 60_000)}m` : `${Math.max(1, Math.round(ms / 1000))}s`;

// ---------- filters (persisted) ----------

type Filter = { days: number; ignore: string[]; models: string[]; status: "" | "ok" | "failed" };
const DEFAULT_FILTER: Filter = { days: 30, ignore: [], models: [], status: "" };
const FILTER_KEY = "tasks-ai-usage-filter";
const query = (f: Filter) => new URLSearchParams({
  days: String(f.days), ...(f.ignore.length && { ignore: f.ignore.join(",") }), ...(f.models.length && { models: f.models.join(",") }), ...(f.status && { status: f.status }),
}).toString();

function FilterBar({ f, set, u }: { f: Filter; set: (f: Filter) => void; u: AiUsage | null }) {
  const features = u?.available.features ?? [], models = u?.available.models ?? [];
  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const dirty = f.ignore.length || f.models.length || f.status;
  const dev = features.some((x) => x.id === "claude-code");
  return (
    <div className="usage-filters">
      <div className="usage-filter-row">
        <div className="seg" role="tablist" aria-label="Time range">
          {RANGES.map(([d, l]) => <button key={d} type="button" role="tab" aria-selected={f.days === d} className={f.days === d ? "is-on" : ""} onClick={() => set({ ...f, days: d })}>{l}</button>)}
        </div>
        <div className="seg" role="tablist" aria-label="Status">
          {([["", "All calls"], ["ok", "Succeeded"], ["failed", "Failed"]] as const).map(([k, l]) => (
            <button key={k} type="button" role="tab" aria-selected={f.status === k} className={f.status === k ? "is-on" : ""} onClick={() => set({ ...f, status: k })}>{l}</button>
          ))}
        </div>
        {dev && (
          <div className="seg" role="tablist" aria-label="Source">
            {([["all", "App + development"], ["app", "App only"], ["dev", "Development only"]] as const).map(([k, l]) => {
              const on = k === "all" ? !f.ignore.length : k === "app" ? f.ignore.length === 1 && f.ignore[0] === "claude-code"
                : features.every((x) => x.id === "claude-code" || f.ignore.includes(x.id)) && !f.ignore.includes("claude-code");
              const pick = () => set({ ...f, ignore: k === "all" ? [] : k === "app" ? ["claude-code"] : features.map((x) => x.id).filter((x) => x !== "claude-code") });
              return <button key={k} type="button" role="tab" aria-selected={on} className={on ? "is-on" : ""} onClick={pick}>{l}</button>;
            })}
          </div>
        )}
        {!!features.length && (
          <Pop label="Call types" count={f.ignore.length ? `${features.length - f.ignore.filter((id) => features.some((x) => x.id === id)).length} of ${features.length}` : "all"} filtered={!!f.ignore.length}>
            {features.map((x) => {
              const off = f.ignore.includes(x.id);
              return (
                <button key={x.id} type="button" className={`usage-chip ${off ? "is-off" : ""}`} aria-pressed={!off}
                  data-tip={off ? "Ignored: click to count it" : "Click to ignore this call type"} onClick={() => set({ ...f, ignore: toggle(f.ignore, x.id) })}>
                  {featureLabel(x.id)}<b>{x.calls.toLocaleString()}</b>
                </button>
              );
            })}
            {f.ignore.length > 0 && <button type="button" className="usage-link" onClick={() => set({ ...f, ignore: [] })}>Count all</button>}
          </Pop>
        )}
        {models.length > 1 && (
          <Pop label="Models" count={f.models.length ? `${f.models.length} of ${models.length}` : "all"} filtered={!!f.models.length}>
            {models.map((x) => {
              const on = !f.models.length || f.models.includes(x.id);
              // Like call types: all on by default, click to ignore one. (The filter itself is a list of models to keep.)
              const flip = () => {
                const kept = models.map((m) => m.id).filter((id) => (id === x.id ? !on : !f.models.length || f.models.includes(id)));
                if (!kept.length) return; // keep at least one model
                set({ ...f, models: kept.length === models.length ? [] : kept });
              };
              return (
                <button key={x.id} type="button" className={`usage-chip ${on ? "" : "is-off"}`} aria-pressed={on}
                  data-tip={on ? "Click to ignore this model" : "Ignored: click to count it"} onClick={flip}>
                  <i style={{ background: modelColor(x.id) }} />{modelLabel(x.id)}<b>{x.calls.toLocaleString()}</b>
                </button>
              );
            })}
            {!!f.models.length && <button type="button" className="usage-link" onClick={() => set({ ...f, models: [] })}>Count all</button>}
          </Pop>
        )}
        {dirty ? <button type="button" className="usage-link" onClick={() => set({ ...f, ignore: [], models: [], status: "" })}><RotateCcw size={12} />Reset filters</button> : null}
      </div>
    </div>
  );
}

/** A filter button that opens a panel of chips below it; closes on outside click or Esc. */
function Pop({ label, count, filtered, children }: { label: string; count: string; filtered?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", down); document.removeEventListener("keydown", key); };
  }, [open]);
  return (
    <div className="usage-pop" ref={ref}>
      <button type="button" className={`usage-pop-btn ${filtered ? "is-filtered" : ""}`} aria-expanded={open} aria-haspopup="true" onClick={() => setOpen((o) => !o)}>
        {label}<b>{count}</b><ChevronDown size={12} />
      </button>
      {open && <div className="usage-pop-panel" role="group" aria-label={label}>{children}</div>}
    </div>
  );
}

// ---------- sortable table ----------

type Col<R> = { key: string; label: string; value: (r: R) => number | string; render?: (r: R) => ReactNode; num?: boolean; tip?: (r: R) => string | undefined };

function SortTable<R>({ rows, cols, initial, rowKey, rowClass, limit }: {
  rows: R[]; cols: Col<R>[]; initial: { key: string; dir: "asc" | "desc" }; rowKey: (r: R) => string; rowClass?: (r: R) => string; limit?: number;
}) {
  const [sort, setSort] = useState(initial);
  const [shown, setShown] = useState(limit ?? Infinity);
  const col = cols.find((c) => c.key === sort.key) ?? cols[0];
  const sorted = useMemo(() => [...rows].sort((a, b) => {
    const x = col.value(a), y = col.value(b);
    const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
    return sort.dir === "asc" ? c : -c;
  }), [rows, col, sort.dir]);
  if (!rows.length) return <p className="muted small">Nothing matches these filters.</p>;
  const click = (c: Col<R>) => setSort((s) => (s.key === c.key ? { key: c.key, dir: s.dir === "asc" ? "desc" : "asc" } : { key: c.key, dir: c.num ? "desc" : "asc" }));
  return (
    <>
      <table className="usage-table">
        <thead><tr>{cols.map((c) => (
          <th key={c.key} className={c.num ? "num" : ""} aria-sort={sort.key === c.key ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
            <button type="button" onClick={() => click(c)}>{c.label}{sort.key === c.key && (sort.dir === "asc" ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}</button>
          </th>
        ))}</tr></thead>
        <tbody>{sorted.slice(0, shown).map((r) => (
          <tr key={rowKey(r)} className={rowClass?.(r)}>{cols.map((c) => <td key={c.key} className={c.num ? "num" : ""} data-tip={c.tip?.(r)}>{c.render ? c.render(r) : c.value(r)}</td>)}</tr>
        ))}</tbody>
      </table>
      {sorted.length > shown && (
        <button type="button" className="usage-link usage-more" onClick={() => setShown((n) => n + (limit ?? 50))}>Show {Math.min(limit ?? 50, sorted.length - shown)} more of {sorted.length - shown}</button>
      )}
    </>
  );
}

// ---------- charts ----------

type Day = AiUsage["token_usage"]["daily"][number];

/** Stacked daily columns, one segment per token kind, with a hover tooltip listing every kind. */
function StackedColumns({ data }: { data: Day[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const total = (d: Day) => KINDS.reduce((n, k) => n + d[k.key as Kind], 0);
  const max = Math.max(1, ...data.map(total));
  const h = hover === null ? null : data[hover];
  return (
    <div className="cols stacked" onMouseLeave={() => setHover(null)}>
      <div className="cols-plot">
        {[max / 2, max].map((v) => <div key={v} className="cols-grid" style={{ bottom: `${(v / max) * 100}%` }}><span>{fmtTokens(v)}</span></div>)}
        {data.map((d, i) => (
          <div key={d.date} className={`col ${hover === i ? "is-hover" : ""}`} onMouseEnter={() => setHover(i)}>
            <span className="col-stack" style={{ height: `${(total(d) / max) * 100}%` }}>
              {KINDS.map((k) => d[k.key as Kind] > 0 && <span key={k.key} className="col-seg" style={{ flexGrow: d[k.key as Kind], background: k.color }} />)}
            </span>
          </div>
        ))}
        {h && (
          <div className="tip tip-rows" style={{ left: `${((hover! + 0.5) / data.length) * 100}%` }}>
            <strong>{short(h.date)}</strong> · {fmtTokens(total(h))} tokens · {fmtCost(h.cost_usd)}
            {[...KINDS].reverse().map((k) => <span key={k.key} className="tip-row"><i style={{ background: k.color }} />{k.label}<b>{fmtTokens(h[k.key as Kind])}</b></span>)}
          </div>
        )}
      </div>
      <div className="cols-axis"><span>{short(data[0].date)}</span><span>{short(data[data.length - 1].date)}</span></div>
      <div className="legend">{KINDS.map((k) => <span key={k.key}><i style={{ background: k.color }} />{k.label}</span>)}</div>
    </div>
  );
}

type FM = AiUsage["model_usage"]["by_feature_model"][number];

/** Calls by feature, each bar split by model (2px gaps between segments); hover a segment for its numbers. */
function FeatureModelBars({ rows, metric, ignore }: { rows: FM[]; metric: "calls" | "cost_usd"; ignore: (feature: string) => void }) {
  const [tip, setTip] = useState<{ f: string; m: string } | null>(null);
  const val = (x: { calls: number; cost_usd: number }) => (metric === "calls" ? x.calls : x.cost_usd);
  const fmt = (n: number) => (metric === "calls" ? n.toLocaleString() : fmtCost(n));
  const max = Math.max(...rows.map(val), metric === "calls" ? 1 : 0.01);
  const models = [...new Set(rows.flatMap((r) => r.models.map((m) => m.model)))].sort((a, b) => MODEL_ORDER(a) - MODEL_ORDER(b));
  if (!rows.length) return <p className="muted small">Nothing matches these filters.</p>;
  return (
    <div className="fm-bars">
      {[...rows].sort((a, b) => val(b) - val(a)).map((r) => (
        <div className="fm-bar" key={r.feature}>
          <button type="button" className="hbar-label usage-link" data-tip="Ignore this call type" onClick={() => ignore(r.feature)}>{featureLabel(r.feature)}</button>
          <span className="fm-track">
            <span className="fm-fill" style={{ width: `${(val(r) / max) * 100}%` }}>
              {[...r.models].sort((a, b) => MODEL_ORDER(a.model) - MODEL_ORDER(b.model)).filter((m) => val(m) > 0).map((m) => (
                <span key={m.model} className="fm-seg" style={{ flexGrow: val(m), background: modelColor(m.model) }}
                  onMouseEnter={() => setTip({ f: r.feature, m: m.model })} onMouseLeave={() => setTip(null)}>
                  {tip?.f === r.feature && tip.m === m.model && (
                    <span className="tip fm-tip"><strong>{modelLabel(m.model)}</strong> · {m.calls.toLocaleString()} calls · {fmtTokens(m.total_tokens)} tokens · {fmtCost(m.cost_usd)}</span>
                  )}
                </span>
              ))}
            </span>
          </span>
          <span className="hbar-val">{fmt(val(r))}</span>
        </div>
      ))}
      <div className="legend">{models.map((m) => <span key={m}><i style={{ background: modelColor(m) }} />{modelLabel(m)}</span>)}</div>
    </div>
  );
}

const ACTION_LABEL: Record<string, string> = { created: "Created", completed: "Completed", rescheduled: "Rescheduled", sized: "Sized", updated: "Edited", deleted: "Deleted" };
const ACTION_COLOR: Record<string, string> = { created: "var(--accent)", completed: "var(--ok)", rescheduled: "var(--p2)", sized: "var(--accent-2)", updated: "var(--p4)", deleted: "var(--danger)" };

type Run = AiUsage["token_usage"]["runs"][number];
const runCols: Col<Run>[] = [
  { key: "ts", label: "When", value: (r) => r.ts, render: (r) => fmtWhen(r.ts), num: true },
  { key: "feature", label: "Feature", value: (r) => featureLabel(r.feature), render: (r) => <>{featureLabel(r.feature)}{!r.ok && <span className="danger" data-tip={r.error}> · failed</span>}</> },
  { key: "model", label: "Model", value: (r) => r.model, render: (r) => <><i className="dot" style={{ background: modelColor(r.model) }} />{modelLabel(r.model)}{r.models.length > 1 && <span className="muted"> +{r.models.length - 1}</span>}</> },
  { key: "calls", label: "Calls", value: (r) => r.calls, render: (r) => r.calls.toLocaleString(), num: true },
  { key: "tokens", label: "Tokens", value: (r) => r.tokens, render: (r) => fmtTokens(r.tokens), num: true,
    tip: (r) => `${fmtTokens(r.input_tokens)} in · ${fmtTokens(r.output_tokens)} out · ${fmtTokens(r.cache_read_tokens)} cache read · ${fmtTokens(r.cache_write_tokens)} cache write` },
  { key: "output", label: "Output", value: (r) => r.output_tokens, render: (r) => fmtTokens(r.output_tokens), num: true },
  { key: "cost", label: "Est. cost", value: (r) => r.cost_usd, render: (r) => fmtCost(r.cost_usd), num: true },
  { key: "dur", label: "Time", value: (r) => r.duration_ms, render: (r) => fmtDur(r.duration_ms), num: true },
  { key: "touched", label: "Tasks", value: (r) => r.touched, num: true },
];

export default function AiUsageTab() {
  const [f, setF] = useState<Filter>(DEFAULT_FILTER);
  const [period, setPeriod] = useState<"d7" | "d30" | "all">("d30");
  const [metric, setMetric] = useState<"calls" | "cost_usd">("calls");
  const [q, setQ] = useState("");
  const [u, setU] = useState<AiUsage | null>(null);
  const [error, setError] = useState("");

  useEffect(() => { try { const s = JSON.parse(localStorage.getItem(FILTER_KEY) ?? "null"); if (s) setF({ ...DEFAULT_FILTER, ...s }); } catch {} }, []);
  const set = (next: Filter) => { setF(next); try { localStorage.setItem(FILTER_KEY, JSON.stringify(next)); } catch {} };
  const qs = query(f);

  useEffect(() => {
    let live = true;
    const get = () => fetch(`/api/ai-usage?${qs}`, { cache: "no-store" })
      .then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.error || "Couldn't load AI usage"); return j as AiUsage; })
      .then((j) => { if (live) { setU(j); setError(""); } }, (e) => { if (live) setError((e as Error).message); });
    get();
    const iv = setInterval(get, 30_000); // new calls land while you watch
    return () => { live = false; clearInterval(iv); };
  }, [qs]);

  const runs = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (u?.token_usage.runs ?? []).filter((r) => words.every((w) => `${featureLabel(r.feature)} ${r.feature} ${r.model} ${r.models.join(" ")} ${r.error ?? ""} ${r.ok ? "" : "failed"} ${r.client ?? ""}`.toLowerCase().includes(w)));
  }, [u, q]);

  if (error && !u) return <p className="muted">{error}</p>;
  if (!u) return <p className="muted">Loading AI usage…</p>;
  const t = u.token_usage.totals, tu = u.task_usage;
  const aiShare = tu.tasks.ai + tu.tasks.manual ? tu.tasks.ai / (tu.tasks.ai + tu.tasks.manual) : null;
  const ignore = (feature: string) => set({ ...f, ignore: [...new Set([...f.ignore, feature])] });
  type ModelRow = AiUsage["model_usage"]["all"][number];
  type FeatRow = AiUsage["model_usage"]["by_feature"][number];
  type FMRow = { feature: string; model: string; calls: number; total_tokens: number; cost_usd: number };

  return (
    <div className="analytics ai-usage">
      <FilterBar f={f} set={set} u={u} />

      <div className="stats">
        <Stat label={`Model calls · ${u.days} days`} value={t.calls.toLocaleString()} sub={<span><Cpu size={13} />{u.model_usage.by_feature.length} call types</span>} />
        <Stat label="Tokens" value={fmtTokens(t.total_tokens)} sub={`${fmtTokens(t.input_tokens)} in · ${fmtTokens(t.output_tokens)} out · ${fmtTokens(t.cache_read_tokens)} cache read`} />
        <Stat label="Estimated cost" value={fmtCost(t.cost_usd)} sub={<span data-tip="Tokens × list prices (lib/aiPricing.ts). On a Claude subscription this isn't what you're billed."><Coins size={13} />at list prices</span>} />
        <Stat label="Failed calls" value={t.errors} tone={t.errors ? "danger" : "ok"}
          sub={t.errors ? <button type="button" className="usage-link" onClick={() => set({ ...f, status: "failed" })}><AlertTriangle size={13} />show them</button> : "none"} />
      </div>

      <h2 className="section-title">Model usage</h2>
      <section className="card">
        <header>
          <h3>Calls and tokens by model</h3>
          <div className="seg" role="tablist" aria-label="Period">
            {PERIODS.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={period === k} className={period === k ? "is-on" : ""} onClick={() => setPeriod(k)}>{l}</button>)}
          </div>
        </header>
        <SortTable<ModelRow> rows={u.model_usage[period]} rowKey={(r) => r.model} initial={{ key: "cost", dir: "desc" }} cols={[
          { key: "model", label: "Model", value: (r) => r.model, render: (r) => <><i className="dot" style={{ background: modelColor(r.model) }} />{modelLabel(r.model)}</> },
          { key: "calls", label: "Calls", value: (r) => r.calls, render: (r) => <>{r.calls.toLocaleString()}{r.errors ? <span className="danger"> · {r.errors} failed</span> : null}</>, num: true },
          { key: "in", label: "Input", value: (r) => r.input_tokens, render: (r) => fmtTokens(r.input_tokens), num: true },
          { key: "out", label: "Output", value: (r) => r.output_tokens, render: (r) => fmtTokens(r.output_tokens), num: true },
          { key: "cr", label: "Cache read", value: (r) => r.cache_read_tokens, render: (r) => fmtTokens(r.cache_read_tokens), num: true },
          { key: "cw", label: "Cache write", value: (r) => r.cache_write_tokens, render: (r) => fmtTokens(r.cache_write_tokens), num: true },
          { key: "cost", label: "Est. cost", value: (r) => r.cost_usd, render: (r) => fmtCost(r.cost_usd), num: true },
        ]} />
      </section>
      <section className="card">
        <header>
          <h3>Calls by feature, by model</h3>
          <div className="seg" role="tablist" aria-label="Measure">
            {([["calls", "Calls"], ["cost_usd", "Est. cost"]] as const).map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={metric === k} className={metric === k ? "is-on" : ""} onClick={() => setMetric(k)}>{l}</button>)}
          </div>
        </header>
        <FeatureModelBars rows={u.model_usage.by_feature_model} metric={metric} ignore={ignore} />
        <details className="data-table">
          <summary>Show data</summary>
          <SortTable<FMRow> rows={u.model_usage.by_feature_model.flatMap((x) => x.models.map((m) => ({ feature: x.feature, model: m.model, calls: m.calls, total_tokens: m.total_tokens, cost_usd: m.cost_usd })))}
            rowKey={(r) => r.feature + r.model} initial={{ key: "calls", dir: "desc" }} cols={[
              { key: "feature", label: "Feature", value: (r) => featureLabel(r.feature) },
              { key: "model", label: "Model", value: (r) => modelLabel(r.model) },
              { key: "calls", label: "Calls", value: (r) => r.calls, render: (r) => r.calls.toLocaleString(), num: true },
              { key: "tokens", label: "Tokens", value: (r) => r.total_tokens, render: (r) => fmtTokens(r.total_tokens), num: true },
              { key: "cost", label: "Est. cost", value: (r) => r.cost_usd, render: (r) => fmtCost(r.cost_usd), num: true },
            ]} />
        </details>
      </section>

      <h2 className="section-title">Token usage</h2>
      <section className="card">
        <header><h3>Tokens per day</h3><span className="muted">Last {u.days} days · {fmtTokens(t.total_tokens)} total</span></header>
        <StackedColumns data={u.token_usage.daily} />
        <details className="data-table">
          <summary>Show data</summary>
          <table>
            <thead><tr><td>Day</td>{KINDS.map((k) => <td key={k.key}>{k.label}</td>)}<td>Cost</td></tr></thead>
            <tbody>{u.token_usage.daily.filter((d) => d.input + d.output + d.cache_read + d.cache_write).map((d) => (
              <tr key={d.date}><td>{short(d.date)}</td>{KINDS.map((k) => <td key={k.key}>{fmtTokens(d[k.key as Kind])}</td>)}<td>{fmtCost(d.cost_usd)}</td></tr>
            ))}</tbody>
          </table>
        </details>
      </section>
      <div className="card-row">
        <section className="card">
          <header><h3>Estimated cost by model</h3></header>
          <HBars fmt={fmtCost} rows={u.token_usage.cost_by_model.map((m) => ({ key: m.model, label: modelLabel(m.model), count: m.cost_usd, color: modelColor(m.model) }))} />
        </section>
        <section className="card">
          <header><h3>Totals by feature</h3></header>
          <SortTable<FeatRow> rows={u.model_usage.by_feature} rowKey={(r) => r.feature} initial={{ key: "cost", dir: "desc" }} cols={[
            { key: "feature", label: "Feature", value: (r) => featureLabel(r.feature) },
            { key: "calls", label: "Calls", value: (r) => r.calls, render: (r) => r.calls.toLocaleString(), num: true },
            { key: "tokens", label: "Tokens", value: (r) => r.total_tokens, render: (r) => fmtTokens(r.total_tokens), num: true },
            { key: "cost", label: "Est. cost", value: (r) => r.cost_usd, render: (r) => fmtCost(r.cost_usd), num: true },
          ]} />
        </section>
      </div>
      <section className="card">
        <header><h3>Most expensive runs</h3><span className="muted">Top 10 · last {u.days} days</span></header>
        <SortTable<Run> rows={u.token_usage.top_runs} rowKey={(r) => r.id} initial={{ key: "cost", dir: "desc" }} rowClass={(r) => (r.ok ? "" : "is-failed")} cols={runCols} />
      </section>
      <section className="card">
        <header>
          <h3>All runs</h3>
          <label className="usage-search"><Search size={13} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter: feature, model, error…" aria-label="Filter runs" /></label>
        </header>
        <p className="muted small usage-note">{runs.length.toLocaleString()} of {u.token_usage.runs.length.toLocaleString()} runs{u.token_usage.runs.length >= 1000 ? " (newest 1,000)" : ""}.
          Claude Code development is one run per session per day. Click a column to sort.</p>
        <SortTable<Run> rows={runs} rowKey={(r) => r.id} initial={{ key: "ts", dir: "desc" }} rowClass={(r) => (r.ok ? "" : "is-failed")} cols={runCols} limit={50} />
      </section>

      <h2 className="section-title">Task usage</h2>
      <div className="stats">
        <Stat label="Tasks created by AI" value={tu.tasks.ai} sub={<span><Sparkles size={13} />{fmtPct(aiShare)} of new tasks</span>} />
        <Stat label="Tasks created by hand" value={tu.tasks.manual} sub={`${tu.tasks.synced} more from calendar sync and rules`} />
        <Stat label="Tickets imported by AI" value={tu.tickets.ai} sub={`${tu.tickets.manual} added by hand`} />
        <Stat label="Ghost tasks proposed" value={tu.ghost_by_source.reduce((n, g) => n + g.proposed, 0)} sub={`${tu.ghost_by_source.reduce((n, g) => n + g.pending, 0)} waiting for you`} />
      </div>
      <div className="card-row">
        <section className="card">
          <header><h3>New tasks by origin</h3><span className="muted">Last {u.days} days</span></header>
          <HBars noun="tasks" rows={tu.tasks.by_origin.map((o) => ({ key: o.origin, label: o.label, count: o.count, color: o.ai ? "var(--accent-2)" : "var(--p4)" }))} />
        </section>
        <section className="card">
          <header><h3>Ghost-task acceptance</h3><span className="muted">Accepted ÷ decided</span></header>
          <SortTable<AiUsage["task_usage"]["ghost_by_source"][number]> rows={tu.ghost_by_source} rowKey={(g) => g.source} initial={{ key: "proposed", dir: "desc" }} cols={[
            { key: "label", label: "Source", value: (g) => g.label },
            { key: "proposed", label: "Proposed", value: (g) => g.proposed, num: true },
            { key: "accepted", label: "Accepted", value: (g) => g.accepted, num: true },
            { key: "declined", label: "Declined", value: (g) => g.declined, num: true },
            { key: "pending", label: "Waiting", value: (g) => g.pending, num: true },
            { key: "rate", label: "Acceptance", value: (g) => g.acceptance_rate ?? -1, render: (g) => <b>{fmtPct(g.acceptance_rate)}</b>, num: true },
          ]} />
        </section>
      </div>
      <section className="card">
        <header><h3><Bot size={14} /> benbot actions on tasks</h3><span className="muted">From its tool calls · last {u.days} days</span></header>
        <HBars noun="tasks" rows={tu.benbot_actions.filter((a) => a.count).map((a) => ({ key: a.action, label: ACTION_LABEL[a.action], count: a.count, color: ACTION_COLOR[a.action] }))} />
      </section>
      {u.code_changes.count > 0 && (
        <section className="card">
          <header><h3>benbot code changes</h3><span className="muted">{u.code_changes.approved} applied · {u.code_changes.rejected} rejected · {u.code_changes.reverted} reverted</span></header>
          <ul className="code-log">
            {u.code_changes.recent.map((c, i) => (
              <li key={i} style={{ "--ac": c.approval === "approved" ? "var(--ok)" : c.approval === "rejected" ? "var(--danger)" : "var(--p4)" } as CSSProperties}>
                <span className="muted">{fmtWhen(c.ts)}</span><b>{c.approval}</b><code>{(c.files ?? []).join(", ") || c.note}</code>
                {(c.added || c.removed) ? <span className="muted">+{c.added} −{c.removed}</span> : null}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
