import { addTranscript, notesStatus, runNotes, transcriptFiling } from "@/lib/notes";
import { startSync } from "@/lib/daily";
import { analyzeTranscript, transcriptFor } from "@/lib/transcript";
import { isLocal, localOnly } from "@/lib/localOnly";
import { SOURCES, docsStatus, runDocSync } from "@/lib/docSync";
import { questionsStatus, runQuestions, withAnswer } from "@/lib/noteQuestions";
import { mutate } from "@/lib/serverStore";

/**
 * GET ?transcript=<taskId> — the meeting's latest transcript: { transcript: null } or { analyzing, result?, filing }.
 * GET ?docs — synced notes: settings, what's running, and each source's last run (lib/docSync.ts).
 */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  if (q.has("docs")) return Response.json(await docsStatus(), { headers: { "cache-control": "no-store" } });
  if (q.has("questions")) return Response.json(await questionsStatus(), { headers: { "cache-control": "no-store" } });
  const taskId = q.get("transcript");
  if (taskId) {
    const r = transcriptFor(taskId);
    return Response.json({ transcript: r ? { ...r, filing: await transcriptFiling(r.file) } : null }, { headers: { "cache-control": "no-store" } });
  }
  return Response.json(await notesStatus(), { headers: { "cache-control": "no-store" } });
}

/**
 * POST { action: "sync", dryRun?: boolean } — mirror Confluence notes and propose ghost tasks now (uses this machine's Claude Code login, so local only).
 * POST { action: "docs", source?: "confluence" | "gdoc" | "gsheet" | "slack" | "all", dryRun?, wait? } — sync synced notes from their
 *   source documents to their copies. Starts in the background and returns { started } unless `wait` (then the result).
 * POST { action: "answer", id, values: { <field key>: text } } — Ben's answer to one of benbot's note questions; it's applied in the
 *   background by the model chosen when it was asked (lib/noteQuestions.ts). POST { action: "dismiss", id } — drop a question.
 * POST { action: "transcript", taskId, text, file?: boolean } — save pasted Granola notes for a meeting task to the notes inbox, then, in
 *   the background: Sonnet proposes the user's action items as ghost tasks (lib/transcript.ts), and a notes sync files the notes into
 *   Confluence (unless a sync is already running; then the next run picks them up).
 */
export async function POST(req: Request) {
  if (!isLocal(req)) return localOnly("Notes sync");
  const { action, dryRun, taskId, text, file, source, wait, id, values } = (await req.json().catch(() => ({}))) as {
    action?: string; dryRun?: boolean; taskId?: string; text?: string; file?: boolean; source?: string; wait?: boolean; id?: string; values?: Record<string, string>;
  };
  if (action === "answer" || action === "dismiss") {
    if (typeof id !== "string") return Response.json({ error: "id is required" }, { status: 400 });
    try {
      await mutate((s) => (action === "answer" ? withAnswer(s, id, values ?? {}, "tasks")
        : { ...s, questions: (s.questions ?? []).map((x) => (x.id === id ? { ...x, status: "dismissed" as const } : x)) }), `notes-question-${action}`);
    } catch (e) { return Response.json({ ok: false, error: (e as Error).message }, { status: 400 }); }
    if (action === "answer") void runQuestions({ post: false }).catch((e) => console.error("[notes-questions]", e.message));
    return Response.json({ ok: true });
  }
  if (action === "docs") {
    const src = (source ?? "all") as (typeof SOURCES)[number] | "all";
    if (src !== "all" && !SOURCES.includes(src)) return Response.json({ error: `source must be one of ${SOURCES.join(", ")} or all` }, { status: 400 });
    const running = (await docsStatus()).running;
    const job = runDocSync(src, { dryRun: !!dryRun });
    if (wait) {
      try { return Response.json({ ok: true, ...(await job) }); } catch (e) { return Response.json({ ok: false, error: (e as Error).message }, { status: 502 }); }
    }
    job.catch(() => {}); // the outcome is stored on the notes and in the run log
    return Response.json({ ok: true, started: !running, ...(running && { running }) });
  }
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
