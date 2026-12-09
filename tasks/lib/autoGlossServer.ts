// Auto-detected glossary terms (server only): the Haiku side of Settings > Claude > "Auto tooltips & links". Finds
// jargon, acronyms or names in saved text worth a tooltip, skipping anything the static DX glossary (lib/dxGlossary.ts)
// already covers. Cached by a hash of the text, so unchanged text is never re-sent; served to the client by
// app/api/auto-gloss/route.ts, which feeds lib/autoGloss.ts's registry (see that file for the client side).
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { ask } from "./ai";
import { DX_GLOSSARY, type GlossaryTerm } from "./dxGlossary";

const DATA_DIR = path.dirname(process.env.TASKS_FILE || path.join(process.cwd(), "data", "tasks.json"));
const CACHE_FILE = path.join(DATA_DIR, "auto-gloss.json");
const MIN_LEN = 40, MAX_LEN = 6000, MAX_TERMS = 6;

type Entry = { terms: GlossaryTerm[]; at: number };
const g = globalThis as unknown as { __autoGloss?: Promise<Map<string, Entry>> };
function cache() {
  return (g.__autoGloss ??= fs.readFile(/*turbopackIgnore: true*/ CACHE_FILE, "utf8")
    .then((s) => new Map(Object.entries(JSON.parse(s) as Record<string, Entry>)))
    .catch(() => new Map<string, Entry>()));
}
let saveTimer: NodeJS.Timeout | undefined;
function save(m: Map<string, Entry>) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.writeFile(/*turbopackIgnore: true*/ CACHE_FILE, JSON.stringify(Object.fromEntries(m)));
  }, 500);
}
const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 24);
const slug = (s: string) => `auto:${s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40)}`;

const Terms = z.object({
  terms: z.array(z.object({
    match: z.string().describe("The term exactly as it appears in the text (max ~6 words)."),
    title: z.string().describe("Short tooltip heading, e.g. the acronym expanded."),
    def: z.string().describe("One plain sentence explaining what it means."),
  })),
});

const SYSTEM = `You add glossary tooltips to text in a personal task manager used by a customer-facing engineer.
Find terms a newcomer might not know: acronyms, internal or customer-specific jargon, product/feature names, technical terms.
Skip anything in "already_covered" (don't redefine it), generic English, common business terms, and anything whose meaning is
already obvious from the surrounding text. Return at most ${MAX_TERMS} terms, best first. Return an empty list if nothing qualifies.
Never invent a term that isn't actually in the text.`;

/** This text's auto-detected terms (cached; the first call for new text runs Haiku). Empty for text shorter than ~40 characters. */
export async function autoGlossTerms(text: string): Promise<GlossaryTerm[]> {
  const t = text.trim().slice(0, MAX_LEN);
  if (t.length < MIN_LEN) return [];
  const key = hash(t);
  const m = await cache();
  const hit = m.get(key);
  if (hit) return hit.terms;
  let terms: GlossaryTerm[] = [];
  try {
    const covered = DX_GLOSSARY.flatMap((term) => term.match);
    const out = await ask("auto-gloss", SYSTEM, `<already_covered>\n${covered.join(", ")}\n</already_covered>\n\n<text>\n${t}\n</text>`, Terms, 1000);
    terms = out.terms.slice(0, MAX_TERMS)
      .map((x) => ({ id: slug(x.match), title: x.title.trim(), def: x.def.trim(), match: [x.match.trim()] }))
      .filter((x) => x.match[0].length >= 2 && x.title && x.def);
  } catch (e) {
    console.error("[auto-gloss]", (e as Error).message);
  }
  m.set(key, { terms, at: Date.now() });
  save(m);
  return terms;
}
