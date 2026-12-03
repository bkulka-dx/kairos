"use client";
// The Tickets page: every CE ticket in the org, with Open Tickets and My Tickets up front, filters, sorting, and a sync button.
// Clicking a ticket opens it in the right pane.
import { useEffect, useMemo, useState } from "react";
import { ListTodo, MessageSquare, RefreshCw, Search, SearchX, Ticket as TicketIcon, X } from "lucide-react";
import { Tile } from "./ui";
import { useInspect, ticketSel } from "./inspect";
import { PhasePill } from "./Tickets";
import { type State } from "@/lib/model";
import { TICKET_SORTS, TICKET_TABS, accountOf, age, filterTickets, posted, tabCount, ticketFacets, who, type TicketFilter, type TicketTab } from "@/lib/ticketView";

const KEY = "tasks-tickets-view-v1";
type Sync = { emoji?: string; running: boolean; progress?: string; lastError?: string; lastErrorAt?: string; time?: string; enabled?: boolean;
  last?: { at: string; open?: number; mine?: number; created: number; closed: number; tasks?: number; costUsd?: number } };

export default function TicketsPage({ S }: { S: State }) {
  const inspect = useInspect();
  const [f, setF] = useState<TicketFilter>({ tab: "mine", sort: "newest" });
  useEffect(() => { try { const v = JSON.parse(localStorage.getItem(KEY) || "null"); if (v) setF((x) => ({ ...x, ...v, tab: "mine", q: "" })); } catch {} }, []);
  const set = (p: Partial<TicketFilter>) => setF((x) => { const n = { ...x, ...p }; try { const { q: _q, tab: _t, ...keep } = n; localStorage.setItem(KEY, JSON.stringify(keep)); } catch {} return n; });

  const list = useMemo(() => filterTickets(S, f), [S, f]);
  const facets = useMemo(() => ticketFacets(S), [S]);
  const filtersOn = !!(f.q || f.segment || f.type || f.product || f.tier || f.assignee || f.account);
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

  const Sel = ({ k, label, opts, fmt = (x: string) => x }: { k: keyof TicketFilter; label: string; opts: string[]; fmt?: (x: string) => string }) => opts.length ? (
    <select value={(f[k] as string) ?? ""} aria-label={label} className={f[k] ? "is-set" : ""} onChange={(e) => set({ [k]: e.target.value || undefined })}>
      <option value="">{label}</option>
      {opts.map((o) => <option key={o} value={o}>{fmt(o)}</option>)}
    </select>
  ) : null;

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
        <Sel k="segment" label="Segment" opts={facets.segments} />
        <Sel k="type" label="Type" opts={facets.types} />
        <Sel k="product" label="Product" opts={facets.products} />
        <Sel k="tier" label="Tier" opts={facets.tiers} />
        <Sel k="assignee" label="Claimed by" opts={facets.assignees} fmt={(x) => (x === emoji ? "You" : who(x))} />
        <Sel k="account" label="Account" opts={facets.accounts} />
        {filtersOn && <button type="button" className="tbtn" onClick={() => set({ q: "", segment: undefined, type: undefined, product: undefined, tier: undefined, assignee: undefined, account: undefined })}><X size={13} />Clear</button>}
        <select value={f.sort ?? "newest"} aria-label="Sort" className="tk-sort" onChange={(e) => set({ sort: e.target.value as TicketFilter["sort"] })}>
          {TICKET_SORTS.map(([k, label]) => <option key={k} value={k}>Sort: {label}</option>)}
        </select>
      </div>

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
