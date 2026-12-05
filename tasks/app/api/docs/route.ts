import { addDoc, docReadsStatus, readInBackground } from "@/lib/docsServer";
import { loadContent } from "@/lib/docContent";
import { LINK_TYPES, type DocLink } from "@/lib/docs";
import { load } from "@/lib/serverStore";
import { isLocal, localOnly } from "@/lib/localOnly";

const NO_STORE = { headers: { "cache-control": "no-store" } };

/**
 * GET ?content=<doc id> — the doc's cached content: { content: { markdown, at, current } | null, reading }.
 * GET — reads: what's being read now and the last run.
 */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const id = q.get("content");
  if (id) {
    const d = ((await load()).docs ?? []).find((x) => x.id === id);
    if (!d) return Response.json({ error: "No such doc" }, { status: 404 });
    const c = await loadContent(d);
    return Response.json({ content: c && { markdown: c.markdown, at: c.at, current: c.current }, reading: docReadsStatus().reading.includes(id) }, NO_STORE);
  }
  return Response.json(docReadsStatus(), NO_STORE);
}

/**
 * POST { action: "add", url, links?: [{ type, id }] } — add a doc by link (or add links to it if it's already there), and read it in
 *   the background. Returns { doc, added }.
 * POST { action: "read", ids: [doc id] } — read these docs again from their apps, in the background.
 * Both use this machine's Claude Code login, so they're local only.
 */
export async function POST(req: Request) {
  if (!isLocal(req)) return localOnly("Doc reads");
  const { action, url, links, ids } = (await req.json().catch(() => ({}))) as { action?: string; url?: string; links?: DocLink[]; ids?: string[] };
  if (action === "add") {
    if (typeof url !== "string" || !url.trim()) return Response.json({ ok: false, error: "url is required" }, { status: 400 });
    const ok = (links ?? []).filter((l) => LINK_TYPES.includes(l?.type) && typeof l.id === "string");
    try { return Response.json({ ok: true, ...(await addDoc(url.trim(), ok)) }); }
    catch (e) { return Response.json({ ok: false, error: (e as Error).message }, { status: 400 }); }
  }
  if (action === "read") {
    if (!Array.isArray(ids) || !ids.length) return Response.json({ ok: false, error: "ids is required" }, { status: 400 });
    readInBackground(ids.filter((x) => typeof x === "string"));
    return Response.json({ ok: true, started: true });
  }
  return Response.json({ ok: false, error: "Unknown action" }, { status: 400 });
}
