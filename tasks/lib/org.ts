// Customer org charts: which org each person belongs to, and who reports to whom (`person.managerId`).
// Pure helpers shared by the Org charts page (components/OrgChart.tsx), the person panel and the MCP server.
import type { Account, Person, State } from "./model";

/** An org: a customer account, or a company that people work at but that has no account (e.g. your own). */
export type Org = { key: string; name: string; account?: Account; people: Person[] };
export type OrgNode = { p: Person; reports: OrgNode[] };

const norm = (s?: string | null) => s?.trim().toLowerCase() ?? "";
const byName = (a: Person, b: Person) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

/** The org a person belongs to: their account, else an account named like their company, else the company itself. */
export function orgKeyOf(S: State, p: Person): string | null {
  if (p.accountId && S.accounts.some((a) => a.id === p.accountId)) return "a:" + p.accountId;
  const c = norm(p.company);
  if (!c) return null;
  const a = S.accounts.find((x) => norm(x.name) === c);
  return a ? "a:" + a.id : "c:" + c;
}

/** Every org: each account (even with no people yet), then companies with people but no account, each sorted by name. */
export function orgs(S: State): Org[] {
  const by = new Map<string, Org>();
  for (const a of [...S.accounts].sort((x, y) => x.name.localeCompare(y.name))) by.set("a:" + a.id, { key: "a:" + a.id, name: a.name, account: a, people: [] });
  const companies: Org[] = [];
  for (const p of S.people) {
    const k = orgKeyOf(S, p);
    if (!k) continue;
    if (!by.has(k)) { const o: Org = { key: k, name: p.company!.trim(), people: [] }; by.set(k, o); companies.push(o); }
    by.get(k)!.people.push(p);
  }
  const accounts = [...by.values()].filter((o) => o.account);
  return [...accounts, ...companies.sort((x, y) => x.name.localeCompare(y.name))];
}

/** Find an org by key, account name or id, or company name. */
export function findOrg(S: State, ref: string): Org | undefined {
  const r = norm(ref), all = orgs(S);
  return all.find((o) => o.key === ref || o.account?.id === ref) ?? all.find((o) => norm(o.name) === r);
}

/**
 * The reporting tree inside one org. Roots are people whose manager isn't in the org; people with no manager and no
 * reports are `loose` (not placed yet). A loop in the data (A → B → A) is broken by treating one of them as a root.
 */
export function orgTree(people: Person[]): { roots: OrgNode[]; loose: Person[] } {
  const ids = new Set(people.map((p) => p.id));
  const kids = new Map<string, Person[]>();
  for (const p of people) if (p.managerId && ids.has(p.managerId)) kids.set(p.managerId, [...(kids.get(p.managerId) ?? []), p]);
  const seen = new Set<string>();
  const grow = (p: Person): OrgNode => {
    seen.add(p.id);
    return { p, reports: (kids.get(p.id) ?? []).filter((k) => !seen.has(k.id)).sort(byName).map(grow) };
  };
  const tops = people.filter((p) => !p.managerId || !ids.has(p.managerId)).sort(byName);
  const loose = tops.filter((p) => !kids.has(p.id) && !p.managerId);
  const roots = tops.filter((p) => !loose.includes(p)).map(grow);
  for (const p of [...people].sort(byName)) if (!seen.has(p.id) && !loose.includes(p)) roots.push(grow(p)); // loops
  return { roots, loose };
}

/** Would making `managerId` the manager of `id` put `id` above themselves? */
export function createsLoop(people: Person[], id: string, managerId: string): boolean {
  const by = new Map(people.map((p) => [p.id, p]));
  for (let m: string | undefined = managerId, n = 0; m && n <= people.length; m = by.get(m)?.managerId, n++) if (m === id) return true;
  return false;
}

/** People `id` could report to: everyone else in `pool` who wouldn't create a loop. */
export const managerOptions = (people: Person[], pool: Person[], id: string) =>
  pool.filter((x) => x.id !== id && !createsLoop(people, id, x.id)).sort(byName);

export const reportsOf = (people: Person[], id: string) => people.filter((p) => p.managerId === id).sort(byName);
