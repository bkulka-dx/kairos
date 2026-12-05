import { aiUsage, parseFilter } from "@/lib/aiUsageStore";
import { isLocal } from "@/lib/localOnly";

/**
 * GET /api/ai-usage?days=30&ignore=link-titles,claude-code&models=claude-haiku-5-5&status=failed
 * → the ai_usage aggregate for the AI usage tab (local only). ignore: features (call types) to leave out; models: only these;
 * status: ok | failed.
 */
export async function GET(req: Request) {
  if (!isLocal(req)) return Response.json({ error: "Not allowed" }, { status: 403 });
  const q = new URL(req.url).searchParams;
  const days = Number(q.get("days") ?? 30) || 30;
  try {
    return Response.json(await aiUsage(days, parseFilter({ ignore: q.get("ignore"), models: q.get("models"), status: q.get("status") })), { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return Response.json({ error: String(e) }, { status: 500 });
  }
}
