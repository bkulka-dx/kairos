// Staff Tools adapter — server only. One staff-scoped DX token (Keychain item DX_STAFF_KEYCHAIN_ACCOUNT, default
// "staff") lets the app read DX for customer accounts that have no org token of their own, through the same dx CLI
// registry. How a staff token selects a customer account is set by DX_STAFF_TARGET (see docs/dx-integration-plan.md):
//
//   env:NAME            set env NAME=<the account's DX id> for that dx process (e.g. env:DX_ACCOUNT_ID)
//   base:https://…{id}… use this API base URL with {id} = the account's DX id (per-account host or path)
//
// Unset = staff reads are off (the app says so). Every targeted call is verified: `dx auth whoami` under the target must
// report the account's DX id (or Staff Tools id), or nothing runs. Writes through the staff token are refused unless
// DX_STAFF_WRITES=true; they still go through approved proposals.
import { promises as fs } from "fs";
import path from "path";
import type { Account } from "../model";
import { dx, DxError, identity, type Ctx } from "./cli";
import { ITEM_OK, TOKEN_OK, kcDelete, kcGet, kcHas, kcSet } from "./tokens";

const env = (k: string, d = "") => process.env[k]?.trim() || d;
const ITEM = () => { const i = env("DX_STAFF_KEYCHAIN_ACCOUNT", "staff"); if (!ITEM_OK.test(i)) throw new DxError("DX_STAFF_KEYCHAIN_ACCOUNT has unsupported characters."); return i; };
const META = () => path.join(path.dirname(process.env.TASKS_FILE || path.join(process.cwd(), "data", "tasks.json")), "dx-staff.json");
export const staffWrites = () => process.env.DX_STAFF_WRITES === "true";

/** Not secret: who the staff token is, and its hosts. The token itself is only in the Keychain. */
export type StaffMeta = { who: { id: string; name: string; tokenType?: string | null }; apiBase?: string; webBase?: string; connectedAt: number };
async function readMeta(): Promise<StaffMeta | null> { try { return JSON.parse(await fs.readFile(/*turbopackIgnore: true*/ META(), "utf8")); } catch { return null; } }

export type Target = { kind: "env"; name: string } | { kind: "base"; template: string };
/** Parse DX_STAFF_TARGET. Pure. */
export function parseTarget(v: string | undefined): Target | null {
  const s = v?.trim();
  if (!s) return null;
  const m = s.match(/^env:([A-Z_][A-Z0-9_]{1,63})$/);
  if (m) {
    if (/^(DX_API_TOKEN|PATH|HOME|NODE_OPTIONS)$/.test(m[1])) throw new DxError(`DX_STAFF_TARGET can't set ${m[1]}.`);
    return { kind: "env", name: m[1] };
  }
  const b = s.match(/^base:(https:\/\/[\w.{}-]+(:\d+)?(\/[\w./{}-]*)?)$/);
  if (b && b[1].includes("{id}")) return { kind: "base", template: b[1] };
  throw new DxError(`DX_STAFF_TARGET should be "env:NAME" or "base:https://…{id}…" (got "${s}").`);
}
/** The DX id a staff call targets for this account. */
export const targetId = (a: Pick<Account, "dx">) => a.dx?.accountId?.trim() || a.dx?.staffId?.trim() || "";
/** Apply a target to a staff context for one account. Pure. */
export function targeted(base: Ctx, t: Target, id: string): Ctx {
  if (!/^[\w.:-]{1,120}$/.test(id)) throw new DxError("This account's DX id has unsupported characters.");
  if (t.kind === "env") return { ...base, extraEnv: { ...base.extraEnv, [t.name]: id } };
  return { ...base, apiBase: t.template.replaceAll("{id}", encodeURIComponent(id)) };
}

export async function staffStatus() {
  const meta = await readMeta();
  let target: string | null = null, targetError: string | null = null;
  try { const t = parseTarget(process.env.DX_STAFF_TARGET); target = t ? (t.kind === "env" ? `env:${t.name}` : `base:${t.template}`) : null; } catch (e) { targetError = (e as Error).message; }
  const token = meta ? await kcHas(ITEM()).catch(() => false) : false;
  return { connected: !!meta && token, who: meta?.who ?? null, connectedAt: meta?.connectedAt ?? null, target, targetError, writes: staffWrites() };
}
/** Staff reads are possible for this account: token connected, target configured, and an id to target. */
export async function staffReady(a?: Account): Promise<boolean> {
  try { if (!parseTarget(process.env.DX_STAFF_TARGET)) return false; } catch { return false; }
  if (a && !targetId(a)) return false;
  return !!(await readMeta()) && (await kcHas(ITEM()).catch(() => false));
}

/** A context that reaches `a` through the staff token. Throws a clear error when staff access isn't set up. */
export async function staffCtx(a: Account): Promise<Ctx> {
  const meta = await readMeta();
  if (!meta) throw new DxError(`${a.name} has no org token, and no staff token is connected (Settings → DX → Staff token).`);
  const t = parseTarget(process.env.DX_STAFF_TARGET);
  if (!t) throw new DxError(`${a.name} has no org token. The staff token is connected, but DX_STAFF_TARGET isn't set, so it can't select a customer account yet.`);
  const id = targetId(a);
  if (!id) throw new DxError(`${a.name} has no DX account id or Staff Tools id to target. Add its Staff Tools link on the account page.`);
  return targeted({ token: await kcGet(ITEM(), "the staff token"), apiBase: meta.apiBase, webBase: meta.webBase }, t, id);
}

const cleanBase = (u?: string) => {
  const v = u?.trim().replace(/\/+$/, "");
  if (!v) return undefined;
  if (!/^https:\/\/[\w.-]+(:\d+)?(\/[\w./-]*)?$/.test(v)) throw new DxError(`Not a valid https URL: ${v}`);
  return v;
};

/** Two-step, like account tokens: without confirm, only reports who the token is; with confirm, saves it. */
export async function connectStaff(o: { token: string; apiBase?: string; webBase?: string; confirm?: { id: string; name: string } }) {
  const token = o.token?.trim();
  if (!token || !TOKEN_OK(token)) throw new DxError("That doesn't look like a DX token.");
  const apiBase = cleanBase(o.apiBase), webBase = cleanBase(o.webBase);
  const who = identity(await dx({ token, apiBase, webBase }, "auth whoami"));
  if (!o.confirm) return { pending: true as const, who };
  if (o.confirm.id !== who.id || o.confirm.name !== who.name) throw new DxError("The token now reports a different identity than the one you confirmed. Nothing was saved.");
  await kcSet(ITEM(), token);
  const meta: StaffMeta = { who, apiBase, webBase, connectedAt: Date.now() };
  await fs.mkdir(path.dirname(META()), { recursive: true });
  await fs.writeFile(/*turbopackIgnore: true*/ META(), JSON.stringify(meta, null, 2));
  return { pending: false as const, who };
}

/** Removes the Keychain item and the metadata. Does not revoke the token in DX. */
export async function disconnectStaff() {
  await kcDelete(ITEM());
  await fs.rm(/*turbopackIgnore: true*/ META(), { force: true });
}
