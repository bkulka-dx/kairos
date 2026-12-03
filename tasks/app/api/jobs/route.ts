import { jobs } from "@/lib/jobs";

/** GET → background jobs: what's running (startedAt, progress) and when each runs next. */
export async function GET() {
  return Response.json({ now: Date.now(), jobs: await jobs() }, { headers: { "cache-control": "no-store" } });
}
