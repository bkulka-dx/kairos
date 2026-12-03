import { importStatus, runImport } from "@/lib/tickets";
import { isLocal, localOnly } from "@/lib/localOnly";

export async function GET() {
  return Response.json(await importStatus(), { headers: { "cache-control": "no-store" } });
}

/**
 * POST { action: "import" } — run the CE ticket sync and answer when it's done (the skills' fallback uses this).
 * POST { action: "start" }  — start it in the background and answer straight away; poll GET for progress (the UI uses this).
 * Uses this machine's Claude Code login, so local only.
 */
export async function POST(req: Request) {
  if (!isLocal(req)) return localOnly("Ticket sync");
  const { action } = (await req.json().catch(() => ({}))) as { action?: string };
  if (action === "start") {
    runImport().catch(() => {}); // the error is recorded in the status
    return Response.json({ ok: true, started: true });
  }
  if (action !== "import") return Response.json({ error: "Unknown action" }, { status: 400 });
  try {
    return Response.json({ ok: true, result: await runImport() });
  } catch (e) {
    return Response.json({ ok: false, error: (e as Error).message }, { status: 502 });
  }
}
