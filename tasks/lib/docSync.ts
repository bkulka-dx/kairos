// Synced docs ↔ Tasks (server only): runs the notes package's document sync (notes/server syncDocs) for one source app, or all of
// them, and stores the outcome on each synced doc (State.synced). The Docs page shows them (Synced tab).
//
// Who runs what (all part of the 06:00 /daily-sync):
//   /confluence-sync → source "confluence"   /google-sync → /docs-sync ("gdoc") and /sheets-sync ("gsheet")
//   /slack-sync → "slack" (canvases and files)
// On demand: the Docs page's Sync now (Synced tab), POST /api/notes { action: "docs" }, and the sync_docs MCP tool.
//
// Settings (.env.local, all optional): DOCS_SYNC=off, DOCS_SYNC_MODEL (default claude-sonnet-5-5), DOCS_SYNC_MAX (most synced docs per
// source per run, default 25), DOCS_SYNC_PARENT (parent page for new Confluence copies; default the 📓 Notes root), DOCS_SYNC_FOLDER
// (Drive folder for new Docs and Sheets; default My Drive). The Confluence site is NOTES_SITE.
import { promises as fs } from "fs";
import path from "path";
import { configFromEnv, explain, syncDocs, type DocSyncConfig, type DocSyncResult, type NoteOutcome } from "notes/server";
import { DOC_APPS, DOC_SOURCES, type DocSource, type SyncedNote } from "notes";
import { aiRun } from "./aiUsageStore";
import { markStart } from "./jobClock";
import { load, mutate } from "./serverStore";
import type { State } from "./model";

const DATA_DIR = path.dirname(process.env.TASKS_FILE || path.join(process.cwd(), "data", "tasks.json"));
const num = (v: string | undefined, d: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number(v) || d));
export const SOURCES = Object.keys(DOC_SOURCES) as DocSource[];

function cfg(): { enabled: boolean; pkg: DocSyncConfig } {
  const notes = configFromEnv(process.env, { inboxDir: "", stateDir: DATA_DIR });
  return {
    enabled: !/^(off|false|0|no)$/i.test(process.env.DOCS_SYNC ?? ""),
    pkg: {
      model: process.env.DOCS_SYNC_MODEL || "claude-sonnet-5-5", site: notes.site,
      parent: /^\d+$/.test(process.env.DOCS_SYNC_PARENT ?? "") ? process.env.DOCS_SYNC_PARENT! : notes.root,
      driveFolder: process.env.DOCS_SYNC_FOLDER?.trim() || undefined, maxNotes: num(process.env.DOCS_SYNC_MAX, 25, 1, 100),
    },
  };
}

// ---------- run log ----------
const META = path.join(DATA_DIR, "docs-sync.json");
type Last = { at: string; result?: Summary; error?: string };
type Meta = Partial<Record<DocSource, Last>>;
export type Summary = Omit<DocSyncResult, "notes"> & { titles: Record<string, string[]> };
const readMeta = async (): Promise<Meta> => { try { return JSON.parse(await fs.readFile(/*turbopackIgnore: true*/ META, "utf8")); } catch { return {}; } };
const writeMeta = async (m: Meta) => { await fs.mkdir(DATA_DIR, { recursive: true }); await fs.writeFile(/*turbopackIgnore: true*/ META, JSON.stringify(m, null, 2)); };

const g = globalThis as unknown as { __docsRunning?: { source: DocSource | "all"; job: Promise<DocsRun> } };

export async function docsStatus() {
  const c = cfg(), S = await load();
  const notes = S.synced ?? [];
  const count = (f: (n: SyncedNote) => boolean) => notes.filter(f).length;
  return {
    enabled: c.enabled, model: c.pkg.model, max_per_run: c.pkg.maxNotes, confluence_site: c.pkg.site, new_page_parent: c.pkg.parent,
    drive_folder: c.pkg.driveFolder ?? "My Drive", running: g.__docsRunning?.source ?? null,
    notes: notes.length, paused: count((n) => !!n.paused),
    conflicts: count((n) => n.copies.some((x) => x.status === "conflict")), errors: count((n) => !!n.source.error || n.copies.some((x) => x.status === "error")),
    by_source: Object.fromEntries(SOURCES.map((s) => [s, count((n) => sourceOf(n) === s)])),
    last: await readMeta(),
  };
}
const sourceOf = (n: SyncedNote): DocSource => DOC_APPS[n.source.app].source;

// ---------- applying a run ----------
/** Store one run's outcomes on the notes it covered. Notes changed or removed while it ran are kept as they are now. */
export function applyOutcomes(S: State, outs: NoteOutcome[], now = Date.now(), dryRun = false): State {
  if (dryRun) return S;
  const by = new Map(outs.map((o) => [o.noteId, o]));
  return {
    ...S,
    synced: (S.synced ?? []).map((n) => {
      const o = by.get(n.id);
      if (!o) return n;
      const cs = new Map(o.copies.map((c) => [c.key, c]));
      return {
        ...n, lastRun: now,
        source: { ...n.source, ...(o.title && { title: o.title }), ...(o.hash ? { hash: o.hash, readAt: now, error: undefined } : { error: o.error }) },
        ...(!n.title && o.title && { title: o.title }),
        copies: n.copies.map((c) => {
          const x = cs.get(c.key);
          if (!x) return c;
          const wrote = x.action === "wrote" || x.action === "created";
          return {
            ...c, status: x.status, error: x.error,
            ...(x.id && { id: x.id }), ...(x.url && { url: x.url }), ...(x.title && { title: x.title }),
            // A failed read-back leaves no version to compare with, so the next run asks before overwriting.
            ...(wrote && { hash: x.hash, srcHash: x.srcHash, syncedAt: now, force: undefined }),
            ...(x.action === "skipped" && { syncedAt: c.syncedAt ?? now }),
          };
        }),
      };
    }),
  };
}

const summarize = (r: DocSyncResult, S: State): Summary => {
  const title = (id: string) => { const n = (S.synced ?? []).find((x) => x.id === id); return n?.title || r.notes.find((x) => x.noteId === id)?.title || id; };
  const list = (f: (c: NoteOutcome["copies"][number]) => boolean) => r.notes.flatMap((n) => n.copies.filter(f).map((c) => `${title(n.noteId)}${c.error ? `: ${c.error}` : ""}`));
  const { notes: _n, ...rest } = r;
  return {
    ...rest,
    titles: {
      wrote: list((c) => c.action === "wrote" || c.action === "created"), conflicts: list((c) => c.action === "conflict"),
      errors: [...list((c) => c.action === "error"), ...r.notes.filter((n) => n.error).map((n) => `${title(n.noteId)}: ${n.error}`)],
      ...(r.dryRun && { would_write: list((c) => c.action === "would-write") }),
    },
  };
};

// ---------- run ----------
export type DocsRun = { results: Partial<Record<DocSource, Summary | { error: string }>> };

/** Sync one source app (or "all", one after another). Never throws for a single source: its error is in the result. */
export function runDocSync(source: DocSource | "all", opts: { dryRun?: boolean } = {}): Promise<DocsRun> {
  if (g.__docsRunning) return g.__docsRunning.job;
  const job = (async (): Promise<DocsRun> => {
    const c = cfg();
    if (!c.enabled) throw new Error("Synced docs are off (DOCS_SYNC=off in .env.local).");
    const results: DocsRun["results"] = {};
    for (const s of source === "all" ? SOURCES : [source]) {
      const S0 = await load();
      if (!(S0.synced ?? []).some((n) => !n.paused && sourceOf(n) === s)) { results[s] = summarize({ source: s, notes: [], wrote: 0, created: 0, skipped: 0, conflicts: 0, errors: 0, note: "No synced docs with this source." }, S0); continue; }
      try {
        const r = await aiRun(`docs-sync-${s}`, "daily-sync", () => syncDocs(c.pkg, S0.synced ?? [], s, opts));
        const S1 = opts.dryRun ? S0 : await mutate((st) => applyOutcomes(st, r.notes, Date.now()), `docs-sync-${s}`);
        results[s] = summarize(r, S1);
        console.log(`[docs-sync ${s}] ${r.wrote} written · ${r.created} created · ${r.skipped} current · ${r.conflicts} conflicts · ${r.errors} errors`);
      } catch (e) {
        results[s] = { error: explain(e) };
        console.error(`[docs-sync ${s}] failed:`, explain(e));
      }
    }
    if (!opts.dryRun) {
      const m = await readMeta(), at = new Date().toISOString();
      for (const [s, r] of Object.entries(results) as [DocSource, Summary | { error: string }][])
        m[s] = "error" in r && typeof r.error === "string" ? { ...m[s], at, error: r.error } : { at, result: r as Summary };
      await writeMeta(m);
    }
    return { results };
  })().finally(() => { g.__docsRunning = undefined; });
  g.__docsRunning = { source, job };
  markStart("docs");
  return job;
}
