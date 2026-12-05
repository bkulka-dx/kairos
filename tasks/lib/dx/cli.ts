// DX CLI runner + command registry — server only. Every `dx` invocation in the app goes through `dx()` here.
//
// The registry is the allowlist: a command runs only if it has an entry, and only with the flags/positional that entry
// declares, each validated by kind. Entries are classed:
//   read       aggregates/config; may be cached
//   sensitive  customer free text (survey comments); never cached, never in the digest or benbot context
//   write      changes the customer's DX instance; only ever run from an approved proposal (lib/dx/proposals.ts)
//
// Tokens reach `dx` only as DX_API_TOKEN in that one child's env (never argv). Output and errors are redacted.
// Flag names and positional args are pinned to `dx` 0.14 (`dx <cmd> --help`).
import { spawn } from "child_process";
import { currentAi } from "../aiContext";

export class DxError extends Error {}

const env = (k: string, d: string) => process.env[k]?.trim() || d;
export const BIN = () => env("DX_CLI_BIN", "dx");

// ---------- process runner (no shell) ----------
export type Out = { code: number; out: string; err: string };
export function run(bin: string, args: string[], o: { env?: NodeJS.ProcessEnv; input?: string; timeout?: number; maxBytes?: number } = {}): Promise<Out> {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { env: o.env ?? process.env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    const max = o.maxBytes ?? 32e6;
    const t = setTimeout(() => p.kill("SIGKILL"), o.timeout ?? 30_000);
    p.stdout.on("data", (d) => { out += d; if (out.length > max) p.kill("SIGKILL"); });
    p.stderr.on("data", (d) => { err += d; if (err.length > 1e6) err = err.slice(-1e6); });
    p.on("error", (e) => { clearTimeout(t); reject(e); });
    p.on("close", (code) => { clearTimeout(t); resolve({ code: code ?? -1, out, err }); });
    p.stdin.end(o.input ?? "");
  });
}

// ---------- registry ----------
export type Kind = "read" | "sensitive" | "write";
/** Value kinds. `flag` = boolean switch (no value). `enum:a|b` = one of. */
export type ValKind = "id" | "ids" | "int" | "flag" | "text" | "emails" | "kv" | "sql" | `enum:${string}`;
export type Spec = {
  kind: Kind;
  flags?: Record<string, ValKind>;
  repeat?: string[];               // flags that may be given several times (value is an array)
  positional?: ValKind;            // single positional argument
  required?: string[];             // flag names (or "<arg>") that must be present
  ttl?: number;                    // cache minutes for reads (0 = never cache)
  destructive?: boolean;           // writes that delete/replace: need a second confirm
  stdin?: boolean;                 // writes that take a YAML/JSON body (`--from-stdin`)
  timeout?: number;                // seconds
  about: string;                   // one line, shown to the model
};

const FILTERS = { "team-ids": "ids", "snapshot-team-ids": "ids", "group-ids": "ids", "branch-ids": "ids", "attribute-ids": "ids" } as const;
const PAGE = { cursor: "id", limit: "int" } as const;
const ENTITY = { name: "text", description: "text", "owner-team-ids": "ids", "owner-user-emails": "emails", "owner-user-ids": "ids", property: "kv", alias: "kv" } as const;
const H = 60, D = 24 * 60;

export const REGISTRY = {
  // identity + diagnostics
  "auth whoami": { kind: "read", ttl: 0, about: "Account, token type and scopes the token reaches" },
  "doctor": { kind: "read", ttl: 0, timeout: 60, about: "Installation / network / auth diagnostics for this connection" },

  // snapshots (survey results — aggregates)
  "snapshots list": { kind: "read", ttl: H, about: "All snapshots (id, schedule, completion counts)" },
  "snapshots info": { kind: "read", ttl: H, flags: { id: "id" }, required: ["id"], about: "Results for one snapshot" },
  "snapshots snapshotTeams list": { kind: "read", ttl: 6 * H, flags: { id: "id" }, required: ["id"], about: "Teams in a snapshot (use ids as --snapshot-team-ids filters)" },
  "snapshots dxiScores list": { kind: "read", ttl: 6 * H, flags: { id: "id", ...FILTERS }, required: ["id"], about: "DXI score, optionally filtered by team/group/branch/attribute" },
  "snapshots driverScores list": { kind: "read", ttl: 6 * H, flags: { id: "id", ...FILTERS }, required: ["id"], about: "Driver scores with benchmarks and vs-previous" },
  "snapshots workflowScores list": { kind: "read", ttl: 6 * H, flags: { id: "id", ...FILTERS }, required: ["id"], about: "Workflow scores and details" },
  "snapshots impactScores list": { kind: "read", ttl: 6 * H, flags: { id: "id", ...FILTERS }, required: ["id"], about: "Impact scores" },
  "snapshots csatScores list": { kind: "read", ttl: 6 * H, flags: { id: "id", ...FILTERS }, required: ["id"], about: "CSAT scores for tools" },
  "snapshots allocationPercentages list": { kind: "read", ttl: 6 * H, flags: { id: "id", ...FILTERS }, required: ["id"], about: "Time allocation percentages" },
  "snapshots settings branches list": { kind: "read", ttl: H, about: "Snapshot branches (needs snapshots:admin)" },
  "snapshots settings configuration get": { kind: "read", ttl: H, about: "Snapshot schedule, nudges, lock state (needs snapshots:admin)" },
  "snapshots settings library get": { kind: "read", ttl: D, about: "Driver/workflow/CSAT catalog with branch selections (needs snapshots:admin)" },
  "attributeGroups list": { kind: "read", ttl: D, about: "Attribute groups and values (ids for --attribute-ids filters)" },

  // survey free text — on demand only
  "snapshots driverComments list": { kind: "sensitive", ttl: 0, flags: { id: "id", ...PAGE }, required: ["id"], about: "Driver comments (customer free text — not stored)" },
  "snapshots csatComments list": { kind: "sensitive", ttl: 0, flags: { id: "id", ...PAGE }, required: ["id"], about: "CSAT comments (customer free text — not stored)" },

  // scorecards
  "scorecards list": { kind: "read", ttl: H, flags: { ...PAGE, "include-unpublished": "flag", include: "ids" }, about: "Scorecards" },
  "scorecards info": { kind: "read", ttl: H, positional: "id", flags: { include: "ids" }, required: ["<arg>"], about: "One scorecard with levels and checks (--include core,owners,checks)" },

  // software catalog
  "catalog entityTypes list": { kind: "read", ttl: D, flags: { ...PAGE, include: "ids" }, about: "Catalog entity types" },
  "catalog relations list": { kind: "read", ttl: D, flags: PAGE, about: "Relation definitions between entity types" },
  "catalog entities list": { kind: "read", ttl: H, flags: { ...PAGE, type: "id", "search-term": "text", include: "ids" }, about: "Catalog entities (filter by type / search term)" },
  "catalog entities info": { kind: "read", ttl: H, positional: "id", flags: { include: "ids" }, required: ["<arg>"], about: "One catalog entity" },
  "catalog entities scorecards": { kind: "read", ttl: H, positional: "id", flags: { ...PAGE, "check-ids": "ids", "only-failing": "flag" }, required: ["<arg>"], about: "Scorecard report for an entity (--only-failing)" },
  "catalog entities tasks": { kind: "read", ttl: H, positional: "id", flags: PAGE, required: ["<arg>"], about: "Outstanding initiative tasks for an entity" },
  "catalog relationEdges list": { kind: "read", ttl: H, flags: { entity: "id", relation: "id", direction: "enum:outgoing|incoming", ...PAGE }, required: ["entity", "relation"], about: "Edges for an entity + relation" },

  // teams + users
  "teams list": { kind: "read", ttl: 6 * H, about: "All teams" },
  "teams info": { kind: "read", ttl: 6 * H, flags: { "team-id": "id", "reference-id": "id" }, about: "One team (by DX id or reference id)" },
  "teams findByMembers": { kind: "read", ttl: H, flags: { "team-emails": "emails" }, required: ["team-emails"], about: "Find a team from member emails" },
  "users linkableAccounts list": { kind: "read", ttl: H, flags: { source: "id", query: "text", "external-id": "id", "instance-id": "id" }, required: ["source"], about: "Accounts DX imported from a source (github, jira, cursor…)" },
  "users links list": { kind: "read", ttl: H, positional: "id", flags: { source: "id", page: "int", "page-size": "int" }, required: ["<arg>"], about: "Accounts linked to a DX user" },

  // data studio
  "studio query": { kind: "read", ttl: 15, positional: "sql", repeat: ["variable"], flags: { variable: "kv" }, required: ["<arg>"], timeout: 90, about: "Read-only Data Studio SQL (guarded: one SELECT/WITH, LIMIT enforced)" },
  "studio reports list": { kind: "read", ttl: H, flags: { ...PAGE, "search-term": "text" }, about: "Data Studio reports" },
  "studio reports info": { kind: "read", ttl: H, positional: "id", required: ["<arg>"], about: "One Data Studio report (includes its SQL)" },
  "studio variables list": { kind: "read", ttl: D, about: "Data Studio variables" },
  "studio variables info": { kind: "read", ttl: D, positional: "id", required: ["<arg>"], about: "One Data Studio variable" },

  // self-service workflows
  "workflows list": { kind: "read", ttl: H, flags: { scope: "enum:GLOBAL|ENTITY", "entity-identifier": "id" }, about: "Self-service workflows" },
  "workflowRuns info": { kind: "read", ttl: 0, positional: "id", required: ["<arg>"], about: "One workflow run" },

  // ---- writes: run only from an approved proposal ----
  "scorecards create": { kind: "write", stdin: true, about: "Create a scorecard from YAML/JSON" },
  "scorecards update": { kind: "write", stdin: true, positional: "id", required: ["<arg>"], about: "Update a scorecard from YAML/JSON" },
  "scorecards delete": { kind: "write", destructive: true, positional: "id", required: ["<arg>"], about: "Delete a scorecard" },
  "catalog entities upsert": { kind: "write", flags: { type: "id", identifier: "id", ...ENTITY }, repeat: ["property", "alias"], required: ["type", "identifier"], about: "Create or update a catalog entity" },
  "catalog entities update": { kind: "write", positional: "id", flags: ENTITY, repeat: ["property", "alias"], required: ["<arg>"], about: "Update a catalog entity" },
  "catalog entities delete": { kind: "write", destructive: true, positional: "id", required: ["<arg>"], about: "Delete a catalog entity" },
  "studio reports create": { kind: "write", stdin: true, about: "Create a Data Studio report" },
  "studio reports update": { kind: "write", stdin: true, positional: "id", required: ["<arg>"], about: "Update a Data Studio report" },
  "studio variables create": { kind: "write", stdin: true, about: "Create a Data Studio variable" },
  "studio variables update": { kind: "write", stdin: true, positional: "id", required: ["<arg>"], about: "Update a Data Studio variable" },
  "studio variables delete": { kind: "write", destructive: true, positional: "id", required: ["<arg>"], about: "Delete a Data Studio variable" },
  "workflowRuns trigger": { kind: "write", positional: "id", repeat: ["param"], flags: { entity: "id", param: "kv", "notify-approvers": "enum:true|false" }, required: ["<arg>"], timeout: 600, about: "Trigger a self-service workflow run" },
  "workflowRuns postMessage": { kind: "write", positional: "id", flags: { message: "text" }, required: ["<arg>", "message"], about: "Post a message to a workflow run" },
  "workflowRuns addLink": { kind: "write", positional: "id", flags: { url: "text", label: "text" }, required: ["<arg>", "url"], about: "Add a link to a workflow run" },
  "workflowRuns changeStatus": { kind: "write", positional: "id", flags: { status: "id" }, required: ["<arg>", "status"], about: "Change a workflow run's status" },
  "users links create": { kind: "write", positional: "id", flags: { source: "id", "account-id": "id" }, required: ["<arg>", "source", "account-id"], about: "Link one account to a DX user" },
  "users links delete": { kind: "write", positional: "id", flags: { source: "id", "account-id": "id" }, required: ["<arg>", "source", "account-id"], about: "Unlink one account from a DX user" },
  "users links set": { kind: "write", destructive: true, positional: "id", flags: { source: "id", "account-ids": "ids" }, required: ["<arg>", "source", "account-ids"], about: "Replace a user's linked accounts for a source" },
} as const satisfies Record<string, Spec>;

export type Cmd = keyof typeof REGISTRY;
export const spec = (cmd: string): Spec | undefined => (Object.hasOwn(REGISTRY, cmd) ? (REGISTRY as Record<string, Spec>)[cmd] : undefined);
export const commands = (kind?: Kind) => (Object.keys(REGISTRY) as Cmd[]).filter((c) => !kind || spec(c)!.kind === kind);

export type Args = { arg?: string; flags?: Record<string, string | number | boolean | string[] | undefined> };

// ---------- validation ----------
const ID = /^[\w.:@/-]{1,200}$/;
const noDash = (v: string) => !v.startsWith("-");
const CTRL = /[\u0000-\u0008\u000b-\u001f\u007f]/;
function check(kind: ValKind, v: unknown, what: string): string | null {
  const bad = (why: string) => { throw new DxError(`Invalid ${what}: ${why}`); };
  if (kind === "flag") { if (v === true || v === false) return null; bad("expected true/false"); }
  if (typeof v === "number") v = String(v);
  if (typeof v !== "string" || !v.trim()) bad("expected a value");
  const s = (v as string).trim();
  if (!noDash(s)) bad("may not start with '-'");
  switch (true) {
    case kind === "id": if (!ID.test(s)) bad("expected an id"); break;
    case kind === "ids": if (s.length > 4000 || !s.split(",").every((x) => ID.test(x.trim()))) bad("expected comma-separated ids"); return s.split(",").map((x) => x.trim()).join(",");
    case kind === "int": if (!/^\d{1,6}$/.test(s) || +s < 1) bad("expected a positive integer"); break;
    case kind === "emails": if (!s.split(",").every((x) => /^[^\s,@"]+@[^\s,@"]+\.[^\s,@"]+$/.test(x.trim())) || s.length > 4000) bad("expected comma-separated emails"); break;
    case kind === "kv": if (!/^[A-Za-z_][\w.-]{0,63}=/.test(s) || s.length > 2000 || CTRL.test(s)) bad("expected key=value"); break;
    case kind === "text": if (s.length > 500 || CTRL.test(s)) bad("too long or contains control characters"); break;
    case kind === "sql": if (s.length > 20_000) bad("query too long"); break; // content is checked by lib/dx/query.ts
    case kind.startsWith("enum:"): if (!kind.slice(5).split("|").includes(s)) bad(`expected one of ${kind.slice(5)}`); break;
  }
  return s;
}

/** Build argv for a registry command (without the global flags). Throws DxError on anything not allowed. Pure. */
export function buildArgs(cmd: string, a: Args = {}): string[] {
  const sp = spec(cmd);
  if (!sp) throw new DxError(`Command not allowed: dx ${cmd}`);
  const argv = cmd.split(" ");
  const given = new Set<string>();
  for (const [k, raw] of Object.entries(a.flags ?? {})) {
    if (raw === undefined || raw === null || raw === "") continue;
    const kind = sp.flags?.[k as keyof typeof sp.flags] as ValKind | undefined;
    if (!kind) throw new DxError(`dx ${cmd} doesn't take --${k}. Allowed: ${Object.keys(sp.flags ?? {}).map((f) => "--" + f).join(", ") || "(none)"}`);
    const vals = Array.isArray(raw) ? raw : [raw];
    if (vals.length > 1 && !sp.repeat?.includes(k)) throw new DxError(`--${k} can only be given once.`);
    if (vals.length > 50) throw new DxError(`Too many --${k} values.`);
    for (const v of vals) {
      const s = check(kind, v, `--${k}`);
      if (kind === "flag") { if (v === true) argv.push(`--${k}`); continue; }
      argv.push(`--${k}`, s!);
    }
    if (kind !== "flag" || raw === true) given.add(k);
  }
  if (a.arg !== undefined && a.arg !== "") {
    if (!sp.positional) throw new DxError(`dx ${cmd} takes no positional argument.`);
    argv.push("--", check(sp.positional, a.arg, "argument")!);
    given.add("<arg>");
  }
  const missing = (sp.required ?? []).filter((r) => !given.has(r));
  if (missing.length) throw new DxError(`dx ${cmd} needs ${missing.map((m) => (m === "<arg>" ? "an argument" : "--" + m)).join(", ")}.`);
  return argv;
}

// ---------- execution ----------
export type Ctx = { token: string; apiBase?: string; webBase?: string; extraEnv?: Record<string, string> };

export function cliEnv(c: Ctx): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env, DX_API_TOKEN: c.token };
  const api = c.apiBase || process.env.DX_API_BASE_URL, web = c.webBase || process.env.DX_WEB_BASE_URL;
  if (api) e.DX_API_BASE_URL = api; else delete e.DX_API_BASE_URL;
  if (web) e.DX_WEB_BASE_URL = web; else delete e.DX_WEB_BASE_URL;
  Object.assign(e, c.extraEnv);
  return e;
}
export const redact = (s: string, token: string) => (token ? s.split(token).join("•••") : s).replace(/\s+/g, " ").trim().slice(0, 300);

const SAFE_HDR = (s: string | undefined) => (s && /^[\w.:@/-]{1,120}$/.test(s) ? s : undefined);
/** Global flags so DX can attribute calls: which app feature / agent run (and model) made them. */
export function agentFlags(): string[] {
  const ai = currentAi();
  const name = SAFE_HDR(process.env.DX_AGENT_NAME?.trim()) ?? SAFE_HDR(`tasks${ai?.feature ? "-" + ai.feature : ai?.origin ? "-" + ai.origin : ""}`) ?? "tasks";
  const out = ["--json", "--agent", name];
  const model = SAFE_HDR(ai?.model), run = SAFE_HDR(ai?.run);
  if (model) out.push("--agent-model", model);
  if (run) out.push("--agent-session-id", run);
  return out;
}

export type RunInfo = { cmd: string; ms: number; ok: boolean; bytes: number; run?: string };
const listeners = new Set<(i: RunInfo) => void>();
/** Observe every dx call (usage counting / audit). */
export const onDxCall = (fn: (i: RunInfo) => void) => { listeners.add(fn); return () => listeners.delete(fn); };

/** Run a registry command and parse its JSON. `input` is only allowed for stdin writes. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function dx(c: Ctx, cmd: string, a: Args = {}, o: { input?: string; allowWrite?: boolean } = {}): Promise<any> {
  const sp = spec(cmd);
  if (!sp) throw new DxError(`Command not allowed: dx ${cmd}`);
  if (sp.kind === "write" && !o.allowWrite) throw new DxError(`dx ${cmd} changes the customer's DX instance; propose it with dx_propose_change instead.`);
  if (o.input !== undefined && !sp.stdin) throw new DxError(`dx ${cmd} doesn't take a body.`);
  const argv = [...agentFlags(), ...buildArgs(cmd, a)];
  if (sp.stdin) { if (o.input === undefined) throw new DxError(`dx ${cmd} needs a YAML/JSON body.`); argv.push("--from-stdin"); }
  const t0 = Date.now();
  let r: Out;
  try { r = await run(BIN(), argv, { env: cliEnv(c), timeout: (sp.timeout ?? 45) * 1000, input: o.input }); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new DxError(`DX CLI not found ("${BIN()}"). Install it with: npm install -g @get-dx/cli`);
    throw e;
  }
  const info: RunInfo = { cmd, ms: Date.now() - t0, ok: r.code === 0, bytes: r.out.length, run: currentAi()?.run };
  listeners.forEach((f) => { try { f(info); } catch {} });
  if (r.code !== 0) throw new DxError(`dx ${cmd}: ${redact(r.err || r.out, c.token) || `exited ${r.code}`}`);
  if (!r.out.trim()) return null;
  try { return JSON.parse(r.out); } catch { throw new DxError(`dx ${cmd}: unexpected (non-JSON) output`); }
}

let cliInfo: { at: number; v: { ok: boolean; version?: string; error?: string } } | null = null;
export async function cliStatus() {
  if (cliInfo && Date.now() - cliInfo.at < 5 * 60_000) return cliInfo.v;
  let v: { ok: boolean; version?: string; error?: string };
  try {
    const r = await run(BIN(), ["--version"], { timeout: 10_000 });
    v = r.code === 0 ? { ok: true, version: r.out.trim().split("\n")[0] } : { ok: false, error: redact(r.err || r.out, "") };
  } catch (e) {
    v = { ok: false, error: (e as NodeJS.ErrnoException).code === "ENOENT" ? `"${BIN()}" not found — npm install -g @get-dx/cli` : String(e) };
  }
  cliInfo = { at: Date.now(), v };
  return v;
}

/** Parse `dx auth whoami --json` (field names vary by token type). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function identity(j: any) {
  const a = j?.account ?? j?.data?.account ?? j?.organization ?? j;
  const id = String(a?.id ?? a?.account_id ?? j?.account_id ?? "").trim();
  const name = String(a?.name ?? a?.account_name ?? j?.account_name ?? "").trim();
  if (!id && !name) throw new DxError("Couldn't read the DX account from `dx auth whoami`.");
  return { id: id || name, name: name || id, tokenType: (j?.token_type ?? j?.tokenType ?? j?.type ?? null) as string | null };
}
