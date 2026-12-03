import { linkTitles } from "@/lib/linkMeta";
import { isLocal, localOnly } from "@/lib/localOnly";

/** POST { urls: string[] } → { titles: { [url]: title | null }, pending: url[] }. Pending ones are being looked up; ask again. */
export async function POST(req: Request) {
  if (!isLocal(req)) return localOnly("Link title");
  const { urls } = (await req.json().catch(() => ({}))) as { urls?: unknown };
  if (!Array.isArray(urls)) return Response.json({ error: "urls must be an array" }, { status: 400 });
  return Response.json(await linkTitles(urls.filter((u): u is string => typeof u === "string")), { headers: { "cache-control": "no-store" } });
}
