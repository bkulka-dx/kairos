// Staged DX writes — server only. benbot (or a skill) drafts a change with dx_propose_change; it is saved here as a
// pending proposal with the current state and a diff. Nothing reaches the customer's DX instance until the user
// approves it in the app (POST /api/dx { action: "apply" }, local only, never via MCP). Apply re-verifies the token,
// re-reads the current state and refuses if it drifted since the proposal (status "stale"), runs the write once (no
// retries), re-reads to confirm, and appends to data/dx-audit.jsonl.
import { createHash, randomUUID } from "crypto";
import { promises as fs } from "fs";
import path from "path";
import { DATA_DIR, dxRead, dxWriteApproved } from "../dx";
import { load } from "../serverStore";
import { buildArgs, commands, DxError, spec, type Args } from "./cli";

export type ProposalStatus = "pending" | "applied" | "rejected" | "failed" | "stale";
export type Proposal = {
  id: string; accountId: string; account: string;
  command: string; arg?: string; flags?: Args["flags"]; body?: string;
  reason: string; destructive: boolean;
  createdAt: number; run?: string; origin?: string;
  before: unknown; beforeHash: string | null; readCmd: string | null; diff: string;
  status: ProposalStatus; decidedAt?: number; result?: unknown; after?: unknown; error?: string;
};

const FILE = () => path.join(DATA_DIR, "dx-proposals.json");
const AUDIT = () => path.join(DATA_DIR, "dx-audit.jsonl");
const KEEP = 300;

let chain: Promise<unknown> = Promise.resolve();
async function readAll(): Promise<Proposal[]> { try { return JSON.parse(await fs.readFile(/*turbopackIgnore: true*/ FILE(), "utf8")); } catch { return []; } }
function edit<T>(fn: (all: Proposal[]) => { all: Proposal[]; out: T }): Promise<T> {
  const p = chain.then(async () => {
    const { all, out } = fn(await readAll());
    const keep = all.length > KEEP ? [...all.filter((x) => x.status === "pending"), ...all.filter((x) => x.status !== "pending").slice(-KEEP)] : all;
    await fs.mkdir(DATA_DIR, { recursive: true });
    const tmp = `${FILE()}.${process.pid}.tmp`;
    await fs.writeFile(/*turbopackIgnore: true*/ tmp, JSON.stringify(keep, null, 2));
    await fs.rename(tmp, FILE());
    return out;
  });
  chain = p.catch(() => {});
  return p;
}
async function audit(line: Record<string, unknown>) {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.appendFile(/*turbopackIgnore: true*/ AUDIT(), JSON.stringify({ at: new Date().toISOString(), ...line }) + "\n");
}

/** Which read shows the current state a write would change (for the diff and the drift check). Pure. */
export function readFor(cmd: string, a: Args): { cmd: string; args: Args } | null {
  const id = a.arg;
  const f = a.flags ?? {};
  switch (cmd) {
    case "scorecards update": case "scorecards delete": return id ? { cmd: "scorecards info", args: { arg: id, flags: { include: "core,owners,checks" } } } : null;
    case "catalog entities update": case "catalog entities delete": return id ? { cmd: "catalog entities info", args: { arg: id } } : null;
    case "catalog entities upsert": return typeof f.identifier === "string" ? { cmd: "catalog entities info", args: { arg: f.identifier } } : null;
    case "studio reports update": return id ? { cmd: "studio reports info", args: { arg: id } } : null;
    case "studio variables update": case "studio variables delete": return id ? { cmd: "studio variables info", args: { arg: id } } : null;
    case "users links create": case "users links set": case "users links delete":
      return id ? { cmd: "users links list", args: { arg: id, flags: typeof f.source === "string" ? { source: f.source } : {} } } : null;
    case "workflowRuns postMessage": case "workflowRuns addLink": case "workflowRuns changeStatus": return id ? { cmd: "workflowRuns info", args: { arg: id } } : null;
    default: return null; // creates and triggers have no prior state
  }
}

/** Stable JSON (sorted keys) so the drift check ignores key order. Volatile timestamps are dropped. */
export function stable(v: unknown): string {
  const norm = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(norm);
    if (x && typeof x === "object") {
      return Object.fromEntries(Object.keys(x as object).sort().filter((k) => !/^(fetched_at|requested_at|server_time|request_id)$/.test(k)).map((k) => [k, norm((x as Record<string, unknown>)[k])]));
    }
    return x;
  };
  return JSON.stringify(norm(v), null, 2);
}
const hash = (v: unknown) => createHash("sha256").update(stable(v)).digest("hex").slice(0, 16);

/** Small line diff (LCS) for the approval card: "-"/"+"/" " lines with 2 lines of context, gaps elided. Pure. */
export function lineDiff(before: string, after: string, ctx = 2): string {
  const a = before ? before.split("\n") : [], b = after.split("\n");
  if (a.length * b.length > 4e6) return `(too large to diff: ${a.length} → ${b.length} lines)\n` + b.map((l) => "+ " + l).join("\n");
  const L = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const ops: [" " | "-" | "+", string][] = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { ops.push([" ", a[i]]); i++; j++; }
    else if (i < a.length && (j >= b.length || L[i + 1][j] >= L[i][j + 1])) ops.push(["-", a[i++]]);
    else ops.push(["+", b[j++]]);
  }
  const keep = ops.map((o, k) => o[0] !== " " || ops.slice(Math.max(0, k - ctx), k + ctx + 1).some((x) => x[0] !== " "));
  const out: string[] = [];
  ops.forEach((o, k) => { if (keep[k]) out.push(`${o[0]} ${o[1]}`); else if (keep[k - 1] !== false || k === 0) out.push("  …"); });
  return out.join("\n");
}

/** What the change would look like, for the approval card. Pure. */
export function describe(cmd: string, a: Args, body: string | undefined, before: unknown): string {
  const argv = buildArgs(cmd, a).filter((x) => x !== "--").join(" ");
  const head = `dx ${argv}${body !== undefined ? " --from-stdin" : ""}`;
  if (body !== undefined) {
    const was = before === null || before === undefined ? "" : stable(before);
    return `${head}\n\n${was ? "Current state (JSON) → proposed body:\n" : "New object:\n"}${lineDiff(was, body.replace(/\n$/, ""))}`;
  }
  const fl = Object.entries(a.flags ?? {}).filter(([, v]) => v !== undefined && v !== false).map(([k, v]) => `  --${k} ${Array.isArray(v) ? v.join(" / ") : v}`);
  return `${head}${fl.length ? "\n\nSets:\n" + fl.join("\n") : ""}${before !== null && before !== undefined ? `\n\nCurrent state:\n${stable(before).slice(0, 6000)}` : ""}`;
}

/** Stage a write. Validates it fully and captures the current state; never runs the write. */
export async function propose(o: { accountId: string; command: string; arg?: string; flags?: Args["flags"]; body?: string; reason: string; run?: string; origin?: string }): Promise<Proposal> {
  const sp = spec(o.command);
  if (!sp || sp.kind !== "write") throw new DxError(`Not a DX write command: ${o.command}. Allowed: ${commands("write").join(", ")}.`);
  const args: Args = { arg: o.arg, flags: o.flags };
  buildArgs(o.command, args); // throws on anything invalid
  if (sp.stdin && !o.body?.trim()) throw new DxError(`dx ${o.command} needs a YAML/JSON body.`);
  if (!sp.stdin && o.body) throw new DxError(`dx ${o.command} doesn't take a body; pass flags instead.`);
  if (o.body && o.body.length > 200_000) throw new DxError("Body too large.");
  if (!o.reason?.trim()) throw new DxError("Say why (reason) — it's shown to the user on the approval card.");
  const s = await load();
  const acct = s.accounts.find((x) => x.id === o.accountId);
  if (!acct) throw new DxError("Unknown account.");
  const rf = readFor(o.command, args);
  let before: unknown = null;
  if (rf) {
    try { before = (await dxRead(acct.id, rf.cmd, rf.args, { fresh: true })).data; }
    catch (e) { if (!/upsert/.test(o.command)) throw new DxError(`Couldn't read the current state (${(e as Error).message}); nothing was staged.`); }
  }
  const p: Proposal = {
    id: "dxp_" + randomUUID().slice(0, 8), accountId: acct.id, account: acct.name,
    command: o.command, arg: o.arg, flags: o.flags, body: o.body, reason: o.reason.trim().slice(0, 1000), destructive: !!sp.destructive,
    createdAt: Date.now(), run: o.run, origin: o.origin,
    before, beforeHash: rf ? hash(before) : null, readCmd: rf?.cmd ?? null, diff: describe(o.command, args, o.body, before),
    status: "pending",
  };
  await edit((all) => ({ all: [...all, p], out: null }));
  await audit({ event: "proposed", id: p.id, account: acct.name, command: p.command, arg: p.arg ?? null, run: p.run ?? null, destructive: p.destructive });
  return p;
}

export async function listProposals(o: { accountId?: string; status?: ProposalStatus } = {}): Promise<Proposal[]> {
  return (await readAll()).filter((p) => (!o.accountId || p.accountId === o.accountId) && (!o.status || p.status === o.status)).reverse();
}
export async function getProposal(id: string) { return (await readAll()).find((p) => p.id === id) ?? null; }

const decide = (id: string, patch: Partial<Proposal>) => edit((all) => {
  const i = all.findIndex((x) => x.id === id);
  if (i < 0) throw new DxError("Unknown proposal.");
  const next = { ...all[i], ...patch, decidedAt: Date.now() };
  return { all: all.map((x, j) => (j === i ? next : x)), out: next };
});

export async function rejectProposal(id: string): Promise<Proposal> {
  const p = await getProposal(id);
  if (!p) throw new DxError("Unknown proposal.");
  if (p.status !== "pending") throw new DxError(`This proposal is already ${p.status}.`);
  const out = await decide(id, { status: "rejected" });
  await audit({ event: "rejected", id, account: p.account, command: p.command });
  return out;
}

const inflight = new Set<string>();
/** Run an approved proposal once. Destructive ones need `confirmDestructive`. Called from the app UI only. */
export async function applyProposal(id: string, o: { confirmDestructive?: boolean } = {}): Promise<Proposal> {
  if (inflight.has(id)) throw new DxError("This proposal is already being applied.");
  inflight.add(id);
  try {
    const p = await getProposal(id);
    if (!p) throw new DxError("Unknown proposal.");
    if (p.status !== "pending") throw new DxError(`This proposal is already ${p.status}.`);
    if (p.destructive && !o.confirmDestructive) throw new DxError("This change deletes or replaces data in DX. Confirm it to apply.");
    const args: Args = { arg: p.arg, flags: p.flags };
    if (p.readCmd) {
      const rf = readFor(p.command, args)!;
      let now: unknown = null;
      try { now = (await dxRead(p.accountId, rf.cmd, rf.args, { fresh: true })).data; } catch (e) { if (!/upsert/.test(p.command)) throw e; }
      if (hash(now) !== p.beforeHash) {
        const out = await decide(id, { status: "stale", error: "The object changed in DX since this was proposed. Ask benbot to re-draft it." });
        await audit({ event: "stale", id, account: p.account, command: p.command });
        return out;
      }
    }
    const t0 = Date.now();
    try {
      const result = await dxWriteApproved(p.accountId, p.command, args, p.body);
      let after: unknown;
      const rf = readFor(p.command, args);
      if (rf && !p.destructive) after = await dxRead(p.accountId, rf.cmd, rf.args, { fresh: true }).then((r) => r.data).catch(() => undefined);
      const out = await decide(id, { status: "applied", result, after });
      await audit({ event: "applied", id, account: p.account, command: p.command, arg: p.arg ?? null, ms: Date.now() - t0, run: p.run ?? null });
      return out;
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      const out = await decide(id, { status: "failed", error });
      await audit({ event: "failed", id, account: p.account, command: p.command, error, ms: Date.now() - t0 });
      return out;
    }
  } finally { inflight.delete(id); }
}

/** Recent audit lines, newest first. */
export async function auditLog(limit = 100): Promise<Record<string, unknown>[]> {
  const raw = await fs.readFile(/*turbopackIgnore: true*/ AUDIT(), "utf8").catch(() => "");
  return raw.trim().split("\n").filter(Boolean).slice(-limit).reverse().map((l) => { try { return JSON.parse(l); } catch { return { bad: l.slice(0, 200) }; } });
}
