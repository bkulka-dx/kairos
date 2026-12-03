import { Conflict, load, mutate } from "@/lib/serverStore";
import type { State } from "@/lib/model";

export async function GET() {
  try {
    return Response.json(await load(), { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return Response.json({ error: String(e) }, { status: 500 });
  }
}

/** Replace state. The body's `rev` must match the server's, otherwise 409 with the current state to merge against. */
export async function PUT(req: Request) {
  const body = (await req.json().catch(() => null)) as State | null;
  if (!Array.isArray(body?.tasks) || !Array.isArray(body?.projects))
    return Response.json({ error: "Expected { tasks: [], projects: [] }" }, { status: 400 });
  try {
    const s = await mutate((cur) => {
      if ((body.rev ?? 0) !== (cur.rev ?? 0)) throw new Conflict(cur);
      return body;
    }, `PUT /api/state ua=${(req.headers.get("user-agent") ?? "").slice(0, 80)} beacon=${!req.headers.get("content-type")?.includes("json") ? "?" : "no"} len=${req.headers.get("content-length")}`);
    // If the store filled anything in (due dates, T-numbers, rule results; see mutate), send the stored state back so the client adopts it instead of re-sending its copy.
    const filled = s.tasks !== body.tasks || s.rules !== body.rules || s.nextNum !== body.nextNum;
    return Response.json(!filled ? { rev: s.rev } : { rev: s.rev, state: s });
  } catch (e) {
    if (e instanceof Conflict) return Response.json(e.current, { status: 409 });
    return Response.json({ error: String(e) }, { status: 500 });
  }
}

// sendBeacon on tab close can only POST
export const POST = PUT;
