import { overviewStatus, readOverview, refreshOverview, saveOverview } from "@/lib/accountOverview";
import { isLocal, localOnly } from "@/lib/localOnly";
import { explain } from "benbot/server";

const NO_STORE = { headers: { "cache-control": "no-store" } };

/** GET ?account=<id> — the account's overview (lib/accountOverview.ts) and whether a model is updating it: { overview, status }. */
export async function GET(req: Request) {
  if (!isLocal(req)) return localOnly("Account overview");
  const id = new URL(req.url).searchParams.get("account");
  if (!id) return Response.json({ error: "account is required" }, { status: 400 });
  const o = await readOverview(id);
  const { basis: _basis, ...overview } = o ?? { html: "" };
  return Response.json({ overview, status: overviewStatus(id) }, NO_STORE);
}

/**
 * POST { action: "save", account, html } — save the user's edit.
 * POST { action: "refresh" | "rebuild", account, wait?: boolean } — update it (Haiku/Sonnet on what changed; Opus when empty or
 *   rebuilding). Returns at once unless `wait`; poll GET for the status.
 */
export async function POST(req: Request) {
  if (!isLocal(req)) return localOnly("Account overview");
  const { action, account, html, wait } = (await req.json().catch(() => ({}))) as { action?: string; account?: string; html?: string; wait?: boolean };
  if (!account) return Response.json({ error: "account is required" }, { status: 400 });
  if (action === "save") {
    if (typeof html !== "string") return Response.json({ error: "html is required" }, { status: 400 });
    const { basis: _basis, ...overview } = await saveOverview(account, html);
    return Response.json({ ok: true, overview }, NO_STORE);
  }
  if (action !== "refresh" && action !== "rebuild") return Response.json({ error: "Unknown action" }, { status: 400 });
  const run = refreshOverview(account, { rebuild: action === "rebuild", why: "account page" });
  if (!wait) { run.catch(() => {}); return Response.json({ ok: true, started: true, status: overviewStatus(account) }, NO_STORE); }
  try { return Response.json({ ok: true, result: await run }, NO_STORE); }
  catch (e) { return Response.json({ ok: false, error: explain(e) }, { status: 502 }); }
}
