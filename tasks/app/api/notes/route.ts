import { addTranscript, notesStatus, runNotes, transcriptFiling } from "@/lib/notes";
import { startSync } from "@/lib/daily";
import { analyzeTranscript, transcriptFor } from "@/lib/transcript";
import { isLocal, localOnly } from "@/lib/localOnly";

/** GET ?transcript=<taskId> — the meeting's latest transcript: { transcript: null } or { analyzing, result?, filing }. */
export async function GET(req: Request) {
  const taskId = new URL(req.url).searchParams.get("transcript");
  if (taskId) {
    const r = transcriptFor(taskId);
    return Response.json({ transcript: r ? { ...r, filing: await transcriptFiling(r.file) } : null }, { headers: { "cache-control": "no-store" } });
  }
  return Response.json(await notesStatus(), { headers: { "cache-control": "no-store" } });
}

/**
 * POST { action: "sync", dryRun?: boolean } — mirror Confluence notes and propose ghost tasks now (uses this machine's Claude Code login, so local only).
 * POST { action: "transcript", taskId, text, file?: boolean } — save pasted Granola notes for a meeting task to the notes inbox, then, in
 *   the background: Sonnet proposes the user's action items as ghost tasks (lib/transcript.ts), and a notes sync files the notes into
 *   Confluence (unless a sync is already running; then the next run picks them up).
 */
export async function POST(req: Request) {
  if (!isLocal(req)) return localOnly("Notes sync");
  const { action, dryRun, taskId, text, file } = (await req.json().catch(() => ({}))) as { action?: string; dryRun?: boolean; taskId?: string; text?: string; file?: boolean };
  if (action === "transcript") {
    if (typeof taskId !== "string" || typeof text !== "string") return Response.json({ error: "taskId and text are required" }, { status: 400 });
    try {
      const saved = await addTranscript(taskId, text);
      void analyzeTranscript(taskId, text, saved.file); // never throws; results land as ghost tasks
      return Response.json({ ok: true, ...saved, analyzing: true, ...(file !== false && { sync: startSync("notes") }) });
    } catch (e) {
      return Response.json({ ok: false, error: (e as Error).message }, { status: 400 });
    }
  }
  if (action !== "sync") return Response.json({ error: "Unknown action" }, { status: 400 });
  try {
    return Response.json({ ok: true, result: await runNotes({ dryRun: !!dryRun }) });
  } catch (e) {
    return Response.json({ ok: false, error: (e as Error).message }, { status: 502 });
  }
}
