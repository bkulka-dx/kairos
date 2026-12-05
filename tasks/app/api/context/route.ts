import { CTX_TYPES, readContext, removeContext, type CtxType } from "@/lib/entityContext";
import { isLocal, localOnly } from "@/lib/localOnly";

const isType = (t: unknown): t is CtxType => typeof t === "string" && (CTX_TYPES as readonly string[]).includes(t);

/** GET ?type=<task|ticket|person|account|project|initiative|doc>&id=<id> — an item's Claude context (lib/entityContext.ts): { entries }. */
export async function GET(req: Request) {
  if (!isLocal(req)) return localOnly("Claude context");
  const q = new URL(req.url).searchParams, type = q.get("type"), id = q.get("id");
  if (!isType(type) || !id) return Response.json({ error: "type and id are required" }, { status: 400 });
  return Response.json({ entries: await readContext(type, id) }, { headers: { "cache-control": "no-store" } });
}

/** POST { action: "forget", type, id, entryIds } — remove entries (a wrong note, a history line). */
export async function POST(req: Request) {
  if (!isLocal(req)) return localOnly("Claude context");
  const { action, type, id, entryIds } = (await req.json().catch(() => ({}))) as { action?: string; type?: unknown; id?: string; entryIds?: string[] };
  if (action !== "forget" || !isType(type) || !id || !Array.isArray(entryIds)) return Response.json({ error: "action forget, type, id and entryIds are required" }, { status: 400 });
  return Response.json({ ok: true, removed: await removeContext(type, id, entryIds) });
}
