// Synced docs (client-safe): one source document, copies in other apps. Used by the Docs page and the MCP tools; the sync itself
// runs on the server (lib/docSync.ts → notes/server syncDocs). Every function here returns new objects.
import { DOC_APPS, parseDocUrl, type DocApp, type DocRef, type SyncCopy, type SyncedNote } from "notes";
import { uid, type State } from "./model";

export { DOC_APPS, DOC_SOURCES, WRITABLE_APPS, parseDocUrl, type DocApp, type DocSource } from "notes";

/** A copy to link: an existing document's link, or a new document the next sync creates in that app. */
export type CopySpec = { url: string } | { create: DocApp; title?: string; parent?: string };

const sameDoc = (a: DocRef, b: DocRef) => a.app === b.app && a.id === b.id && !!a.id;

function copyOf(spec: CopySpec, note: Pick<SyncedNote, "source" | "copies">, replace = true): SyncCopy {
  if ("create" in spec) {
    if (!DOC_APPS[spec.create]?.writable) throw new Error(`Can't create a ${DOC_APPS[spec.create]?.label ?? spec.create}: the sync can only read those.`);
    return { key: uid(), app: spec.create, id: "", url: "", status: "new", ...(spec.title?.trim() && { title: spec.title.trim() }), ...(spec.parent?.trim() && { parent: spec.parent.trim() }) };
  }
  const ref = parseDocUrl(spec.url);
  if (!ref) throw new Error(`Not a Confluence page, Google Doc or Sheet, or Slack canvas link: ${spec.url}`);
  if (DOC_APPS[ref.app].syncable === false) throw new Error(`${DOC_APPS[ref.app].label} can't be a copy: the sync can only read it.`);
  if (!DOC_APPS[ref.app].writable) throw new Error(`${DOC_APPS[ref.app].label}s can be a source but not a copy (the sync can't write them).`);
  if (sameDoc(ref, note.source)) throw new Error("A copy can't be the source itself.");
  if (note.copies.some((c) => sameDoc(c, ref))) throw new Error(`That ${DOC_APPS[ref.app].label} is already a copy.`);
  // An existing document is replaced on the first sync: that's what linking it means. Without `replace`, the sync asks first.
  return { key: uid(), ...ref, status: "new", ...(replace && { force: true }) };
}

/** A new synced doc. Throws with a readable message when a link isn't usable. */
export function newSyncedNote(a: { source: string; title?: string; copies: CopySpec[]; accountId?: string | null; replaceExisting?: boolean }, now = Date.now()): SyncedNote {
  const src = parseDocUrl(a.source);
  if (!src) throw new Error(`Not a document link the sync can read (Confluence page, Google Doc or Sheet, Slack canvas or file): ${a.source}`);
  if (DOC_APPS[src.app].syncable === false) throw new Error(`${DOC_APPS[src.app].label} can't be a synced source yet. Add it to Docs instead, to track and link it.`);
  const note: SyncedNote = { id: uid(), title: a.title?.trim() || "", source: src, copies: [], ...(a.accountId && { accountId: a.accountId }), created: now };
  for (const c of a.copies) note.copies.push(copyOf(c, note, a.replaceExisting !== false));
  if (!note.copies.length) throw new Error("Add at least one copy: a link to an existing document, or a new one to create.");
  return note;
}

export const addCopy = (n: SyncedNote, spec: CopySpec, replace = true): SyncedNote => ({ ...n, copies: [...n.copies, copyOf(spec, n, replace)] });
export const removeCopy = (n: SyncedNote, key: string): SyncedNote => ({ ...n, copies: n.copies.filter((c) => c.key !== key) });
/** Overwrite this copy on the next sync, even though it was edited there. */
export const forceCopy = (n: SyncedNote, key: string, on = true): SyncedNote => ({ ...n, copies: n.copies.map((c) => (c.key === key ? { ...c, force: on || undefined } : c)) });

export function findSynced(S: State, ref: string): SyncedNote {
  const r = ref.trim().toLowerCase();
  const n = (S.synced ?? []).find((x) => x.id === ref || x.title.toLowerCase() === r || x.source.url === ref.trim() || x.source.id === ref.trim());
  if (!n) throw new Error(`No synced doc "${ref}". Synced docs: ${(S.synced ?? []).map((x) => x.title || x.source.url).join(", ") || "(none)"}`);
  return n;
}
export const updSynced = (S: State, id: string, f: (n: SyncedNote) => SyncedNote): State => ({ ...S, synced: (S.synced ?? []).map((n) => (n.id === id ? f(n) : n)) });
export const removeSynced = (S: State, id: string): State => ({ ...S, synced: (S.synced ?? []).filter((n) => n.id !== id) });

/** A note's overall state: the worst of its source and copies. */
export function noteHealth(n: SyncedNote): "paused" | "error" | "conflict" | "new" | "ok" {
  if (n.paused) return "paused";
  if (n.source.error || n.copies.some((c) => c.status === "error")) return "error";
  if (n.copies.some((c) => c.status === "conflict")) return "conflict";
  if (!n.lastRun || n.copies.some((c) => c.status === "new")) return "new";
  return "ok";
}
export const displayTitle = (n: SyncedNote) => n.title || n.source.title || `${DOC_APPS[n.source.app].label} ${n.source.id.slice(0, 8)}`;
