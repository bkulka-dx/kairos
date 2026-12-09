// Auto-detected glossary terms: a lightweight Haiku pass (Settings > Claude > "Auto tooltips & links",
// lib/autoGlossServer.ts via app/api/auto-gloss/route.ts) that reads saved/submitted text — task fields, comments,
// benbot chat — for jargon, acronyms or names worth a tooltip that the static DX glossary (lib/dxGlossary.ts) and
// entity index (lib/mentions.ts) don't already cover. Terms are learned once per piece of text and kept in a shared
// registry so lib/dxGlossary.ts's glossaryTerm() can resolve them the same way as a static term — no changes needed to
// components/HoverCards.tsx. Same shape as benbot's LinkTitleSource (get/subscribe/request): a tiny external store.
// No React import here on purpose: lib/dxGlossary.ts (imported from both client and server code) pulls this in for
// autoGlossTerm() alone, and a hook would drag React's client-only APIs into server modules. The hook lives in
// lib/useAutoGloss.ts instead.
import type { GlossaryTerm } from "./dxGlossary";

const MIN_LEN = 40;

const EMPTY: GlossaryTerm[] = []; // stable reference so useSyncExternalStore's getSnapshot doesn't look "changed" every render

const registry = new Map<string, GlossaryTerm>(); // id -> term, shared across every piece of text
const byText = new Map<string, GlossaryTerm[]>(); // text -> its terms, once known
const inflight = new Set<string>();
const subs = new Set<() => void>();
let version = 0;
const notify = () => { version++; subs.forEach((f) => f()); };

export const subscribeAutoGloss = (f: () => void) => { subs.add(f); return () => subs.delete(f); };
/** Bumps whenever a new term is learned anywhere; use to invalidate a cache keyed on "all terms known so far". */
export const autoGlossVersion = () => version;
/** A learned term by id — lib/dxGlossary.ts's glossaryTerm() falls back to this for "auto:" ids. */
export const autoGlossTerm = (id: string) => registry.get(id);
/** This text's already-known terms, synchronously (no fetch). Use with requestAutoGloss() outside a component, e.g. a
 * plain render-time transform like benbot's `postMarkdown` (see app/App.tsx). */
export const autoGlossFor = (text: string) => byText.get(text.trim()) ?? EMPTY;

/** Ask the server for `text`'s terms. No-op if already known, in flight, or too short to be worth a call. */
export function requestAutoGloss(text: string) {
  const t = text.trim();
  if (t.length < MIN_LEN || byText.has(t) || inflight.has(t)) return;
  inflight.add(t);
  fetch("/api/auto-gloss", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: t }) })
    .then((r) => r.json()).then((j: { terms?: GlossaryTerm[] }) => {
      const terms = Array.isArray(j.terms) ? j.terms : [];
      for (const term of terms) registry.set(term.id, term);
      byText.set(t, terms);
    })
    .catch(() => byText.set(t, []))
    .finally(() => { inflight.delete(t); notify(); });
}

