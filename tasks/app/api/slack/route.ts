import { sendDigest, slackStatus } from "@/lib/slack";

export async function GET() {
  return Response.json(await slackStatus(), { headers: { "cache-control": "no-store" } });
}

/** POST { action: "digest" } — send the daily digest now. */
export async function POST(req: Request) {
  const { action } = (await req.json().catch(() => ({}))) as { action?: string };
  if (action !== "digest") return Response.json({ error: "Unknown action" }, { status: 400 });
  try {
    return Response.json({ ok: true, message: await sendDigest() });
  } catch (e) {
    return Response.json({ ok: false, error: (e as Error).message }, { status: 502 });
  }
}
