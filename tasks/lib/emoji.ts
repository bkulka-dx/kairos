// Slack-style emoji shortcodes for the comment editor: type ":" and a couple of letters to pick from a list, or finish a
// shortcode with a closing ":" (":tada:") to turn it into the emoji. Names and ranking follow Slack's.
import { EMOJI_DATA } from "./emojiData";

export type Emoji = { char: string; names: string[]; order: number };

let list: Emoji[] | null = null;
let byName: Map<string, Emoji> | null = null;
const load = () => {
  if (!list) {
    list = EMOJI_DATA.split("\n").map((line, order) => { const [char, ...names] = line.split(" "); return { char, names, order }; });
    byName = new Map(list.flatMap((e) => e.names.map((n) => [n, e] as const)));
  }
  return { list, byName: byName! };
};

/** The emoji for a shortcode, without colons ("tada" → 🎉). Slack's aliases work too ("thumbsup", "+1"). */
export const emojiFor = (name: string) => load().byName.get(name.toLowerCase());

/** The characters a shortcode may use (Slack's: letters, digits, "_", "-", "+", "'"). */
export const NAME_CHARS = "[a-z0-9_+'\\-]";
/** The shortcode being typed at the end of `before` (the text before the cursor): ":" after a space or the line start,
 *  then at least two name characters, as Slack needs before it suggests. Returns the query and where its ":" sits. */
export function typedShortcode(before: string): { query: string; at: number } | null {
  const m = new RegExp(`(^|[\\s([{"'])(:(${NAME_CHARS}{2,}))$`, "i").exec(before);
  return m ? { query: m[3].toLowerCase(), at: m.index + m[1].length } : null;
}

/** A finished shortcode at the end of `before` (":tada:") that names a real emoji. */
export function closedShortcode(before: string): { emoji: Emoji; at: number } | null {
  const m = new RegExp(`(^|[\\s([{"'])(:(${NAME_CHARS}+):)$`, "i").exec(before);
  const emoji = m && emojiFor(m[3]);
  return emoji ? { emoji, at: m!.index + m![1].length } : null;
}

/** Emoji matching a query, best first: the exact name, then names that start with it, then names with a word
 *  (split on "_" or "-") that starts with it, then names that contain it. Recently used ones lead within each tier. */
export function searchEmoji(query: string, limit = 8, recent: string[] = []): { emoji: Emoji; name: string }[] {
  const q = query.toLowerCase();
  if (!q) return [];
  const rank = (n: string) => n === q ? 0 : n.startsWith(q) ? 1 : n.split(/[_-]/).some((w) => w.startsWith(q)) ? 2 : n.includes(q) ? 3 : -1;
  const hits: { emoji: Emoji; name: string; tier: number; rec: number }[] = [];
  for (const e of load().list) {
    let best: { name: string; tier: number } | null = null;
    for (const n of e.names) { const t = rank(n); if (t >= 0 && (!best || t < best.tier)) best = { name: n, tier: t }; }
    if (best) { const r = recent.indexOf(e.char); hits.push({ emoji: e, ...best, rec: r < 0 ? Infinity : r }); }
  }
  hits.sort((a, b) => a.tier - b.tier || a.rec - b.rec || a.emoji.order - b.emoji.order);
  return hits.slice(0, limit).map(({ emoji, name }) => ({ emoji, name }));
}

// Recently used emoji (most recent first), kept in the browser so the picker leads with them, as Slack's does.
const RECENT_KEY = "tasks.recentEmoji";
export function recentEmoji(): string[] {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]"); } catch { return []; }
}
export function noteEmojiUse(char: string) {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify([char, ...recentEmoji().filter((c) => c !== char)].slice(0, 30))); } catch { /* storage unavailable */ }
}
