import { DxError, connect, disconnect, refresh, status } from "@/lib/dx";
import { connectStaff, disconnectStaff, staffStatus } from "@/lib/dx/staff";
import { applyProposal, auditLog, getProposal, listProposals, rejectProposal, type ProposalStatus } from "@/lib/dx/proposals";
import { isLocal as local, localOnly } from "@/lib/localOnly";

// This route accepts DX tokens and applies approved DX writes, so only same-machine requests are allowed (blocks other
// hosts and DNS rebinding). Applying a proposal is only possible here — never through MCP.
const deny = () => localOnly("DX");
const err = (e: unknown) => Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: e instanceof DxError ? 400 : 500 });
const NS = { headers: { "cache-control": "no-store" } };

/**
 * GET                              — status for every account
 * GET ?proposal=<id>               — one staged DX change
 * GET ?proposals=1[&accountId=&status=] — staged DX changes, newest first
 * GET ?audit=1                     — recent DX write audit lines
 */
export async function GET(req: Request) {
  if (!local(req)) return deny();
  const q = new URL(req.url).searchParams;
  try {
    if (q.get("proposal")) { const p = await getProposal(q.get("proposal")!); return p ? Response.json(p, NS) : Response.json({ error: "Unknown proposal" }, { status: 404 }); }
    if (q.get("proposals")) return Response.json(await listProposals({ accountId: q.get("accountId") || undefined, status: (q.get("status") || undefined) as ProposalStatus | undefined }), NS);
    if (q.get("audit")) return Response.json(await auditLog(200), NS);
    const [st, staff] = await Promise.all([status(), staffStatus()]);
    return Response.json({ ...st, staff }, NS);
  } catch (e) { return err(e); }
}

/**
 * POST { action: "connect", accountId, token, apiBase?, webBase?, confirm? }  — two-step: without confirm, reports the DX account only
 * POST { action: "disconnect", accountId }   — removes the Keychain item + link (does not revoke the token in DX)
 * POST { action: "refresh", accountId }      — re-fetch that account's DX summary
 * POST { action: "apply", id, confirmDestructive? } — run an approved staged change (the user clicked Approve)
 * POST { action: "reject", id }              — discard a staged change
 * POST { action: "staff-connect", token, apiBase?, webBase?, confirm? } — staff token, two-step like accounts
 * POST { action: "staff-disconnect" }         — removes the staff Keychain item (does not revoke it in DX)
 */
export async function POST(req: Request) {
  if (!local(req)) return deny();
  const b = (await req.json().catch(() => ({}))) as {
    action?: string; accountId?: string; token?: string; apiBase?: string; webBase?: string; confirm?: { id: string; name: string };
    id?: string; confirmDestructive?: boolean;
  };
  try {
    if (b.action === "apply" || b.action === "reject") {
      if (!b.id) return Response.json({ error: "id is required" }, { status: 400 });
      // A click in the app: browsers set sec-fetch-site on same-origin fetches. Agents and scripts must not approve their own proposals.
      if (b.action === "apply" && (req.headers.get("sec-fetch-site") !== "same-origin" || req.headers.get("x-dx-approve") !== "1"))
        return Response.json({ error: "DX changes are applied from the approval card in the app." }, { status: 403 });
      const p = b.action === "apply" ? await applyProposal(b.id, { confirmDestructive: b.confirmDestructive === true }) : await rejectProposal(b.id);
      return Response.json({ ok: true, proposal: p });
    }
    if (b.action === "staff-connect") return Response.json({ ok: true, ...(await connectStaff({ token: b.token ?? "", apiBase: b.apiBase, webBase: b.webBase, confirm: b.confirm })) });
    if (b.action === "staff-disconnect") { await disconnectStaff(); return Response.json({ ok: true }); }
    if (!b.accountId) return Response.json({ error: "accountId is required" }, { status: 400 });
    if (b.action === "connect") return Response.json({ ok: true, ...(await connect({ accountId: b.accountId, token: b.token ?? "", apiBase: b.apiBase, webBase: b.webBase, confirm: b.confirm })) });
    if (b.action === "disconnect") { await disconnect(b.accountId); return Response.json({ ok: true }); }
    if (b.action === "refresh") return Response.json({ ok: true, summary: await refresh(b.accountId) });
    return Response.json({ error: "Unknown action" }, { status: 400 });
  } catch (e) { return err(e); }
}
