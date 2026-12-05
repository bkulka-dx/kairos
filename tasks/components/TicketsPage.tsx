"use client";
// The Tickets page: every CE ticket in the org, with Open Tickets and My Tickets up front, filters, sorting, and a sync button.
// Clicking a ticket opens it in the right pane.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ListFilter, ListTodo, MessageSquare, RefreshCw, Search, SearchX, Ticket as TicketIcon, X } from "lucide-react";
import { ChoiceSelect, MultiSelect, type MultiOption } from "./MultiSelect";
import { Tile } from "./ui";
import { useInspect, ticketSel } from "./inspect";
import { PhasePill } from "./Tickets";
import { TICKET_PHASES, TICKET_SOURCES, type State, type TicketPhase, type TicketSource } from "@/lib/model";
import {
  MULTI_VALUED, NONE, TICKET_ACTIVITY, TICKET_FACETS, TICKET_POSTED, TICKET_SORTS, TICKET_TABS, accountOf, activeFilterCount, age, filterTickets, normalizeFilter, posted, tabCount,
  ticketFacets, who, type TicketFacet, type TicketFilter, type TicketTab,
} from "@/lib/ticketView";

const KEY = "tasks-tickets-view-v2", OLD_KEY = "tasks-tickets-view-v1";
/** Shown in the toolbar; the rest sit behind "More filters". */
const PRIMARY: TicketFacet[] = ["phase", "segment", "type", "product", "tier", "assignee", "account"];
const NONE_LABEL: Partial<Record<TicketFacet, string>> = { assignee: "Nobody", product: "No product", tier: "No tier", type: "No type", segment: "No segment", requester: "Unknown", owner: "No AE/CSM" };
type Sync = { emoji?: string; running: boolean; progress?: string; lastError?: string; lastErrorAt?: string; time?: string; enabled?: boolean;
  last?: { at: string; open?: number; mine?: number; created: number; closed: number; tasks?: number; costUsd?: number } };

export default function TicketsPage({ S }: { S: State }) {
  const inspect = useInspect();
  const [f, setF] = useState<TicketFilter>({ tab: "mine", sort: "newest" });
  useEffect(() => { try { const v = JSON.parse(localStorage.getItem(KEY) || localStorage.getItem(OLD_KEY) || "null"); if (v) setF((x) => ({ ...x, ...normalizeFilter(v), tab: "mine", q: "" })); } catch {} }, []);
  const set = (p: Partial<TicketFilter>) => setF((x) => { const n = { ...x, ...p }; try { const { q: _q, tab: _t, ...keep } = n; localStorage.setItem(KEY, JSON.stringify(keep)); } catch {} return n; });

  const list = useMemo(() => filterTickets(S, f), [S, f]);
  const facets = useMemo(() => ticketFacets(S, f), [S, f]);
  const nOn = activeFilterCount(f);
  const filtersOn = !!(f.q || nOn);
  const [more, setMore] = useState(false);
  const moreOn = TICKET_FACETS.some(([k]) => !PRIMARY.includes(k) && f.sel?.[k]?.length) || !!(f.posted || f.activity || f.linked || f.replies || f.mine);
  const setSel = (k: TicketFacet, v: string[]) => set({ sel: { ...f.sel, [k]: v } });
  const clearAll = () => set({ q: "", sel: {}, not: {}, all: {}, posted: undefined, activity: undefined, linked: undefined, replies: undefined, mine: undefined });
  const [limit, setLimit] = useState(100);
  useEffect(() => setLimit(100), [f]);

  // Sync status + "Sync now".
  const [sync, setSync] = useState<Sync | null>(null);
  const emoji = sync?.emoji;
  const [msg, setMsg] = useState("");
  const refresh = () => fetch("/api/tickets").then((r) => r.json()).then(setSync).catch(() => {});
  useEffect(() => { refresh(); const iv = setInterval(refresh, 3000); return () => clearInterval(iv); }, []);
  const runSync = async () => {
    setMsg("");
    setSync((s) => s && { ...s, running: true, progress: "Starting…" });
    try {
      const r = await fetch("/api/tickets", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "start" }) });
      window.dispatchEvent(new Event("tasks:jobs")); // the nav's job indicator polls now
      if (!r.ok) setMsg((await r.json().catch(() => ({}))).error || `Couldn't start the sync (HTTP ${r.status}).`);
    } catch { setMsg("Couldn't reach the server."); }
    refresh();
  };
  // Show the outcome once a running sync finishes.
  const [wasRunning, setWasRunning] = useState(false);
  useEffect(() => {
    if (sync?.running) { setWasRunning(true); return; }
    if (!wasRunning || !sync) return;
    setWasRunning(false);
    const failed = sync.lastError && (!sync.last || (sync.lastErrorAt ?? "") > sync.last.at);
    setMsg(failed ? `Sync failed: ${sync.lastError}` : sync.last ? `Synced ✓ ${sync.last.open ?? "?"} open (${sync.last.mine ?? 0} mine) · ${sync.last.created} new · ${sync.last.closed} closed` : "");
  }, [sync, wasRunning]);
  const syncLine = !sync ? "" : sync.running ? sync.progress || "Syncing…"
    : sync.lastError && (!sync.last || (sync.lastErrorAt ?? "") > sync.last.at) ? `Last sync failed: ${sync.lastError}`
    : sync.last ? `Synced ${age(Date.parse(sync.last.at))} ago${sync.enabled === false ? "" : ` · daily at ${sync.time ?? "06:00"}`}` : "Not synced yet";

  const fmt = (k: TicketFacet, v: string): string =>
    v === NONE ? NONE_LABEL[k] ?? "None"
    : k === "phase" ? TICKET_PHASES[v as TicketPhase]?.label ?? v
    : k === "source" ? TICKET_SOURCES[v as TicketSource] ?? v
    : k === "assignee" ? (v === emoji ? "You" : who(v).replace(/\b\w/g, (c) => c.toUpperCase())) : v;
  const opts = (k: TicketFacet): MultiOption[] => facets[k].map((o) => ({
    value: o.value, count: o.count, text: fmt(k, o.value),
    label: k === "phase" && o.value !== NONE ? <><span className="ms-dot" style={{ background: TICKET_PHASES[o.value as TicketPhase]?.color }} />{fmt(k, o.value)}</>
      : o.value === NONE ? <em>{fmt(k, o.value)}</em> : undefined,
  }));
  const label = (k: TicketFacet) => TICKET_FACETS.find(([x]) => x === k)![1];
  const facet = (k: TicketFacet) => facets[k].length || f.sel?.[k]?.length ? (
    <MultiSelect key={k} label={label(k)} options={opts(k)} value={f.sel?.[k] ?? []} onChange={(v) => setSel(k, v)}
      exclude={!!f.not?.[k]} onExclude={(v) => set({ not: { ...f.not, [k]: v } })}
      {...(MULTI_VALUED.includes(k) && { matchAll: !!f.all?.[k], onMatchAll: (v: boolean) => set({ all: { ...f.all, [k]: v } }) })} />
  ) : null;

  // One removable chip per active filter.
  const chips: { key: string; text: ReactNode; drop: () => void }[] = [
    ...TICKET_FACETS.flatMap(([k, l]) => (f.sel?.[k] ?? []).map((v) => ({
      key: `${k}:${v}`, text: <><span className="muted">{l}{f.not?.[k] ? " is not" : ""}</span> {fmt(k, v)}</>,
      drop: () => setSel(k, (f.sel?.[k] ?? []).filter((x) => x !== v)),
    }))),
    ...(f.posted ? [{ key: "posted", text: <><span className="muted">Posted</span> {TICKET_POSTED.find(([k]) => k === f.posted)![1].toLowerCase()}</>, drop: () => set({ posted: undefined }) }] : []),
    ...(f.activity ? [{ key: "activity", text: TICKET_ACTIVITY.find(([k]) => k === f.activity)![1], drop: () => set({ activity: undefined }) }] : []),
    ...(f.linked ? [{ key: "linked", text: f.linked === "yes" ? "Has linked tasks" : "No linked tasks", drop: () => set({ linked: undefined }) }] : []),
    ...(f.replies ? [{ key: "replies", text: f.replies === "yes" ? "Has replies" : "No replies", drop: () => set({ replies: undefined }) }] : []),
    ...(f.mine ? [{ key: "mine", text: "Claimed by me", drop: () => set({ mine: undefined }) }] : []),
  ];

  return (
    <div className="tickets-page">
      <div className="tk-tabs" role="tablist">
        {TICKET_TABS.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={f.tab === k} className={`tk-tab ${f.tab === k ? "is-on" : ""} ${k === "open" || k === "mine" ? "is-primary" : ""}`}
            onClick={() => set({ tab: k as TicketTab })}>
            {label}<span className="count">{tabCount(S, k as TicketTab)}</span>
          </button>
        ))}
        <span className="tk-sync">
          <span className={`muted ${sync?.lastError && syncLine.startsWith("Last sync failed") ? "danger" : ""}`} title={sync?.lastError}>{msg || syncLine}</span>
          <button type="button" className="tbtn" disabled={!!sync?.running} onClick={runSync}><RefreshCw size={13} className={sync?.running ? "spin" : ""} />Sync now</button>
        </span>
      </div>

      <div className="toolbar tk-toolbar">
        <label className="search"><Search size={14} />
          <input value={f.q ?? ""} onChange={(e) => set({ q: e.target.value })} placeholder="Search tickets…" aria-label="Search tickets" /></label>
        {PRIMARY.map(facet)}
        <button type="button" className={`ms-btn ${more || moreOn ? "is-set" : ""}`} aria-expanded={more || moreOn} onClick={() => setMore(!more)}>
          <ListFilter size={13} /><span className="ms-label">More filters</span>
        </button>
        <select value={f.sort ?? "newest"} aria-label="Sort" className="tk-sort" onChange={(e) => set({ sort: e.target.value as TicketFilter["sort"] })}>
          {TICKET_SORTS.map(([k, label]) => <option key={k} value={k}>Sort: {label}</option>)}
        </select>
      </div>
      {(more || moreOn) && (
        <div className="toolbar tk-toolbar tk-more-filters">
          {TICKET_FACETS.filter(([k]) => !PRIMARY.includes(k)).map(([k]) => facet(k))}
          <ChoiceSelect label="Posted" options={TICKET_POSTED} value={f.posted} onChange={(v) => set({ posted: v })} />
          <ChoiceSelect label="Activity" options={TICKET_ACTIVITY} value={f.activity} onChange={(v) => set({ activity: v })} />
          <ChoiceSelect label="Linked tasks" options={[["yes", "Has linked tasks"], ["no", "No linked tasks"]]} value={f.linked} onChange={(v) => set({ linked: v })} />
          <ChoiceSelect label="Replies" options={[["yes", "Has replies"], ["no", "No replies"]]} value={f.replies} onChange={(v) => set({ replies: v })} />
          {f.tab !== "mine" && <label className="ms-btn ms-check"><input type="checkbox" checked={!!f.mine} onChange={(e) => set({ mine: e.target.checked || undefined })} />Claimed by me</label>}
        </div>
      )}
      {filtersOn && (
        <div className="tk-chips">
          <span className="muted">{list.length} ticket{list.length === 1 ? "" : "s"}</span>
          {chips.map((c) => <span key={c.key} className="tk-chip">{c.text}<button type="button" aria-label="Remove filter" onClick={c.drop}><X size={11} /></button></span>)}
          <button type="button" className="tk-clear" onClick={clearAll}>Clear all</button>
        </div>
      )}

      {list.length ? (
        <div className="tk-list" role="list">
          {list.slice(0, limit).map((t) => {
            const tasks = S.tasks.filter((k) => k.tickets?.includes(t.id));
            const acct = accountOf(S, t);
            return (
              <button key={t.id} type="button" role="listitem" className={`tk-row ${inspect.selected === ticketSel(t.id) ? "is-sel" : ""} ${t.mine ? "is-mine" : ""}`} onClick={() => inspect.ticket(t.id)}>
                <span className="tk-main">
                  <span className="tk-title"><strong>{acct}</strong>{t.tier && <span className="tk-tier">{t.tier}</span>}{t.mine && <span className="tk-mine">Mine</span>}</span>
                  <span className="tk-ask">{t.summary || t.stage || "—"}</span>
                  <span className="tk-meta">
                    {[t.segment, t.requestType].filter(Boolean).join(" · ")}
                    {t.requester && <> · from {t.requester}</>}
                    {t.owner && t.owner !== t.requester && <> · AE/CSM {t.owner}</>}
                    {t.products?.length ? <> · {t.products.join(", ")}</> : null}
                  </span>
                </span>
                <span className="tk-side">
                  <PhasePill t={t} />
                  <span className="tk-who">{t.assignees?.map((a) => <span key={a} className={`tk-claim ${a === emoji ? "is-me" : ""}`}>{a === emoji ? "You" : who(a)}</span>)}</span>
                  <span className="tk-stats">
                    {(t.replies ?? 0) > 0 && <span data-tip="Thread replies"><MessageSquare size={12} />{t.replies}</span>}
                    {tasks.length > 0 && <span data-tip="Linked tasks"><ListTodo size={12} />{tasks.length}</span>}
                    <span data-tip={new Date(posted(t)).toLocaleString()}>{age(posted(t))}</span>
                  </span>
                </span>
              </button>
            );
          })}
          {list.length > limit && <button type="button" className="tbtn tk-more" onClick={() => setLimit((n) => n + 100)}>Show more ({list.length - limit} left)</button>}
        </div>
      ) : (
        <div className="empty">
          <Tile color="#f87168" size={52}>{filtersOn ? <SearchX size={24} /> : <TicketIcon size={24} />}</Tile>
          <p>{filtersOn ? "No tickets match these filters." : !S.tickets.length ? "No tickets yet. Sync to pull in #customerengineering." : f.tab === "mine" ? "Nothing on your plate." : "Nothing here."}</p>
          {!S.tickets.length && <button type="button" className="tbtn" disabled={!!sync?.running} onClick={runSync}><RefreshCw size={13} />Sync now</button>}
        </div>
      )}
    </div>
  );
}
