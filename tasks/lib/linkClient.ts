// Client side of smart links: fetched titles (batched, cached for the page's lifetime, re-asked while the server looks
// them up) and favicon URLs, shared by the benbot sidebar and the description editor.
import type { LinkTitleSource } from "benbot";

const titles = new Map<string, string | null>();
const listeners = new Set<() => void>();
const queue = new Set<string>();
const tries = new Map<string, number>();
let timer: ReturnType<typeof setTimeout> | undefined;
const notify = () => listeners.forEach((f) => f());

async function flush() {
  timer = undefined;
  const urls = [...queue];
  queue.clear();
  if (!urls.length) return;
  try {
    const r = await fetch("/api/links", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ urls }) });
    const { titles: got = {}, pending = [] } = (await r.json()) as { titles?: Record<string, string | null>; pending?: string[] };
    let changed = false;
    for (const [u, t] of Object.entries(got)) if (titles.get(u) !== t) { titles.set(u, t); changed = true; }
    for (const u of pending) {
      const n = (tries.get(u) ?? 0) + 1;
      tries.set(u, n);
      if (n <= 8) setTimeout(() => request([u]), Math.min(2000 * n, 10_000)); // the server is looking it up
      else if (!titles.has(u)) { titles.set(u, null); changed = true; }
    }
    for (const u of urls) if (!(u in got) && !pending.includes(u) && !titles.has(u)) { titles.set(u, null); changed = true; }
    if (changed) notify();
  } catch { /* offline: chips keep their URL-derived names */ }
}

function request(urls: string[]) {
  for (const u of urls) if (!titles.has(u) || tries.has(u)) queue.add(u);
  if (queue.size && !timer) timer = setTimeout(flush, 120);
}

export const linkTitles: LinkTitleSource = {
  get: (u) => titles.get(u),
  request: (urls) => request(urls.filter((u) => !titles.has(u))),
  subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
};

/** Favicon URL for a smart-link / tool key. "app" is this app's own icon (its tools in the sidebar). */
export const faviconUrl = (key: string) => (key === "app" ? "/icon.svg" : `/api/links/favicon?k=${encodeURIComponent(key)}`);

/** Open a link in Chrome on this machine (Cmd/Ctrl+click on a chip). Falls back to a new tab here. */
export function openInChrome(url: string) {
  console.info("[links] open in Chrome:", url);
  fetch("/api/open", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url }) })
    .then(async (r) => {
      const j = (await r.json().catch(() => ({}))) as { error?: string; browser?: string };
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      console.info(`[links] opened${j.browser === "default" ? " in the default browser (Chrome failed)" : " in Chrome"}:`, url);
    })
    .catch((e) => { console.warn("[links] couldn't open in Chrome, using a new tab:", (e as Error).message); window.open(url, "_blank", "noopener,noreferrer"); });
}
