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
export type TicketFilter = {
  tab?: TicketTab; q?: string; segment?: string; product?: string; tier?: string; type?: string; assignee?: string; account?: string; // account = name
  sort?: TicketSort;
};

export const posted = (t: Ticket) => t.postedAt ?? (Number(t.key.match(/\/(\d{10})\.\d{6}$/)?.[1] ?? 0) * 1000 || t.created);
export const accountOf = (S: State, t: Ticket) => (t.accountId && S.accounts.find((a) => a.id === t.accountId)?.name) || t.accountName || t.title.replace(/\s+-\s+Tier\s+\d+$/i, "");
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

export function filterTickets(S: State, f: TicketFilter): Ticket[] {
  const q = f.q?.trim().toLowerCase();
  const eq = (a?: string, b?: string) => !b || (a ?? "").toLowerCase() === b.toLowerCase();
  const out = S.tickets.filter((t) =>
    inTab(t, f.tab ?? "open") && eq(t.segment, f.segment) && eq(t.requestType, f.type) && (!f.tier || eq(t.tier, f.tier))
    && (!f.product || !!t.products?.some((p) => eq(p, f.product))) && (!f.assignee || !!t.assignees?.some((a) => eq(a, f.assignee)))
    && (!f.account || eq(accountOf(S, t), f.account))
    && (!q || [t.title, t.summary, t.context, t.notes, t.accountName, t.requester, t.owner, t.requestType, ...(t.assignees ?? []), ...(t.products ?? [])]
      .some((x) => x?.toLowerCase().includes(q))));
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

/** Distinct values for the filter menus (open tickets only, so the menus stay short). */
export function ticketFacets(S: State, ts = S.tickets.filter((t) => t.status === "open")) {
  const uniq = (xs: (string | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x))].sort((a, b) => a.localeCompare(b));
  return {
    segments: uniq(ts.map((t) => t.segment)), types: uniq(ts.map((t) => t.requestType)), tiers: uniq(ts.map((t) => t.tier)),
    products: uniq(ts.flatMap((t) => t.products ?? [])), assignees: uniq(ts.flatMap((t) => t.assignees ?? [])), accounts: uniq(ts.map((t) => accountOf(S, t))),
  };
}

export const tabCount = (S: State, tab: TicketTab) => S.tickets.filter((t) => inTab(t, tab)).length;
/** "3d", "5h", "12m" since a time. */
export const age = (at: number, now = Date.now()) => {
  const m = Math.max(0, Math.round((now - at) / 60000));
  return m < 60 ? `${m}m` : m < 60 * 48 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
};
/** ":claire-rogers:" → "claire-rogers"; shown as a pill. */
export const who = (emoji: string) => emoji.replace(/[-_]/g, " ");
