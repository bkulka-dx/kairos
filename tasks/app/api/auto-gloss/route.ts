import { aiError } from "@/lib/ai";
import { autoGlossTerms } from "@/lib/autoGlossServer";

/** POST { text: string } → { terms: GlossaryTerm[] }. Cached by a hash of the text; see lib/autoGlossServer.ts. */
export async function POST(req: Request) {
  const { text } = (await req.json().catch(() => ({}))) as { text?: unknown };
  if (typeof text !== "string") return Response.json({ error: "text must be a string" }, { status: 400 });
  try {
    return Response.json({ terms: await autoGlossTerms(text) }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return Response.json({ error: aiError(e) }, { status: 502 });
  }
}
