import { gmailStatus, runGmail } from "@/lib/gmail";
import { isLocal, localOnly } from "@/lib/localOnly";

export async function GET() {
  return Response.json(await gmailStatus(), { headers: { "cache-control": "no-store" } });
}

/** POST { action: "sync", dryRun?: boolean } — read new email into ghost tasks now (uses this machine's Claude Code login, so local only). */
export async function POST(req: Request) {
  if (!isLocal(req)) return localOnly("Gmail sync");
  const { action, dryRun } = (await req.json().catch(() => ({}))) as { action?: string; dryRun?: boolean };
  if (action !== "sync") return Response.json({ error: "Unknown action" }, { status: 400 });
  try {
    return Response.json({ ok: true, result: await runGmail({ dryRun: !!dryRun }) });
  } catch (e) {
    return Response.json({ ok: false, error: (e as Error).message }, { status: 502 });
  }
}
