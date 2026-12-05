// The doc library (server only): add docs by URL and read them from their apps (notes/server readDocMeta), through this machine's
// Claude Code login and the claude.ai connectors. Read-only: Tasks never edits a document.
//
// A read fills in a doc's title, last-modified time, owner, a one-line summary, the Slides outline (titles and speaker notes) or the
// Sheet's tab names and first rows, and caches its content (lib/docContent.ts). Task refs it mentions (T-259) become auto links.
// Reads run in the background: when a doc is added, from the doc pane's Refresh, refresh_doc, and for docs not read in the last
// 20 hours at the end of the notes sync (part of the 06:00 daily sync). Notes (pages in the 📓 Notes space) are read by the notes
// sync, not here.
//
// Settings (.env.local, optional): DOCS_READ_MODEL (default claude-haiku-5-5), DOCS_READ_MAX (most docs per read, default 20).
import path from "path";
import { configFromEnv, explain, readDocMeta, refKey } from "notes/server";
import { aiRun } from "./aiUsageStore";
import { markStart } from "./jobClock";
import { load, mutate } from "./serverStore";
import { applyMeta, docByUrl, link, newDoc, updDoc, type Doc, type DocLink } from "./docs";
import { saveContent } from "./docContent";

const DATA_DIR = path.dirname(process.env.TASKS_FILE || path.join(process.cwd(), "data", "tasks.json"));
const STALE = 20 * 3600_000;
const cfg = () => ({
  model: process.env.DOCS_READ_MODEL || "claude-haiku-5-5",
  site: configFromEnv(process.env, { inboxDir: "", stateDir: DATA_DIR }).site,
  max: Math.min(50, Math.max(1, Number(process.env.DOCS_READ_MAX) || 20)),
});
type G = { __docReads?: Set<string>; __docReadLast?: { at: string; read: number; failed: string[]; error?: string } };
const g = globalThis as unknown as G;
g.__docReads ??= new Set();

export const readingIds = () => [...g.__docReads!];
export const docReadsStatus = () => ({ model: cfg().model, reading: readingIds(), last: g.__docReadLast ?? null });

/** Read these docs now (at most DOCS_READ_MAX). Docs already being read are skipped. */
export async function readDocs(ids: string[]): Promise<{ read: number; failed: string[] }> {
  const c = cfg();
  const S0 = await load();
  const docs = ids.map((id) => (S0.docs ?? []).find((d) => d.id === id)).filter((d): d is Doc => !!d && !g.__docReads!.has(d.id)).slice(0, c.max);
  if (!docs.length) return { read: 0, failed: [] };
  for (const d of docs) g.__docReads!.add(d.id);
  markStart("doc-reads");
  try {
    const { metas } = await aiRun("docs-read", "mcp", () => readDocMeta(c, docs.map((d) => ({ app: d.app, id: d.ref, url: d.url, site: d.site }))));
    const failed: string[] = [];
    await mutate((s) => {
      let out = s;
      for (const d of docs) {
        const m = metas.get(refKey({ app: d.app, id: d.ref }));
        if (!m) continue;
        if (m.error) failed.push(`${d.title || d.url}: ${m.error}`);
        out = updDoc(out, d.id, (cur) => applyMeta(out, cur, m));
      }
      return out;
    }, "docs-read");
    const S1 = await load();
    for (const d of docs) {
      const m = metas.get(refKey({ app: d.app, id: d.ref })), now = (S1.docs ?? []).find((x) => x.id === d.id);
      if (m?.markdown && now) await saveContent(now, m.markdown).catch(() => {});
    }
    g.__docReadLast = { at: new Date().toISOString(), read: docs.length - failed.length, failed };
    return { read: docs.length - failed.length, failed };
  } catch (e) {
    const error = explain(e);
    g.__docReadLast = { at: new Date().toISOString(), read: 0, failed: docs.map((d) => d.title || d.url), error };
    await mutate((s) => docs.reduce((o, d) => updDoc(o, d.id, (x) => ({ ...x, error })), s), "docs-read").catch(() => {});
    throw new Error(error);
  } finally {
    for (const d of docs) g.__docReads!.delete(d.id);
  }
}
/** Start a read without waiting for it. */
export const readInBackground = (ids: string[]) => { readDocs(ids).catch((e) => console.warn("[docs] read failed:", explain(e))); };

/**
 * Add a doc by link, with links to tasks, tickets, accounts or people. A doc already in the library gets the links added instead.
 * Starts reading it in the background (unless `read` is false). Returns the doc as stored and whether it was new.
 */
export async function addDoc(url: string, links: Pick<DocLink, "type" | "id">[] = [], opts: { read?: boolean } = {}): Promise<{ doc: Doc; added: boolean }> {
  let doc!: Doc, added = false;
  await mutate((s) => {
    const have = docByUrl(s, url);
    if (have) { doc = links.reduce(link, have); return updDoc(s, have.id, () => doc); }
    doc = newDoc(url, links); added = true;
    return { ...s, docs: [...(s.docs ?? []), doc] };
  }, "docs-add");
  if (opts.read !== false && (added || !doc.synced) && !doc.kind) readInBackground([doc.id]);
  return { doc, added };
}

/** Docs that aren't notes and weren't read in the last 20 hours: read them (the notes sync calls this). */
export async function refreshStale(now = Date.now()) {
  const S = await load();
  const ids = (S.docs ?? []).filter((d) => !d.kind && (!d.synced || now - d.synced > STALE)).sort((a, b) => (a.synced ?? 0) - (b.synced ?? 0)).map((d) => d.id);
  return ids.length ? readDocs(ids) : { read: 0, failed: [] };
}
