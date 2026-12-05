// macOS Keychain storage for DX tokens — server only. Tokens are written via `security -i` on stdin (never argv), read
// with `-w`, and never leave the server process except as DX_API_TOKEN in one `dx` child's env.
import { DxError, run } from "./cli";

const env = (k: string, d: string) => process.env[k]?.trim() || d;
export const SERVICE = () => env("DX_KEYCHAIN_SERVICE", "tasks-dx");
export const keychainOk = () => process.platform === "darwin";
const SAFE = /^[\x21-\x7e]+$/; // printable ASCII, no spaces
const QUOTE_SAFE = (s: string) => SAFE.test(s) && !/["\\]/.test(s);
export const ITEM_OK = /^[\w .@:-]+$/;
export const TOKEN_OK = (t: string) => /^[\x21-\x7e]{8,4096}$/.test(t) && !/["\\]/.test(t);

export function needKeychain() { if (!keychainOk()) throw new DxError("Token storage uses the macOS Keychain; this server isn't running on macOS."); }

export async function kcHas(item: string): Promise<boolean> {
  if (!keychainOk()) return false;
  try { return (await run("security", ["find-generic-password", "-s", SERVICE(), "-a", item])).code === 0; } catch { return false; }
}
export async function kcGet(item: string, label: string): Promise<string> {
  needKeychain();
  const r = await run("security", ["find-generic-password", "-s", SERVICE(), "-a", item, "-w"]);
  if (r.code === 44) throw new DxError(`No DX token saved for ${label}. Connect it in the app.`);
  if (r.code !== 0) throw new DxError(`Keychain read failed for ${label} (security exited ${r.code}).`);
  return r.out.trim();
}
/** `security -i` reads the command from stdin, so the token never appears in a process listing. */
export async function kcSet(item: string, token: string) {
  needKeychain();
  const svc = SERVICE();
  if (!QUOTE_SAFE(svc) || !ITEM_OK.test(item)) throw new DxError("Keychain service or item name contains unsupported characters.");
  if (!TOKEN_OK(token)) throw new DxError("That doesn't look like a DX token.");
  const r = await run("security", ["-i"], { input: `add-generic-password -U -s "${svc}" -a "${item}" -l "DX token: ${item}" -w "${token}"\n` });
  if (r.code !== 0 || /returned -?\d+/.test(r.err)) throw new DxError("Couldn't save the token to the Keychain.");
}
export async function kcDelete(item: string) {
  if (!keychainOk()) return;
  await run("security", ["delete-generic-password", "-s", SERVICE(), "-a", item]).catch(() => {});
}
