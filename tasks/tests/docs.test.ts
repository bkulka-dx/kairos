// Docs (lib/docs.ts, lib/notes.ts applyMirror, notes/server docmeta): the notes → docs migration, hand vs automatic links across
// re-syncs, task-ref auto-links, Slides / Sheets links and the connector output parsers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { migrate, type State, type Task } from "../lib/model";
import { link, setAutoLinks, taskRefs, unlink, docsFor, newDoc, subLinks, type Doc } from "../lib/docs";
import { applyMirror } from "../lib/notesMirror";
import { applyMeta } from "../lib/docs";
import { newSyncedNote } from "../lib/syncedNotes";
import { parseDocUrl } from "../../notes/src/index";
import { absorb, planReads } from "../../notes/src/server/docmeta";
import { readGslides } from "../../notes/src/server/docformat";
import type { MirrorResult } from "../../notes/src/server/mirror";

const DECK = "https://docs.google.com/presentation/d/17KB8zph7s6TRtyTWYMRpxSDkHgKsaLrxibBLPIzpQiw/edit";
const NOTE = {
  id: "mx7ws7d22gdtdk", pageId: "8519462574", title: "2026-12-03 — DX Academy: Our Customers", kind: "meeting",
  url: "https://hello.atlassian.net/wiki/spaces/~x/pages/8519462574/2026-12-03+DX+Academy+Our+Customers", date: "2026-12-03", version: 1,
  updated: "2026-12-03T18:48:28.000Z", summary: "DX Academy session.", accountId: null, taskId: "meet1", created: 1, synced: 1,
};
const task = (id: string, num: number, o: Partial<Task> = {}) => ({ id, num, title: `Task ${num}`, desc: "", done: false, pri: 3, due: "2026-12-04", created: 0, projId: null, initId: null, ...o }) as Task;
const base = (): State => migrate({
  version: 2, tasks: [task("meet1", 250, { meeting: { start: "2026-12-03T15:00:00Z", end: "2026-12-03T16:00:00Z" } } as Partial<Task>), task("t259", 259)],
  projects: [], accounts: [{ id: "acme", name: "Acme", health: "healthy", notes: "", contacts: [], created: 0 }], people: [], tickets: [{ id: "tk1", key: "CE-1", title: "A ticket", source: "slack", status: "open", created: 0 }],
  notes: [NOTE],
});

test("migrate turns notes into docs with the same id and auto links, and drops the old field", () => {
  const s = base();
  assert.equal((s as { notes?: unknown }).notes, undefined);
  assert.equal(s.docs!.length, 1);
  const d = s.docs![0];
  assert.deepEqual([d.id, d.app, d.ref, d.kind, d.title, d.site], [NOTE.id, "confluence", NOTE.pageId, "meeting", NOTE.title, "hello.atlassian.net"]);
  assert.deepEqual(d.links, [{ type: "task", id: "meet1", auto: true }]);
  // Running it again (or on a state that has both) doesn't duplicate.
  assert.equal(migrate({ ...s, notes: [NOTE] }).docs!.length, 1);
});

test("links: hand links survive auto re-links; removed auto links stay removed", () => {
  let d = base().docs![0];
  d = link(d, { type: "ticket", id: "tk1" });
  d = setAutoLinks(d, [{ type: "task", id: "meet1" }, { type: "account", id: "acme" }]);
  assert.deepEqual(d.links.map((l) => `${l.type}:${l.id}:${l.auto ? "auto" : "hand"}`).sort(), ["account:acme:auto", "task:meet1:auto", "ticket:tk1:hand"]);
  d = unlink(d, { type: "account", id: "acme" });
  d = setAutoLinks(d, [{ type: "task", id: "meet1" }, { type: "account", id: "acme" }]);
  assert.ok(!d.links.some((l) => l.type === "account"), "an auto link removed by hand isn't re-added");
  d = link(d, { type: "account", id: "acme" });
  assert.deepEqual(d.links.find((l) => l.type === "account"), { type: "account", id: "acme" }, "linking it by hand makes it a hand link");
  assert.equal(d.unlinked, undefined);
  d = setAutoLinks(d, []);
  assert.deepEqual(d.links.map((l) => l.type).sort(), ["account", "ticket"], "a sync that finds nothing keeps hand links only");
});

test("taskRefs finds real tasks mentioned as T-123, not other numbers", () => {
  const s = base();
  assert.deepEqual(taskRefs(s, "Deck for T-259 (see T-9999, AT-259, T-2590)"), ["t259"]);
});

const page = (o: Partial<MirrorResult["pages"][number]> = {}): MirrorResult["pages"][number] => ({
  pageId: NOTE.pageId, title: NOTE.title, kind: "meeting", url: NOTE.url, date: "2026-12-03", version: 2, updated: "2026-12-04T10:00:00.000Z",
  summary: "Updated summary.", accountId: null, people: [], taskId: "meet1", ...o,
});
const mirror = (pages: MirrorResult["pages"], bodies: Record<string, string> = {}, complete = true): Omit<MirrorResult, "costUsd"> => ({
  pages, items: [], questions: [], listed: new Map(pages.map((p) => [p.pageId, { title: p.title, kind: p.kind }])), complete, rejected: 0, note: "", bodies,
});

test("a re-sync of the DX Academy note keeps its meeting link and a hand link, and auto-links T-refs in the body", () => {
  let s = base();
  s = { ...s, docs: s.docs!.map((d) => link(d, { type: "ticket", id: "tk1" })) };
  const out = applyMirror(s, mirror([page()], { [NOTE.pageId]: "Next: build the capstone deck (T-259)." })).state;
  const d = out.docs!.find((x) => x.id === NOTE.id)!;
  assert.equal(out.docs!.length, 1);
  assert.equal(d.summary, "Updated summary.");
  assert.equal(d.version, 2);
  assert.deepEqual(d.links.map((l) => `${l.type}:${l.id}:${l.auto ? "auto" : "hand"}`).sort(), ["task:meet1:auto", "task:t259:auto", "ticket:tk1:hand"]);
  assert.deepEqual(docsFor(out, { task: "t259" }).map((x) => x.id), [NOTE.id]);
});

test("a re-read that misses the meeting (or account, or people) keeps the earlier automatic ones; a different match replaces them", () => {
  const s = base();
  const missed = applyMirror(s, mirror([page({ taskId: null })], { [NOTE.pageId]: "" })).state.docs![0];
  assert.deepEqual(missed.links, [{ type: "task", id: "meet1", auto: true }]);
  const withAcct = applyMirror(s, mirror([page({ accountId: "acme" })])).state;
  const again = applyMirror(withAcct, mirror([page({ accountId: null, taskId: null })])).state.docs![0];
  assert.deepEqual(again.links.map((l) => l.type + ":" + l.id).sort(), ["account:acme", "task:meet1"]);
  const moved = applyMirror(withAcct, mirror([page({ taskId: "t259" })])).state.docs![0];
  assert.ok(!moved.links.some((l) => l.id === "meet1"), "a different meeting match replaces the old one");
});

test("the mirror leaves docs added by link alone, and keeps a note that left the space only if it has hand links", () => {
  let s = base();
  const deck = newDoc(DECK, [{ type: "task", id: "t259" }]);
  s = { ...s, docs: [...s.docs!, deck] };
  // The page is gone from the notes space (complete listing without it).
  const gone = applyMirror(s, mirror([])).state;
  assert.deepEqual(gone.docs!.map((d) => d.id), [deck.id], "a note with only auto links is dropped; the deck stays");
  const kept = applyMirror({ ...s, docs: s.docs!.map((d) => (d.kind ? link(d, { type: "ticket", id: "tk1" }) : d)) }, mirror([])).state;
  const k = kept.docs!.find((d) => d.id === NOTE.id)!;
  assert.equal(k.kind, undefined);
  assert.deepEqual(k.links, [{ type: "ticket", id: "tk1" }]);
});

test("Slides links are recognized, can be read but not synced", () => {
  assert.deepEqual(parseDocUrl(DECK), { app: "gslides", id: "17KB8zph7s6TRtyTWYMRpxSDkHgKsaLrxibBLPIzpQiw", url: DECK });
  assert.throws(() => newSyncedNote({ source: DECK, copies: [{ create: "gdoc" }] }), /can't be a synced source/);
  assert.throws(() => newSyncedNote({ source: "https://docs.google.com/document/d/1AAAAAAAAAAAAAAAAAAAA/edit", copies: [{ url: DECK }] }), /can't be a copy/);
  const reads = planReads([{ app: "gslides", id: "deck1", url: DECK }, { app: "gsheet", id: "sheet1", url: "" }], { model: "m", site: "x" });
  assert.deepEqual(reads.map((r) => r.tool.split("__").pop()), ["get_file_metadata", "read_presentation", "get_file_metadata", "get_spreadsheet", "get_values"]);
});

// Shapes as the claude.ai connectors return them (trimmed from real responses).
const SLIDES = { content: { title: "Capstone Pitch: DX for Meridian Health Systems", slides: [
  { objectId: "p", pageElements: [{ shape: { placeholder: { type: "CENTERED_TITLE" }, text: { textElements: [{}, { textRun: { content: "Faster releases, without adding compliance risk\n" } }] } } },
    { shape: { placeholder: { type: "SUBTITLE" }, text: { textElements: [{ textRun: { content: "DX for Meridian Health Systems\n" } }] } } }],
    slideProperties: { notesPage: { notesProperties: { speakerNotesObjectId: "i3" }, pageElements: [{ objectId: "i2", shape: {} }, { objectId: "i3", shape: { text: { textElements: [{ textRun: { content: "PRESENTER: Ben (~30s)\n" } }] } } }] } } },
  { objectId: "s2", pageElements: [{ shape: { placeholder: { type: "TITLE" }, text: { textElements: [{ textRun: { content: "Challenge: you can feel the slowdown\n" } }] } } }] },
] } };
const DRIVE = { mimeType: "application/vnd.google-apps.presentation", modifiedTime: "2026-12-04T16:48:39.773Z", owner: "b@x.com", ownerName: "Ben Kulka", title: "Capstone Pitch: DX for Meridian Health Systems" };
const TABS = { content: { properties: { title: "CE Data Cloud Video Series" }, sheets: [{ properties: { title: "Customer-Facing" } }, { properties: { title: "INTERNAL ONLY" } }] } };
const ROWS = { range: "'Customer-Facing'!A1:L8", values: [["Tags", "Topic", "Author"], [], ["(ALL DX)", "User Provisioning", "Ivan"]] };
const mcp = (o: unknown) => ({ content: [{ type: "text", text: JSON.stringify(o) }] });

test("connector output → outline, owner, modified, tabs and first rows", () => {
  let m = absorb({}, { part: "meta", app: "gslides" }, mcp(DRIVE));
  m = absorb(m, { part: "content", app: "gslides" }, mcp(SLIDES));
  assert.deepEqual([m.title, m.owner, m.modified], [DRIVE.title, "Ben Kulka", DRIVE.modifiedTime]);
  assert.deepEqual(m.outline, [{ title: "Faster releases, without adding compliance risk", notes: "PRESENTER: Ben (~30s)" }, { title: "Challenge: you can feel the slowdown" }]);
  assert.match(m.markdown!, /^## 1\. Faster releases[\s\S]*- DX for Meridian Health Systems[\s\S]*Speaker notes:\*\* PRESENTER/);
  assert.match(readGslides(mcp(SLIDES))!.markdown, /## 2\. Challenge/);

  // Rows can arrive before or after the tab names.
  for (const order of [["tabs", "rows"], ["rows", "tabs"]] as const) {
    let s = {};
    for (const part of order) s = absorb(s, { part, app: "gsheet" }, mcp(part === "tabs" ? TABS : ROWS));
    assert.deepEqual(s, { title: "CE Data Cloud Video Series", sheets: [{ name: "Customer-Facing", rows: [["Tags", "Topic", "Author"], [], ["(ALL DX)", "User Provisioning", "Ivan"]] }, { name: "INTERNAL ONLY" }] });
  }
  assert.match(absorb({}, { part: "content", app: "gdoc" }, { isError: true, content: [{ type: "text", text: "Error: 404" }] }).error!, /couldn't read/);
});

test("applying a read fills the doc in and auto-links tasks the deck mentions, keeping hand links", () => {
  const s = base();
  const deck: Doc = newDoc(DECK, [{ type: "ticket", id: "tk1" }]);
  const d = applyMeta(s, deck, { title: "Capstone", modified: "2026-12-04T16:48:39.773Z", owner: "Ben", outline: [{ title: "Intro", notes: "For T-259" }] }, 5);
  assert.deepEqual([d.title, d.updated, d.owner, d.synced], ["Capstone", "2026-12-04T16:48:39.773Z", "Ben", 5]);
  assert.deepEqual(d.links, [{ type: "ticket", id: "tk1" }, { type: "task", id: "t259", auto: true }]);
  const failed = applyMeta(s, d, { error: "couldn't read it (Google Slides)" }, 6);
  assert.deepEqual([failed.title, failed.error], ["Capstone", "couldn't read it (Google Slides)"], "a failed read keeps what was there");
});

test("subLinks rolls up docs linked to subtasks (any depth), skipping ones already on the task", () => {
  const t = (id: string, parentId?: string) => ({ id, parentId, title: id }) as Task;
  const d = (id: string, ...tasks: string[]) => ({ id, created: 1, links: tasks.map((x) => ({ type: "task", id: x })) }) as unknown as Doc;
  const S = { tasks: [t("p"), t("a", "p"), t("b", "a"), t("x")], docs: [d("d1", "a"), d("d2", "b", "a"), d("d3", "p", "a"), d("d4", "x")] };
  const got = subLinks(S, "p").map((r) => [r.doc.id, r.from.map((f) => f.id).sort()]).sort();
  assert.deepEqual(got, [["d1", ["a"]], ["d2", ["a", "b"]]]);
  assert.equal(subLinks(S, "x").length, 0); // no subtasks
  assert.equal(subLinks(S, "b").length, 0); // leaf
});
