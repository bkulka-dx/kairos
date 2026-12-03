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
// (never argv, never data/, never the browser or MCP). Only the read commands in READ can run. Every refresh re-checks
// `dx auth whoami` against the account verified at connect time and stops on a mismatch. Only aggregates are fetched —
// never snapshot comments.
import { spawn } from "child_process";
import { promises as fs } from "fs";
import path from "path";
import type { Account, Health, State } from "./model";
import {
  DEFAULT_STAFF_URL, DEFAULT_WEB_URL, dxSignals, healthHint, isConnected, staffLink,
  type DxAccountStatus, type DxDriver, type DxLink, type DxSnapshot, type DxStatus, type DxSummary, type DxThresholds,
} from "./dxShared";
import { load, mutate } from "./serverStore";

const env = (k: string, d: string) => process.env[k]?.trim() || d;
const num = (k: string, d: number) => { const n = Number(process.env[k]); return Number.isFinite(n) && process.env[k] !== "" ? n : d; };
const BIN = () => env("DX_CLI_BIN", "dx");
const SERVICE = () => env("DX_KEYCHAIN_SERVICE", "tasks-dx");
export const STAFF_URL = () => env("DX_STAFF_URL", DEFAULT_STAFF_URL);
const CACHE_MS = () => num("DX_CACHE_HOURS", 6) * 36e5;
export const thresholds = (): DxThresholds => ({
  lowParticipation: num("DX_LOW_PARTICIPATION", 0.6), dxiDrop: num("DX_DXI_DROP", 2),
  driverDrop: num("DX_DRIVER_DROP", 5), staleDays: num("DX_SNAPSHOT_STALE_DAYS", 180),
});
const inDigest = () => process.env.DX_IN_DIGEST === "true";

export class DxError extends Error {}

// ---------- process runner (no shell) ----------
type Out = { code: number; out: string; err: string };
function run(bin: string, args: string[], o: { env?: NodeJS.ProcessEnv; input?: string; timeout?: number } = {}): Promise<Out> {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { env: o.env ?? process.env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    const t = setTimeout(() => p.kill("SIGKILL"), o.timeout ?? 30_000);
    p.stdout.on("data", (d) => { out += d; if (out.length > 32e6) p.kill("SIGKILL"); });
    p.stderr.on("data", (d) => { err += d; });
    p.on("error", (e) => { clearTimeout(t); reject(e); });
    p.on("close", (code) => { clearTimeout(t); resolve({ code: code ?? -1, out, err }); });
    p.stdin.end(o.input ?? "");
  });
}

// ---------- Keychain ----------
const keychainOk = () => process.platform === "darwin";
const SAFE = /^[\x21-\x7e]+$/; // printable ASCII, no spaces
const QUOTE_SAFE = (s: string) => SAFE.test(s) && !/["\\]/.test(s);

function itemName(a: Account, dx: DxLink | undefined = a.dx) {
  const vars: Record<string, string> = { accountId: a.id, dxId: dx?.accountId ?? "", staffId: dx?.staffId ?? "", name: a.name };
  const name = env("DX_KEYCHAIN_ACCOUNT", "{accountId}").replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "");
  if (!name || !/^[\w .@:-]+$/.test(name)) throw new DxError(`DX_KEYCHAIN_ACCOUNT produced an unusable Keychain item name for ${a.name}.`);
  return name;
}
function needKeychain() { if (!keychainOk()) throw new DxError("Token storage uses the macOS Keychain; this server isn't running on macOS."); }

async function hasToken(a: Account): Promise<boolean> {
  if (!keychainOk()) return false;
  try { return (await run("security", ["find-generic-password", "-s", SERVICE(), "-a", itemName(a)])).code === 0; } catch { return false; }
}
async function getToken(a: Account): Promise<string> {
  needKeychain();
  const r = await run("security", ["find-generic-password", "-s", SERVICE(), "-a", itemName(a), "-w"]);
  if (r.code === 44) throw new DxError(`No DX token saved for ${a.name}. Connect it from the account page.`);
  if (r.code !== 0) throw new DxError(`Keychain read failed for ${a.name} (security exited ${r.code}).`);
  return r.out.trim();
}
/** `security -i` reads the command from stdin, so the token never appears in a process listing. */
async function setToken(a: Account, dx: DxLink, token: string) {
  needKeychain();
  const svc = SERVICE(), item = itemName(a, dx);
  if (!QUOTE_SAFE(svc) || !/^[\w .@:-]+$/.test(item)) throw new DxError("Keychain service or item name contains unsupported characters.");
  const r = await run("security", ["-i"], { input: `add-generic-password -U -s "${svc}" -a "${item}" -l "DX token: ${item}" -w "${token}"\n` });
  if (r.code !== 0 || /returned -?\d+/.test(r.err)) throw new DxError("Couldn't save the token to the Keychain.");
}
async function deleteToken(a: Account) {
  if (!keychainOk()) return;
  await run("security", ["delete-generic-password", "-s", SERVICE(), "-a", itemName(a)]).catch(() => {});
}

// ---------- DX CLI (read-only allowlist) ----------
const READ = ["auth whoami", "snapshots list", "snapshots driverScores list", "snapshots dxiScores list", "scorecards list"] as const;
type ReadCmd = (typeof READ)[number];
type Ctx = { token: string; apiBase?: string; webBase?: string };

function cliEnv(c: Ctx): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env, DX_API_TOKEN: c.token };
  const api = c.apiBase || process.env.DX_API_BASE_URL, web = c.webBase || process.env.DX_WEB_BASE_URL;
  if (api) e.DX_API_BASE_URL = api; else delete e.DX_API_BASE_URL;
  if (web) e.DX_WEB_BASE_URL = web; else delete e.DX_WEB_BASE_URL;
  return e;
}
const redact = (s: string, token: string) => (token ? s.split(token).join("•••") : s).replace(/\s+/g, " ").trim().slice(0, 300);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function dx(c: Ctx, cmd: ReadCmd, flags: Record<string, string> = {}): Promise<any> {
  if (!READ.includes(cmd)) throw new DxError(`Command not allowed: dx ${cmd}`);
  const args = [...cmd.split(" ")];
  for (const [k, v] of Object.entries(flags)) {
    if (!/^[a-z][\w-]*$/i.test(k) || !/^[\w.,:-]+$/.test(v)) throw new DxError("Invalid CLI argument.");
    args.push(`--${k}`, v);
  }
  args.push("--json");
  let r: Out;
  try { r = await run(BIN(), args, { env: cliEnv(c), timeout: 45_000 }); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new DxError(`DX CLI not found ("${BIN()}"). Install it with: npm install -g @get-dx/cli`);
    throw e;
  }
  if (r.code !== 0) throw new DxError(`dx ${cmd}: ${redact(r.err || r.out, c.token) || `exited ${r.code}`}`);
  try { return JSON.parse(r.out); } catch { throw new DxError(`dx ${cmd}: unexpected (non-JSON) output`); }
}

let cliInfo: { at: number; v: DxStatus["cli"] } | null = null;
async function cliStatus(): Promise<DxStatus["cli"]> {
  if (cliInfo && Date.now() - cliInfo.at < 5 * 60_000) return cliInfo.v;
  let v: DxStatus["cli"];
  try {
    const r = await run(BIN(), ["--version"], { timeout: 10_000 });
    v = r.code === 0 ? { ok: true, version: r.out.trim().split("\n")[0] } : { ok: false, error: redact(r.err || r.out, "") };
  } catch (e) {
    v = { ok: false, error: (e as NodeJS.ErrnoException).code === "ENOENT" ? `"${BIN()}" not found — npm install -g @get-dx/cli` : String(e) };
  }
  cliInfo = { at: Date.now(), v };
  return v;
}

// ---------- parsing (defensive: field names follow the DX Web API, with fallbacks) ----------
/* eslint-disable @typescript-eslint/no-explicit-any */
const r1 = (x: number) => Math.round(x * 10) / 10;
const n = (v: any): number | null => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const list = (j: any, ...keys: string[]): any[] => {
  if (Array.isArray(j)) return j;
  for (const k of keys) { if (Array.isArray(j?.[k])) return j[k]; if (Array.isArray(j?.data?.[k])) return j.data[k]; }
  return Array.isArray(j?.data) ? j.data : [];
};
function identity(j: any) {
  const a = j?.account ?? j?.data?.account ?? j?.organization ?? j;
  const id = String(a?.id ?? a?.account_id ?? j?.account_id ?? "").trim();
  const name = String(a?.name ?? a?.account_name ?? j?.account_name ?? "").trim();
  if (!id && !name) throw new DxError("Couldn't read the DX account from `dx auth whoami`.");
  return { id: id || name, name: name || id, tokenType: (j?.token_type ?? j?.tokenType ?? j?.type ?? null) as string | null };
}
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

/** Check that the token still reaches the account verified at connect time. */
function verify(a: Account, who: { id: string; name: string }) {
  const want = a.dx;
  if (!want?.accountId) throw new DxError(`${a.name} isn't connected to DX.`);
  if (want.accountId !== who.id) throw new DxError(`Verification failed: the saved token for ${a.name} now reaches "${who.name}" (${who.id}), expected "${want.accountName}" (${want.accountId}). Stopped.`);
}

async function fetchSummary(a: Account): Promise<DxSummary> {
  const c: Ctx = { token: await getToken(a), apiBase: a.dx?.apiBase, webBase: a.dx?.webBase };
  const who = identity(await dx(c, "auth whoami"));
  verify(a, who);
  const errors: string[] = [];
  const soft = <T,>(p: Promise<T>): Promise<T | null> => p.catch((e) => { errors.push(e instanceof Error ? e.message : String(e)); return null; });

  const [snapsJ, cards] = await Promise.all([soft(dx(c, "snapshots list")), soft(dx(c, "scorecards list"))]);
  const snaps = list(snapsJ, "snapshots").filter((s) => !s?.deleted_at).map(snap).sort((x, y) => when(y).localeCompare(when(x)));
  const done = snaps.filter((s) => s.completedAt);
  const latest = done[0] ?? null, previous = done[1] ?? null;

  let drv: DxDriver[] = [], dxi: DxSummary["dxi"] = null;
  if (latest) {
    const [d1, d0, x1, x0] = await Promise.all([
      soft(dx(c, "snapshots driverScores list", { id: latest.id })), previous ? soft(dx(c, "snapshots driverScores list", { id: previous.id })) : null,
      soft(dx(c, "snapshots dxiScores list", { id: latest.id })), previous ? soft(dx(c, "snapshots dxiScores list", { id: previous.id })) : null,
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

const TOKEN = /^[\x21-\x7e]{8,4096}$/;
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
  if (!token || !TOKEN.test(token) || /["\\]/.test(token)) throw new DxError("That doesn't look like a DX token.");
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
  await editCache((c) => { const n = { ...c }; delete n[a.id]; return n; });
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
  await editCache((c) => { const n = { ...c }; delete n[accountId]; return n; });
}

/** For the Slack digest: bad signals per account, from cache only (opt-in via DX_IN_DIGEST=true). */
export async function digestSignals(S: State): Promise<{ name: string; health: Health; signals: string[] }[]> {
  if (!inDigest()) return [];
  const c = await readCache(), t = thresholds();
  return S.accounts.filter(isConnected).map((a) => ({
    name: a.name, health: a.health, signals: dxSignals(c[a.id]?.summary, t).filter((x) => x.tone === "bad" || x.kind === "results" || x.kind === "open").map((x) => x.text),
  })).filter((x) => x.signals.length);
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
