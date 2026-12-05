// Matching action items across sources (pure): a transcript's and a note's items, so each is only proposed once.
const words = (s: string) => new Set(s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 2));
/** Two action-item titles name the same thing: most of their words overlap. */
export function sameAction(a: string, b: string) {
  const A = words(a), B = words(b);
  if (!A.size || !B.size) return false;
  let n = 0;
  for (const w of A) if (B.has(w)) n++;
  return n / Math.min(A.size, B.size) >= 0.6;
}
