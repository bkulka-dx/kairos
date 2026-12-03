import { favicon } from "@/lib/linkMeta";
import { isLocal, localOnly } from "@/lib/localOnly";

/** GET ?k=<service | host:example.com> → the favicon (cached), or 404 so the chip falls back to its glyph. */
export async function GET(req: Request) {
  if (!isLocal(req)) return localOnly("Favicon");
  const k = new URL(req.url).searchParams.get("k") ?? "";
  const icon = await favicon(k).catch(() => null);
  if (!icon) return new Response(null, { status: 404, headers: { "cache-control": "private, max-age=3600" } });
  return new Response(new Uint8Array(icon.data), {
    headers: { "content-type": icon.type, "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff", "content-security-policy": "sandbox" },
  });
}
