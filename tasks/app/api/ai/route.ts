import { aiError, summarize, triage, type TriageHint } from "@/lib/ai";
import { load } from "@/lib/serverStore";

/**
 * Claude mode.
 * POST { action: "triage", text, today, hint? } → fields for a new task
 * POST { action: "summary", today }             → Today dashboard summary
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { action?: string; text?: string; today?: string; hint?: TriageHint };
  try {
    if (body.action === "triage") {
      const text = String(body.text ?? "").trim().slice(0, 4000);
      if (!text) return Response.json({ error: "Empty task" }, { status: 400 });
      return Response.json(await triage(await load(), text, String(body.today ?? ""), body.hint ?? {}));
    }
    if (body.action === "summary") return Response.json(await summarize(await load(), String(body.today ?? "")));
    return Response.json({ error: "Unknown action" }, { status: 400 });
  } catch (e) {
    return Response.json({ error: aiError(e) }, { status: 502 });
  }
}
