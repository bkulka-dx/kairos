import { runSync, syncStatus } from "@/lib/gcal";
import { isLocal, localOnly } from "@/lib/localOnly";

export async function GET() {
  return Response.json(await syncStatus(), { headers: { "cache-control": "no-store" } });
}

/** POST { action: "sync", dryRun?: boolean } — run the Google Calendar sync now (uses this machine's Claude Code login, so local only). */
export async function POST(req: Request) {
  if (!isLocal(req)) return localOnly("Google Calendar sync");
  const { action, dryRun } = (await req.json().catch(() => ({}))) as { action?: string; dryRun?: boolean };
  if (action !== "sync") return Response.json({ error: "Unknown action" }, { status: 400 });
  try {
    return Response.json({ ok: true, result: await runSync({ dryRun: !!dryRun }) });
  } catch (e) {
    return Response.json({ ok: false, error: (e as Error).message }, { status: 502 });
  }
}
