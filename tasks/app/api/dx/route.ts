import { DxError, connect, disconnect, refresh, status } from "@/lib/dx";
import { isLocal as local, localOnly } from "@/lib/localOnly";

// This route accepts DX tokens, so only same-machine requests are allowed (blocks other hosts and DNS rebinding).
const deny = () => localOnly("DX");
const err = (e: unknown) => Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: e instanceof DxError ? 400 : 500 });

export async function GET(req: Request) {
  if (!local(req)) return deny();
  try { return Response.json(await status(), { headers: { "cache-control": "no-store" } }); } catch (e) { return err(e); }
}

/**
 * POST { action: "connect", accountId, token, apiBase?, webBase?, confirm? }  — two-step: without confirm, reports the DX account only
 * POST { action: "disconnect", accountId }   — removes the Keychain item + link (does not revoke the token in DX)
 * POST { action: "refresh", accountId }      — re-fetch that account's DX summary
 */
export async function POST(req: Request) {
  if (!local(req)) return deny();
  const b = (await req.json().catch(() => ({}))) as {
    action?: string; accountId?: string; token?: string; apiBase?: string; webBase?: string; confirm?: { id: string; name: string };
  };
  if (!b.accountId) return Response.json({ error: "accountId is required" }, { status: 400 });
  try {
    if (b.action === "connect") return Response.json({ ok: true, ...(await connect({ accountId: b.accountId, token: b.token ?? "", apiBase: b.apiBase, webBase: b.webBase, confirm: b.confirm })) });
    if (b.action === "disconnect") { await disconnect(b.accountId); return Response.json({ ok: true }); }
    if (b.action === "refresh") return Response.json({ ok: true, summary: await refresh(b.accountId) });
    return Response.json({ error: "Unknown action" }, { status: 400 });
  } catch (e) { return err(e); }
}
