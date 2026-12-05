// Applying a notes mirror to Tasks' state (pure, no I/O; lib/notes.ts runs it). New and changed pages become docs with a note
// kind, auto-linked to their account, people and meeting, and to tasks they mention (T-259); links added by hand are kept. Open
// action items become ghost tasks; questions benbot wants to ask go on the notes they're about.
import type { AskedQuestion, MirrorResult } from "notes/server";
import type { NoteQuestion } from "notes";
import { sameAction } from "./actionMatch";
import { setAutoLinks, taskRefs, type Doc, type DocLink } from "./docs";
import { esc, mdToHtml } from "./markdown";
import { normTag, uid, type State, type Suggestion } from "./model";

const tag = () => normTag(process.env.NOTES_TAG ?? "notes");

/**
 * The links a sync makes for a page: its account, people and meeting, and every task it mentions by ref. The model's matching
 * isn't deterministic, so when a re-read finds no account (or no people, or no meeting) the note's earlier automatic ones of that
 * kind stay; finding a different one replaces them.
 */
function autoLinks(S: State, p: MirrorResult["pages"][number], body: string, prev?: Doc): Pick<DocLink, "type" | "id">[] {
  const isMeeting = (id: string) => S.tasks.some((t) => t.id === id && t.meeting);
  const exists = { account: (id: string) => S.accounts.some((a) => a.id === id), person: (id: string) => S.people.some((x) => x.id === id) };
  const before = (prev?.links ?? []).filter((l) => l.auto);
  const keep = (f: (l: DocLink) => boolean) => before.filter(f).map((l) => ({ type: l.type, id: l.id }));
  return [
    ...(p.accountId ? [{ type: "account" as const, id: p.accountId }] : keep((l) => l.type === "account" && exists.account(l.id))),
    ...(p.people.length ? p.people.map((id) => ({ type: "person" as const, id })) : keep((l) => l.type === "person" && exists.person(l.id))),
    ...(p.taskId ? [{ type: "task" as const, id: p.taskId }] : keep((l) => l.type === "task" && isMeeting(l.id))),
    ...taskRefs(S, `${p.title}\n${p.summary}\n${body}`).map((id) => ({ type: "task" as const, id })),
  ];
}

export function applyMirror(S: State, r: Omit<MirrorResult, "costUsd">, now = Date.now()) {
  const docs = S.docs ?? [];
  const byPage = new Map(docs.filter((d) => d.app === "confluence").map((d) => [d.ref, d]));
  const notes = new Map<string, Doc>(); // page id → note, for the pages this run touched or knows
  for (const d of docs) if (d.kind) notes.set(d.ref, d);
  const keys = new Set((S.suggestions ?? []).map((x) => x.key));
  const meetings = new Map(S.tasks.filter((t) => t.meeting).map((t) => [t.id, t]));
  const createdT: string[] = [], updatedT: string[] = [], added: Suggestion[] = [];

  for (const p of r.pages) {
    const prev = byPage.get(p.pageId); // a note, or a Confluence page added by hand that turns out to be in the notes space
    const base: Doc = prev ?? { id: uid(), app: "confluence", ref: p.pageId, url: p.url, title: p.title, links: [], created: now };
    const site = (() => { try { return new URL(p.url).hostname; } catch { return base.site; } })();
    const note = setAutoLinks({
      ...base, url: p.url, title: p.title, ...(site && { site }), kind: p.kind, date: p.date, version: p.version ?? prev?.version, updated: p.updated,
      summary: p.summary, synced: now, error: undefined,
    }, autoLinks(S, p, r.bodies?.[p.pageId] ?? "", prev));
    notes.set(p.pageId, note);
    (prev?.kind ? updatedT : createdT).push(note.title);
  }
  for (const it of r.items) {
    if (keys.has(it.key) || added.some((x) => x.key === it.key)) continue; // already proposed or decided
    const note = notes.get(it.pageId)!;
    const taskId = note.links.find((l) => l.type === "task" && meetings.has(l.id))?.id;
    // Already proposed from the transcript pasted into this meeting ("Add Transcription", lib/transcript.ts):
    if (taskId && (S.suggestions ?? []).some((x) => x.key.startsWith(`transcript:${taskId}:`) && sameAction(x.title, it.text))) continue;
    const meeting = taskId ? meetings.get(taskId) : undefined;
    const accountId = note.links.find((l) => l.type === "account")?.id ?? null;
    const people = note.links.filter((l) => l.type === "person").map((l) => l.id);
    added.push({
      id: uid(), source: "notes", key: it.key, status: "pending", title: it.text,
      desc: mdToHtml([`**From** ${esc(note.title)}`, esc(note.summary ?? "")].filter(Boolean).join("\n\n")),
      why: `Action item in ${note.kind === "daily" ? "your daily log" : `your ${note.kind} notes`}${meeting ? ` from “${meeting.title}”` : ""}`.slice(0, 200),
      due: it.due, pri: it.priority, ...(it.effort && { loe: it.effort }), accountId,
      ...(people.length && { people }), ...(tag() && { tags: [tag()] }),
      from: note.title, url: note.url, noteId: note.id, created: now,
    });
  }
  const removedT: string[] = [];
  if (r.complete) for (const [pid, n] of notes) if (!r.listed.has(pid)) { notes.delete(pid); removedT.push(n.title); }
  for (const [pid, n] of notes) { // pages that weren't re-read: keep their title in step with the listing
    const l = r.listed.get(pid);
    if (l && n.synced !== now && l.title !== n.title) notes.set(pid, { ...n, title: l.title });
  }
  // Docs that aren't notes stay as they were; notes are replaced by this run's. A note gone from the notes space is dropped, unless
  // it has links added by hand: then it stays as a plain Confluence doc with just those links.
  const touched = new Set([...notes.values()].map((d) => d.id));
  const next = [
    ...docs.flatMap((d): Doc[] => {
      if (touched.has(d.id)) return [];
      if (!d.kind) return [d];
      const hand = d.links.filter((l) => !l.auto);
      return hand.length ? [{ ...d, kind: undefined, date: undefined, links: hand, unlinked: undefined }] : [];
    }),
    ...notes.values(),
  ];
  const asked = addAsked({ ...S, docs: next }, r.questions ?? [], now);
  return { state: { ...asked.state, docs: next, suggestions: [...(S.suggestions ?? []), ...added] }, added, asked: asked.added, createdT, updatedT, removedT };
}

/** New questions from the mirror, on the notes they're about. Keys already asked (in any state) are skipped. */
export function addAsked(S: State, asked: AskedQuestion[], now = Date.now()): { state: State; added: NoteQuestion[] } {
  const keys = new Set((S.questions ?? []).map((q) => q.key));
  const notes = new Map((S.docs ?? []).filter((d) => d.kind).map((d) => [d.ref, d]));
  const added: NoteQuestion[] = [];
  for (const a of asked) {
    const note = notes.get(a.pageId);
    if (!note || keys.has(a.key)) continue;
    keys.add(a.key);
    added.push({
      id: uid(), key: a.key, pageId: a.pageId, pageUrl: note.url, pageTitle: note.title, noteId: note.id, question: a.question, why: a.why,
      ...(a.anchor && { anchor: a.anchor }), fields: a.fields, plan: a.plan, planWhy: a.planWhy, effect: a.effect, status: "pending",
      askedBy: "notes-sync", created: now,
    });
  }
  return { state: added.length ? { ...S, questions: [...(S.questions ?? []), ...added] } : S, added };
}
