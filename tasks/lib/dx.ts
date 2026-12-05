// DX integration — server only. Everything is optional and configured by env vars in .env.local (see docs/dx-integration-plan.md).
//
//  Staff Tools   DX_STAFF_URL            deep-link template, {id} = the account's Staff Tools id (default https://app.getdx.com/staff/accounts/{id})
//  DX CLI        DX_CLI_BIN              path to `dx` (default "dx" on PATH)
//                DX_API_BASE_URL / DX_WEB_BASE_URL  defaults for every account (per-account override for dedicated instances)
//  Keychain      DX_KEYCHAIN_SERVICE     default "tasks-dx"
//                DX_KEYCHAIN_ACCOUNT     item name template: {accountId} {dxId} {staffId} {name} (default "{accountId}")
//  Data          DX_CACHE_HOURS (6) · DX_AUTO_REFRESH (true) · DX_IN_DIGEST (false — DX signals in the Slack digest)
//  Signals       DX_LOW_PARTICIPATION (0.6) · DX_DXI_DROP (2) · DX_DRIVER_DROP (5) · DX_SNAPSHOT_STALE_DAYS (180)
//
// Guardrails: per-customer org tokens live only in the macOS Keychain and reach `dx` through that one process's env
// (never argv, never data/, never the browser or MCP). Only commands in the registry (lib/dx/cli.ts) can run, with
// validated arguments. Every read re-checks `dx auth whoami` against the account verified at connect time (memoized
// briefly) and stops on a mismatch. Survey comments ("sensitive") are fetched on demand only and never cached.
// Writes never run from here — only from an approved proposal (lib/dx/proposals.ts).
import { promises as fs } from "fs";
import path from "path";
import { uid, type Account, type Health, type State, type Suggestion } from "./model";
import {
  DEFAULT_STAFF_URL, DEFAULT_WEB_URL, dxSignals, healthHint, isConnected, staffLink,
  type DxAccountStatus, type DxDriver, type DxLink, type DxSnapshot, type DxStatus, type DxSummary, type DxThresholds,
} from "./dxShared";
import { load, mutate } from "./serverStore";
import { cliStatus, dx, DxError, identity, spec, type Args, type Ctx } from "./dx/cli";
import { ITEM_OK, TOKEN_OK, kcDelete, kcGet, kcHas, kcSet, keychainOk } from "./dx/tokens";
import { staffCtx, staffReady, staffWrites, targetId } from "./dx/staff";
import { guardQuery, guardVariables, shapeRows } from "./dx/query";

export { DxError } from "./dx/cli";

const env = (k: string, d: string) => process.env[k]?.trim() || d;
const num = (k: string, d: number) => { const n = Number(process.env[k]); return Number.isFinite(n) && process.env[k] !== "" ? n : d; };
export const STAFF_URL = () => env("DX_STAFF_URL", DEFAULT_STAFF_URL);
const CACHE_MS = () => num("DX_CACHE_HOURS", 6) * 36e5;
export const thresholds = (): DxThresholds => ({
  lowParticipation: num("DX_LOW_PARTICIPATION", 0.6), dxiDrop: num("DX_DXI_DROP", 2),
  driverDrop: num("DX_DRIVER_DROP", 5), staleDays: num("DX_SNAPSHOT_STALE_DAYS", 180),
});
const inDigest = () => process.env.DX_IN_DIGEST === "true";

// ---------- Keychain (per-account org tokens; helpers in lib/dx/tokens.ts) ----------
function itemName(a: Account, dx: DxLink | undefined = a.dx) {
  const vars: Record<string, string> = { accountId: a.id, dxId: dx?.accountId ?? "", staffId: dx?.staffId ?? "", name: a.name };
  const name = env("DX_KEYCHAIN_ACCOUNT", "{accountId}").replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "");
  if (!name || !ITEM_OK.test(name)) throw new DxError(`DX_KEYCHAIN_ACCOUNT produced an unusable Keychain item name for ${a.name}.`);
  return name;
}
const hasToken = (a: Account) => kcHas(itemName(a)).catch(() => false);
const getToken = (a: Account) => kcGet(itemName(a), a.name);
const setToken = (a: Account, dx: DxLink, token: string) => kcSet(itemName(a, dx), token);
const deleteToken = (a: Account) => kcDelete(itemName(a));

// ---------- parsing (defensive: field names follow the DX Web API, with fallbacks) ----------
/* eslint-disable @typescript-eslint/no-explicit-any */
const r1 = (x: number) => Math.round(x * 10) / 10;
const n = (v: any): number | null => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const list = (j: any, ...keys: string[]): any[] => {
  if (Array.isArray(j)) return j;
  for (const k of keys) { if (Array.isArray(j?.[k])) return j[k]; if (Array.isArray(j?.data?.[k])) return j.data[k]; }
  return Array.isArray(j?.data) ? j.data : [];
};
const snap = (s: any): DxSnapshot => ({
  id: String(s.id), scheduledFor: s.scheduled_for ?? s.scheduledFor ?? s.start_date ?? null,
  completedAt: s.completed_at ?? s.completedAt ?? null, completed: n(s.completed_count ?? s.completedCount), total: n(s.total_count ?? s.totalCount),
});
const when = (s: DxSnapshot) => s.completedAt ?? s.scheduledFor ?? "";
const label = (r: any): string =>
  String(r?.name ?? r?.item_name ?? r?.item?.name ?? r?.factor?.name ?? r?.driver?.name ?? r?.label ?? r?.item_id ?? "Driver");
const results = (j: any) => list(j, "results", "scores", "items").filter((r: any) => !r?.hidden);
function drivers(j: any): DxDriver[] {
  return results(j).map((r: any) => {
    const score = n(r.score), p50 = n(r.benchmark?.p_50 ?? r.benchmarks?.p_50 ?? r.p_50);
    return { name: label(r), score, vsPrev: n(r.vs_prev ?? r.vsPrev), vsP50: n(r.vs_50th) ?? (score !== null && p50 !== null ? score - p50 : null) };
  });
}
function dxiOf(j: any) {
  const r = results(j)[0];
  return r ? { score: n(r.score ?? r.dxi ?? r.value), vsPrev: n(r.vs_prev ?? r.vsPrev) } : null;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Check that the token still reaches the account verified at connect time (staff: the account it targets). */
function verify(a: Account, who: { id: string; name: string }, via: Via = "org") {
  const want = a.dx;
  const expect = via === "org" ? want?.accountId : targetId(a);
  if (!expect) throw new DxError(`${a.name} isn't connected to DX.`);
  const ok = who.id === expect || (via === "staff" && (who.id === want?.staffId || who.id === want?.accountId));
  if (!ok) throw new DxError(`Verification failed: the ${via === "staff" ? "staff token, targeted at" : "saved token for"} ${a.name} reaches "${who.name}" (${who.id}), expected ${want?.accountName ? `"${want.accountName}" ` : ""}(${expect}). Stopped.`);
}

type Via = "org" | "staff";
/** Org token when the account has one; otherwise the staff token targeted at it (lib/dx/staff.ts). */
async function ctxFor(a: Account): Promise<{ ctx: Ctx; via: Via }> {
  if (isConnected(a) && (await hasToken(a))) return { ctx: await orgCtx(a), via: "org" };
  return { ctx: await staffCtx(a), via: "staff" };
}
/** Readable at all: an org connection, or staff access that can target it. */
export async function reachable(a: Account): Promise<boolean> {
  return isConnected(a) || (await staffReady(a));
}

async function orgCtx(a: Account): Promise<Ctx> {
  return { token: await getToken(a), apiBase: a.dx?.apiBase, webBase: a.dx?.webBase };
}
/** accountId:via → when whoami last matched. Reads re-verify after VERIFY_MS. */
const verified = new Map<string, number>();
const VERIFY_MS = 10 * 60_000;
const forget = (id: string) => { verified.delete(id + ":org"); verified.delete(id + ":staff"); };
async function verifiedCtx(a: Account): Promise<{ ctx: Ctx; via: Via }> {
  const r = await ctxFor(a), k = `${a.id}:${r.via}`;
  if (Date.now() - (verified.get(k) ?? 0) > VERIFY_MS) {
    verify(a, identity(await dx(r.ctx, "auth whoami")), r.via);
    verified.set(k, Date.now());
  }
  return r;
}

async function fetchSummary(a: Account): Promise<DxSummary> {
  const { ctx: c, via } = await ctxFor(a);
  const who = identity(await dx(c, "auth whoami"));
  verify(a, who, via);
  verified.set(`${a.id}:${via}`, Date.now());
  const errors: string[] = [];
  const soft = <T,>(p: Promise<T>): Promise<T | null> => p.catch((e) => { errors.push(e instanceof Error ? e.message : String(e)); return null; });

  const [snapsJ, cards] = await Promise.all([soft(dx(c, "snapshots list")), soft(dx(c, "scorecards list"))]);
  const snaps = list(snapsJ, "snapshots").filter((s) => !s?.deleted_at).map(snap).sort((x, y) => when(y).localeCompare(when(x)));
  const done = snaps.filter((s) => s.completedAt);
  const latest = done[0] ?? null, previous = done[1] ?? null;

  let drv: DxDriver[] = [], dxi: DxSummary["dxi"] = null;
  if (latest) {
    const [d1, d0, x1, x0] = await Promise.all([
      soft(dx(c, "snapshots driverScores list", { flags: { id: latest.id } })), previous ? soft(dx(c, "snapshots driverScores list", { flags: { id: previous.id } })) : null,
      soft(dx(c, "snapshots dxiScores list", { flags: { id: latest.id } })), previous ? soft(dx(c, "snapshots dxiScores list", { flags: { id: previous.id } })) : null,
    ]);
    const prevBy = new Map(d0 ? drivers(d0).map((d) => [d.name, d.score]) : []);
    drv = d1 ? drivers(d1).map((d) => ({ ...d, vsPrev: d.vsPrev ?? (d.score !== null && prevBy.get(d.name) != null ? r1(d.score - prevBy.get(d.name)!) : null) })) : [];
    const now = x1 ? dxiOf(x1) : null, before = x0 ? dxiOf(x0) : null;
    dxi = now && { ...now, vsPrev: now.vsPrev ?? (now.score !== null && before?.score != null ? r1(now.score - before.score) : null) };
  }
  const cardList = cards ? list(cards, "scorecards") : null;
  return {
    at: Date.now(), account: who, current: snaps[0] ?? null, latest, previous, dxi, drivers: drv,
    scorecards: cardList && { total: cardList.length, published: cardList.filter((x) => x?.published !== false).length }, errors,
  };
}

// ---------- cache (data/dx-cache.json, aggregates only) ----------
type CacheEntry = { summary?: DxSummary; error?: string; errorAt?: number };
type Cache = Record<string, CacheEntry>;
export const DATA_DIR = path.dirname(process.env.TASKS_FILE || path.join(process.cwd(), "data", "tasks.json"));
const CACHE = path.join(path.dirname(process.env.TASKS_FILE || path.join(process.cwd(), "data", "tasks.json")), "dx-cache.json");
let cacheChain: Promise<unknown> = Promise.resolve();
async function readCache(): Promise<Cache> { try { return JSON.parse(await fs.readFile(/*turbopackIgnore: true*/ CACHE, "utf8")); } catch { return {}; } }
function editCache(fn: (c: Cache) => Cache): Promise<Cache> {
  const p = cacheChain.then(async () => {
    const next = fn(await readCache());
    await fs.mkdir(path.dirname(CACHE), { recursive: true });
    const tmp = `${CACHE}.${process.pid}.tmp`;
    await fs.writeFile(/*turbopackIgnore: true*/ tmp, JSON.stringify(next, null, 2));
    await fs.rename(tmp, CACHE);
    return next;
  });
  cacheChain = p.catch(() => {});
  return p;
}

/** Every cached summary (for benbot context; no network). */
export async function cachedSummaries(): Promise<Record<string, DxSummary>> {
  const c = await readCache();
  return Object.fromEntries(Object.entries(c).filter(([, e]) => e.summary).map(([k, e]) => [k, e.summary!]));
}

// ---------- keyed read cache (data/dx-reads.json; read-kind commands only) ----------
type ReadEntry = { at: number; data: unknown };
const READS = path.join(path.dirname(CACHE), "dx-reads.json");
const READS_MAX = 400;
let readsChain: Promise<unknown> = Promise.resolve();
async function readReads(): Promise<Record<string, ReadEntry>> { try { return JSON.parse(await fs.readFile(/*turbopackIgnore: true*/ READS, "utf8")); } catch { return {}; } }
/** Stable cache key for (account, command, args). */
export const readKey = (accountId: string, cmd: string, a: Args = {}) =>
  JSON.stringify([accountId, cmd, a.arg ?? null, Object.entries(a.flags ?? {}).filter(([, v]) => v !== undefined && v !== "" && v !== false).sort(([x], [y]) => x.localeCompare(y))]);
/** Only "read" entries with a ttl may be stored — sensitive output (survey comments) never touches disk. */
export const cacheable = (cmd: string) => { const sp = spec(cmd); return !!sp && sp.kind === "read" && (sp.ttl ?? 0) > 0; };
function putRead(key: string, cmd: string, data: unknown) {
  if (!cacheable(cmd)) throw new DxError(`dx ${cmd} output is never cached.`);
  const p = readsChain.then(async () => {
    const all = await readReads();
    all[key] = { at: Date.now(), data };
    const keys = Object.keys(all);
    if (keys.length > READS_MAX) keys.sort((x, y) => all[x].at - all[y].at).slice(0, keys.length - READS_MAX).forEach((k) => delete all[k]);
    await fs.mkdir(path.dirname(READS), { recursive: true });
    const tmp = `${READS}.${process.pid}.tmp`;
    await fs.writeFile(/*turbopackIgnore: true*/ tmp, JSON.stringify(all));
    await fs.rename(tmp, READS);
  });
  readsChain = p.catch(() => {});
  return p;
}
async function dropReads(accountId: string) {
  const p = readsChain.then(async () => {
    const all = await readReads(), pre = JSON.stringify([accountId]).slice(0, -1) + ",";
    let hit = false;
    for (const k of Object.keys(all)) if (k.startsWith(pre)) { delete all[k]; hit = true; }
    if (hit) await fs.writeFile(/*turbopackIgnore: true*/ READS, JSON.stringify(all));
  });
  readsChain = p.catch(() => {});
  return p;
}

export type ReadResult = { data: unknown; cached: boolean; at: number; sensitive: boolean; via?: Via };

/**
 * Run any read/sensitive registry command for a connected account (verified token). Cached per the registry ttl
 * unless `fresh`. Writes are refused here.
 */
export async function dxRead(accountId: string, cmd: string, a: Args = {}, o: { fresh?: boolean } = {}): Promise<ReadResult> {
  const sp = spec(cmd);
  if (!sp) throw new DxError(`Command not allowed: dx ${cmd}`);
  if (sp.kind === "write") throw new DxError(`dx ${cmd} changes the customer's DX instance; propose it with dx_propose_change instead.`);
  const acct = find(await load(), accountId);
  if (!(await reachable(acct))) throw new DxError(`${acct.name} isn't connected to DX. Connect an org token from the account page${acct.dx?.staffId ? "" : ", or add its Staff Tools link so the staff token can reach it"}.`);
  const key = readKey(acct.id, cmd, a), ttl = (sp.ttl ?? 0) * 60_000;
  if (!o.fresh && cacheable(cmd)) {
    const hit = (await readReads())[key];
    if (hit && Date.now() - hit.at < ttl) return { data: hit.data, cached: true, at: hit.at, sensitive: false };
  }
  const { ctx, via } = await verifiedCtx(acct);
  const data = await dx(ctx, cmd, a);
  if (cacheable(cmd)) await putRead(key, cmd, data).catch(() => {});
  return { data, cached: false, at: Date.now(), sensitive: sp.kind === "sensitive", via };
}

/**
 * Run a write command for a connected account (verified token, fresh identity check). Only lib/dx/proposals.ts calls
 * this, from an approved proposal; it is not exposed to MCP. Drops the account's cached reads afterwards.
 */
export async function dxWriteApproved(accountId: string, cmd: string, a: Args, input?: string): Promise<unknown> {
  const sp = spec(cmd);
  if (!sp || sp.kind !== "write") throw new DxError(`Not a write command: dx ${cmd}`);
  const acct = find(await load(), accountId);
  if (!(await reachable(acct))) throw new DxError(`${acct.name} isn't connected to DX.`);
  forget(acct.id); // always re-verify right before a write
  const { ctx, via } = await verifiedCtx(acct);
  if (via === "staff" && !staffWrites()) throw new DxError(`${acct.name} has no org token, and writes through the staff token are off (DX_STAFF_WRITES). Connect an org token to apply changes.`);
  try { return await dx(ctx, cmd, a, { allowWrite: true, input }); } finally { await dropReads(acct.id).catch(() => {}); }
}

/** Guarded Data Studio query (one SELECT/WITH, LIMIT enforced, rows capped). */
export async function studioQuery(accountId: string, sql: string, o: { variables?: Record<string, string | number | string[]>; limit?: number; fresh?: boolean } = {}) {
  const max = num("DX_QUERY_MAX_ROWS", 500);
  const g = guardQuery(sql, { max, limit: o.limit });
  const r = await dxRead(accountId, "studio query", { arg: g.sql, flags: { variable: guardVariables(o.variables) } }, { fresh: o.fresh });
  return { sql: g.sql, addedLimit: g.addedLimit, cached: r.cached, at: r.at, ...shapeRows(r.data, max) };
}

// ---------- public API ----------
const inflight = new Map<string, Promise<DxSummary>>();
const find = (s: State, id: string) => { const a = s.accounts.find((x) => x.id === id); if (!a) throw new DxError("Unknown account."); return a; };

export function refresh(accountId: string): Promise<DxSummary> {
  const running = inflight.get(accountId);
  if (running) return running;
  const p = (async () => {
    const a = find(await load(), accountId);
    try {
      const summary = await fetchSummary(a);
      await editCache((c) => ({ ...c, [accountId]: { summary } }));
      return summary;
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      await editCache((c) => ({ ...c, [accountId]: { ...c[accountId], error, errorAt: Date.now() } }));
      throw e;
    }
  })().finally(() => inflight.delete(accountId));
  inflight.set(accountId, p);
  return p;
}

/** Cached summary, refreshed first if missing or older than DX_CACHE_HOURS (or when forced). */
export async function summaryFor(accountId: string, force = false): Promise<DxSummary> {
  const hit = (await readCache())[accountId]?.summary;
  if (!force && hit && Date.now() - hit.at < CACHE_MS()) return hit;
  return refresh(accountId);
}

export async function refreshStale() {
  const S = await load(), c = await readCache();
  for (const a of S.accounts.filter(isConnected)) {
    const e = c[a.id];
    const last = Math.max(e?.summary?.at ?? 0, e?.errorAt ?? 0);
    if (Date.now() - last >= CACHE_MS()) await refresh(a.id).catch(() => {});
  }
}

let tokenCache: { at: number; v: Record<string, boolean> } | null = null;
export async function status(): Promise<DxStatus> {
  const S = await load(), c = await readCache(), t = thresholds(), tpl = STAFF_URL();
  if (!tokenCache || Date.now() - tokenCache.at > 30_000)
    tokenCache = { at: Date.now(), v: Object.fromEntries(await Promise.all(S.accounts.map(async (a) => [a.id, await hasToken(a)] as const))) };
  const accounts: Record<string, DxAccountStatus> = {};
  for (const a of S.accounts) {
    const e = c[a.id] ?? {}, signals = isConnected(a) ? dxSignals(e.summary, t) : [];
    accounts[a.id] = {
      token: !!tokenCache.v[a.id], summary: isConnected(a) ? e.summary : undefined, error: isConnected(a) ? e.error : undefined, errorAt: e.errorAt,
      signals, hint: e.summary ? healthHint(signals, a.health) : null,
      staffUrl: staffLink(tpl, a), webUrl: a.dx?.webBase || process.env.DX_WEB_BASE_URL || DEFAULT_WEB_URL,
    };
  }
  return { platform: process.platform, keychain: keychainOk(), cli: await cliStatus(), staffUrlTemplate: tpl, cacheHours: CACHE_MS() / 36e5, inDigest: inDigest(), thresholds: t, accounts };
}

const cleanBase = (u?: string) => {
  const v = u?.trim().replace(/\/+$/, "");
  if (!v) return undefined;
  if (!/^https:\/\/[\w.-]+(:\d+)?(\/[\w./-]*)?$/.test(v)) throw new DxError(`Not a valid https URL: ${v}`);
  return v;
};

/**
 * Two-step connect. Without `confirm`, only reports which DX account the token reaches (nothing is saved).
 * With `confirm` (the id/name the user approved), re-checks, saves the token to the Keychain, and links the account.
 */
export async function connect(o: { accountId: string; token: string; apiBase?: string; webBase?: string; confirm?: { id: string; name: string } }) {
  const token = o.token?.trim();
  if (!token || !TOKEN_OK(token)) throw new DxError("That doesn't look like a DX token.");
  const apiBase = cleanBase(o.apiBase), webBase = cleanBase(o.webBase);
  const a = find(await load(), o.accountId);
  const who = identity(await dx({ token, apiBase, webBase }, "auth whoami"));
  if (!o.confirm) return { pending: true as const, account: who, personal: /personal|pat|user/i.test(who.tokenType ?? "") };
  if (o.confirm.id !== who.id || o.confirm.name !== who.name) throw new DxError("The token now reaches a different DX account than the one you confirmed. Nothing was saved.");
  const link: DxLink = { ...a.dx, accountId: who.id, accountName: who.name, tokenType: who.tokenType, apiBase, webBase, connectedAt: Date.now() };
  if (a.dx?.accountId) await deleteToken(a); // item name may depend on dxId
  await setToken(a, link, token);
  await mutate((s) => ({ ...s, accounts: s.accounts.map((x) => (x.id === a.id ? { ...x, dx: link } : x)) }));
  tokenCache = null;
  forget(a.id);
  await editCache((c) => { const n = { ...c }; delete n[a.id]; return n; });
  await dropReads(a.id);
  refresh(a.id).catch(() => {});
  return { pending: false as const, account: who };
}

/** Removes the local Keychain item and the link. Does not revoke the token in DX. */
export async function disconnect(accountId: string) {
  const a = find(await load(), accountId);
  await deleteToken(a);
  await mutate((s) => ({
    ...s, accounts: s.accounts.map((x) => (x.id === accountId ? { ...x, dx: x.dx?.staffId ? { staffId: x.dx.staffId } : undefined } : x)),
  }));
  tokenCache = null;
  forget(accountId);
  await editCache((c) => { const n = { ...c }; delete n[accountId]; return n; });
  await dropReads(accountId);
}

/** For the Slack digest: bad signals per account, from cache only (opt-in via DX_IN_DIGEST=true). */
export async function digestSignals(S: State): Promise<{ name: string; health: Health; signals: string[] }[]> {
  if (!inDigest()) return [];
  const c = await readCache(), t = thresholds();
  return S.accounts.filter(isConnected).map((a) => ({
    name: a.name, health: a.health, signals: dxSignals(c[a.id]?.summary, t).filter((x) => x.tone === "bad" || x.kind === "results" || x.kind === "open").map((x) => x.text),
  })).filter((x) => x.signals.length);
}

// ---------- DX signals → ghost tasks (daily sync) ----------
const escHtml = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** De-duplication key: one ghost task per account, signal kind, snapshot (and driver). Declined ones stay declined. Pure. */
export function signalKey(accountId: string, sum: DxSummary, sig: { kind: string; text: string }): string {
  const snap = sig.kind === "open" ? sum.current?.id : sum.latest?.id;
  const sub = sig.kind === "driver" ? sig.text.split(/ down /)[0] : sig.kind === "stale" ? new Date(sum.at).toISOString().slice(0, 7) : "";
  return `dx:${accountId}:${sig.kind}:${snap ?? "none"}${sub ? ":" + sub : ""}`;
}

/**
 * Refresh DX for the accounts that matter today and propose a ghost task for each new bad signal. Never creates real
 * tasks (Ben accepts or declines ghost tasks). Default scope: accounts with open tickets or open tasks; `all` for every
 * reachable account.
 */
export async function syncDx(o: { all?: boolean; refresh?: boolean } = {}) {
  const S = await load(), t = thresholds(), tpl = STAFF_URL();
  const busy = new Set([...S.tickets.filter((x) => !x.closedAt && x.status !== "closed").map((x) => x.accountId), ...S.tasks.filter((x) => !x.done).map((x) => x.accountId)].filter(Boolean) as string[]);
  const scope: Account[] = [];
  for (const a of S.accounts.filter((x) => x.dx && x.health !== "churned" && (o.all || busy.has(x.id)))) if (await reachable(a)) scope.push(a);
  const have = new Set((S.suggestions ?? []).map((g) => g.key));
  const fresh: Suggestion[] = [], errors: string[] = [];
  for (const a of scope) {
    let sum: DxSummary;
    try { sum = await summaryFor(a.id, !!o.refresh); } catch (e) { errors.push(`${a.name}: ${(e as Error).message}`); continue; }
    for (const sig of dxSignals(sum, t).filter((x) => x.tone === "bad")) {
      const key = signalKey(a.id, sum, sig);
      if (have.has(key)) continue;
      have.add(key);
      const url = staffLink(tpl, a) ?? a.dx?.webBase ?? process.env.DX_WEB_BASE_URL ?? DEFAULT_WEB_URL;
      fresh.push({
        id: uid(), source: "dx", key, status: "pending", title: `${a.name}: ${sig.text}`,
        desc: `<p>DX signal for <b>${escHtml(a.name)}</b> (as of ${new Date(sum.at).toISOString().slice(0, 10)}): ${escHtml(sig.text)}.</p><p>Ask benbot “What does DX show for ${escHtml(a.name)}?” to dig in.</p>`,
        why: `DX: ${sig.text}`, due: null, pri: sig.kind === "dxi" || sig.kind === "participation" ? 2 : 3, accountId: a.id, tags: ["dx"],
        from: "DX", url, loe: "s", created: Date.now(),
      });
    }
  }
  if (fresh.length) await mutate((s) => ({ ...s, suggestions: [...(s.suggestions ?? []), ...fresh.filter((g) => !(s.suggestions ?? []).some((x) => x.key === g.key))] }), "dx-sync");
  return { accounts_checked: scope.map((a) => a.name), ghost_tasks: fresh.map((g) => g.title), errors };
}

// The timers below are started once per process, but call through `g`, which every evaluation of this module
// re-points, so after a dev hot reload they run the latest code (no duplicate timers, no restart needed).
const g = globalThis as unknown as { __dxStarted?: boolean; __dxTick?: () => void };
g.__dxTick = () => { refreshStale().catch((e) => console.error("[dx] refresh failed:", e.message)); };
/** Called once at server start (instrumentation.ts): keeps connected accounts' cache warm. */
export function startDx() {
  if (g.__dxStarted || process.env.DX_AUTO_REFRESH === "false") return;
  g.__dxStarted = true;
  const tick = () => g.__dxTick?.();
  setTimeout(tick, 15_000).unref?.();
  setInterval(tick, 30 * 60_000).unref?.();
}
