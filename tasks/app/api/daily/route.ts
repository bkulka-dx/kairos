import { dailyStatus, runDaily, startSync, type SyncKind } from "@/lib/daily";
import { isLocal, localOnly } from "@/lib/localOnly";

export async function GET() {
  return Response.json(await dailyStatus(), { headers: { "cache-control": "no-store" } });
}

/** POST { action: "run", args?: "status" } — run /daily-sync now, headless (uses this machine's Claude Code login, so local only). */
export async function POST(req: Request) {
  if (!isLocal(req)) return localOnly("Daily sync");
  const { action, args, kind } = (await req.json().catch(() => ({}))) as { action?: string; args?: string; kind?: SyncKind };
  // POST { action: "start", kind: "all" | "slack" | "google" } — start a sync in the background (the Sync button); poll GET .sync.
  if (action === "start") {
    if (!kind || !["all", "slack", "google", "notes"].includes(kind)) return Response.json({ error: 'kind must be "all", "slack", "google" or "notes"' }, { status: 400 });
    return Response.json({ ok: true, ...startSync(kind) });
  }
  if (action !== "run") return Response.json({ error: "Unknown action" }, { status: 400 });
  if (args && args !== "status") return Response.json({ error: 'args can only be "status"' }, { status: 400 });
  try {
    return Response.json({ ok: true, result: await runDaily(args ?? "") });
  } catch (e) {
    return Response.json({ ok: false, error: (e as Error).message }, { status: 502 });
  }
}
