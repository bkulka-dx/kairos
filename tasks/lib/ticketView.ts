// Ticket views, filters and sorting, shared by the Tickets page and the MCP tools so both agree.
import { ticketPhase, type State, type Ticket, type TicketPhase } from "./model";

/** "open" = every open ticket in the org, "mine" = open tickets claimed by you. */
export type TicketTab = "open" | "mine" | "unassigned" | "waiting" | "closed" | "all";
export const TICKET_TABS: [TicketTab, string][] = [
  ["open", "Open Tickets"], ["mine", "My Tickets"], ["unassigned", "Unassigned"], ["waiting", "Waiting"], ["closed", "Closed"], ["all", "All"],
];
export type TicketSort = "newest" | "oldest" | "activity" | "account" | "tier";
export const TICKET_SORTS: [TicketSort, string][] = [
  ["newest", "Newest"], ["oldest", "Oldest first"], ["activity", "Recent activity"], ["account", "Account A–Z"], ["tier", "Tier"],
];
/** Multi-select facets. Values within a facet are OR'd (any of them), facets are AND'd together. */
export type TicketFacet = "segment" | "type" | "product" | "tier" | "assignee" | "account" | "phase" | "source" | "requester" | "owner";
export const TICKET_FACETS: [TicketFacet, string][] = [
  ["phase", "Phase"], ["segment", "Segment"], ["type", "Type"], ["product", "Product"], ["tier", "Tier"],
  ["assignee", "Claimed by"], ["account", "Account"], ["requester", "Requester"], ["owner", "AE/CSM"], ["source", "Source"],
];
/** Facets where a ticket can carry several values, so "match all" makes sense. */
export const MULTI_VALUED: TicketFacet[] = ["product", "assignee"];
/** Pick this value to match tickets with no value for the facet (no tier, nobody claimed it…). */
export const NONE = "__none__";
export type TicketPosted = "24h" | "7d" | "30d" | "90d" | "older30" | "older90";
export const TICKET_POSTED: [TicketPosted, string][] = [
  ["24h", "Last 24 hours"], ["7d", "Last 7 days"], ["30d", "Last 30 days"], ["90d", "Last 90 days"], ["older30", "Older than 30 days"], ["older90", "Older than 90 days"],
];
export type TicketActivity = "1d" | "7d" | "stale7" | "stale30";
export const TICKET_ACTIVITY: [TicketActivity, string][] = [
  ["1d", "Active in the last day"], ["7d", "Active in the last 7 days"], ["stale7", "Quiet for 7+ days"], ["stale30", "Quiet for 30+ days"],
];
export type TicketFilter = {
  tab?: TicketTab; q?: string; sort?: TicketSort;
  /** Selected values per facet (account = account name). Empty or missing = no filter. */
  sel?: Partial<Record<TicketFacet, string[]>>;
  /** Facets whose selection excludes instead of includes. */
  not?: Partial<Record<TicketFacet, boolean>>;
  /** Multi-valued facets that must match every selected value instead of any. */
  all?: Partial<Record<TicketFacet, boolean>>;
  posted?: TicketPosted; activity?: TicketActivity;
  linked?: "yes" | "no"; // has linked tasks
  replies?: "yes" | "no"; // has thread replies
  mine?: boolean; // only tickets claimed by you (on top of the tab)
};

export const posted = (t: Ticket) => t.postedAt ?? (Number(t.key.match(/\/(\d{10})\.\d{6}$/)?.[1] ?? 0) * 1000 || t.created);
const acctNames = new WeakMap<State["accounts"], Map<string, string>>();
const acctName = (S: State, id: string) => {
  let m = acctNames.get(S.accounts);
  if (!m) acctNames.set(S.accounts, (m = new Map(S.accounts.map((a) => [a.id, a.name]))));
  return m.get(id);
};
export const accountOf = (S: State, t: Ticket) => (t.accountId && acctName(S, t.accountId)) || t.accountName || t.title.replace(/\s+-\s+Tier\s+\d+$/i, "");
const tierRank = (t: Ticket) => Number((t.tier ?? t.title).match(/Tier\s*(\d+)/i)?.[1] ?? 9);

export function inTab(t: Ticket, tab: TicketTab) {
  const p: TicketPhase = ticketPhase(t);
  if (tab === "all") return true;
  if (tab === "closed") return p === "done";
  if (p === "done") return false;
  if (tab === "mine") return !!t.mine;
  if (tab === "unassigned") return p === "unassigned";
  if (tab === "waiting") return p === "waiting";
  return true; // open
}

/** A ticket's values for a facet. */
export function facetValues(S: State, t: Ticket, k: TicketFacet): string[] {
  const one = (x?: string) => (x ? [x] : []);
  switch (k) {
    case "segment": return one(t.segment);
    case "type": return one(t.requestType);
    case "product": return t.products ?? [];
    case "tier": return one(t.tier);
    case "assignee": return t.assignees ?? [];
    case "account": return one(accountOf(S, t));
    case "phase": return [ticketPhase(t)];
    case "source": return [t.source];
    case "requester": return one(t.requester);
    case "owner": return one(t.owner);
  }
}
const low = (x: string) => x.toLowerCase();

function matchFacet(S: State, t: Ticket, k: TicketFacet, f: TicketFilter) {
  const want = f.sel?.[k];
  if (!want?.length) return true;
  const have = new Set(facetValues(S, t, k).map(low));
  const hit = (w: string) => (w === NONE ? have.size === 0 : have.has(low(w)));
  const ok = f.all?.[k] && MULTI_VALUED.includes(k) ? want.every(hit) : want.some(hit);
  return f.not?.[k] ? !ok : ok;
}

const DAY = 86400000;
function matchTime(t: Ticket, f: TicketFilter, now: number) {
  if (f.posted) {
    const a = now - posted(t);
    const lim: Record<TicketPosted, boolean> = { "24h": a <= DAY, "7d": a <= 7 * DAY, "30d": a <= 30 * DAY, "90d": a <= 90 * DAY, older30: a > 30 * DAY, older90: a > 90 * DAY };
    if (!lim[f.posted]) return false;
  }
  if (f.activity) {
    const a = now - (t.lastReplyAt ?? t.updated);
    const lim: Record<TicketActivity, boolean> = { "1d": a <= DAY, "7d": a <= 7 * DAY, stale7: a > 7 * DAY, stale30: a > 30 * DAY };
    if (!lim[f.activity]) return false;
  }
  return true;
}

/** Every filter except the tab and one facet (so a facet menu can count what each of its options would give). */
function matchRest(S: State, t: Ticket, f: TicketFilter, skip: TicketFacet | null, linked: Set<string>, now: number) {
  const q = f.q?.trim().toLowerCase();
  return TICKET_FACETS.every(([k]) => k === skip || matchFacet(S, t, k, f))
    && matchTime(t, f, now)
    && (!f.mine || !!t.mine)
    && (!f.linked || linked.has(t.id) === (f.linked === "yes"))
    && (!f.replies || ((t.replies ?? 0) > 0) === (f.replies === "yes"))
    && (!q || [t.title, t.summary, t.context, t.notes, t.accountName, t.requester, t.owner, t.requestType, t.segment, t.tier, t.key, ...(t.assignees ?? []), ...(t.products ?? [])]
      .some((x) => x?.toLowerCase().includes(q)));
}
const linkedIds = (S: State) => new Set(S.tasks.flatMap((t) => t.tickets ?? []));

/** Turns a saved or legacy filter (single strings per facet) into the current shape. */
export function normalizeFilter(v: Record<string, unknown>): TicketFilter {
  const f = { ...v } as TicketFilter & Record<string, unknown>;
  const sel: Partial<Record<TicketFacet, string[]>> = { ...(f.sel ?? {}) };
  for (const [k] of TICKET_FACETS) {
    const old = f[k];
    if (typeof old === "string" && old) sel[k] = [...new Set([...(sel[k] ?? []), old])];
    else if (Array.isArray(old)) sel[k] = [...new Set([...(sel[k] ?? []), ...old.filter((x): x is string => typeof x === "string")])];
    delete f[k];
  }
  return { ...f, sel };
}

/** How many facet/extra filters are on (the search box and tab aside). */
export const activeFilterCount = (f: TicketFilter) =>
  TICKET_FACETS.filter(([k]) => f.sel?.[k]?.length).length + [f.posted, f.activity, f.linked, f.replies, f.mine].filter(Boolean).length;

export function filterTickets(S: State, f: TicketFilter, now = Date.now()): Ticket[] {
  const linked = linkedIds(S);
  const out = S.tickets.filter((t) => inTab(t, f.tab ?? "open") && matchRest(S, t, f, null, linked, now));
  return sortTickets(S, out, f.sort ?? "newest");
}

export function sortTickets(S: State, ts: Ticket[], sort: TicketSort): Ticket[] {
  const cmp: Record<TicketSort, (a: Ticket, b: Ticket) => number> = {
    newest: (a, b) => posted(b) - posted(a),
    oldest: (a, b) => posted(a) - posted(b),
    activity: (a, b) => (b.lastReplyAt ?? b.updated) - (a.lastReplyAt ?? a.updated),
    account: (a, b) => accountOf(S, a).localeCompare(accountOf(S, b), undefined, { sensitivity: "base" }) || posted(b) - posted(a),
    tier: (a, b) => tierRank(a) - tierRank(b) || posted(a) - posted(b),
  };
  return [...ts].sort(cmp[sort]);
}

export type FacetOption = { value: string; count: number };
/**
 * Options for each facet menu, from the tickets in the current tab, each with how many tickets it would give
 * with every other filter kept (selected options always stay listed). Includes a "None" option where some tickets lack a value.
 */
export function ticketFacets(S: State, f: TicketFilter, now = Date.now()): Record<TicketFacet, FacetOption[]> {
  const linked = linkedIds(S);
  const base = S.tickets.filter((t) => inTab(t, f.tab ?? "open"));
  const out = {} as Record<TicketFacet, FacetOption[]>;
  for (const [k] of TICKET_FACETS) {
    const counts = new Map<string, { value: string; count: number }>();
    const bump = (v: string, n: number) => { const key = v === NONE ? NONE : low(v); const c = counts.get(key); if (c) c.count += n; else counts.set(key, { value: v, count: n }); };
    let blank = 0;
    for (const t of base) {
      const vals = facetValues(S, t, k);
      const n = matchRest(S, t, f, k, linked, now) ? 1 : 0;
      if (!vals.length) { blank++; bump(NONE, n); }
      for (const v of new Set(vals)) bump(v, n);
    }
    for (const v of f.sel?.[k] ?? []) if (!counts.has(v === NONE ? NONE : low(v))) bump(v, 0);
    out[k] = [...counts.values()].filter((o) => o.value !== NONE || blank || f.sel?.[k]?.includes(NONE))
      .sort((a, b) => +(a.value === NONE) - +(b.value === NONE) || (k === "phase" ? PHASE_ORDER.indexOf(a.value) - PHASE_ORDER.indexOf(b.value) : a.value.localeCompare(b.value)));
  }
  return out;
}
const PHASE_ORDER = ["unassigned", "assigned", "waiting", "done"];

export const tabCount = (S: State, tab: TicketTab) => S.tickets.filter((t) => inTab(t, tab)).length;
/** "3d", "5h", "12m" since a time. */
export const age = (at: number, now = Date.now()) => {
  const m = Math.max(0, Math.round((now - at) / 60000));
  return m < 60 ? `${m}m` : m < 60 * 48 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
};
/** ":claire-rogers:" → "claire-rogers"; shown as a pill. */
export const who = (emoji: string) => emoji.replace(/[-_]/g, " ");
