// benbot's questions on notes (notes/src/server/questions.ts, mirror.ts): forms, the model ladder (never past Opus: then a task),
// edit guards, and reading comment replies.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ANSWER_MODELS, escalate, type NoteQuestion } from "../../notes/src/index";
import { applyAnswer, checkEdit, cleanFields, commentIdOf, localIds, planQuestions, questionKey, repliesOf, answerText, type ApplyOnce } from "../../notes/src/server/questions";
import { validate } from "../../notes/src/server/mirror";
import { newSeen } from "../../notes/src/server/confluence";

const C = { site: "hello.atlassian.net", model: "claude-haiku-5-5", maxPerRun: 8 };
const Q = (o: Partial<NoteQuestion> = {}): NoteQuestion => ({
  id: "q1", key: "q:1:x", pageId: "123", pageUrl: "https://hello.atlassian.net/wiki/pages/viewpage.action?pageId=123", pageTitle: "2026-12-03 — Acme sync",
  question: "Who owns the SSO guide?", fields: cleanFields(undefined), plan: "haiku", effect: "edit-note", status: "open", commentId: "555",
  askedBy: "notes-sync", created: 0, answer: { answer: "Priya" }, ...o,
});

test("the ladder is Haiku → Sonnet → Opus → a task, and never anything bigger", () => {
  assert.deepEqual([...ANSWER_MODELS], ["haiku", "sonnet", "opus"]);
  assert.deepEqual(["haiku", "sonnet", "opus"].map((m) => escalate(m as "haiku")), ["sonnet", "opus", "task"]);
  assert.ok(!JSON.stringify(ANSWER_MODELS).includes("fable"));
});

test("applyAnswer moves up a model only when one can't, and ends in a task past Opus", async () => {
  const calls: string[] = [];
  const fake = (results: Record<string, Partial<Awaited<ReturnType<ApplyOnce>>>>): ApplyOnce => async (_c, _q, m) => {
    calls.push(m);
    return { applied: false, summary: "", needs_bigger_model: false, needs_ben: false, task_title: null, edited: false, replied: [], costUsd: 0.01, ...results[m] };
  };
  let r = await applyAnswer(C, Q(), fake({ haiku: { applied: true, edited: true, summary: "Set the owner to Priya." } }));
  assert.deepEqual([r.model, r.tried, r.edited, calls], ["haiku", ["haiku"], true, ["haiku"]]);

  calls.length = 0;
  r = await applyAnswer(C, Q(), fake({ haiku: { needs_bigger_model: true }, sonnet: { applied: true, summary: "Merged." } }));
  assert.deepEqual([r.model, r.tried], ["sonnet", ["haiku", "sonnet"]]);

  calls.length = 0;
  r = await applyAnswer(C, Q(), fake({ haiku: { needs_bigger_model: true }, sonnet: { needs_bigger_model: true }, opus: { needs_bigger_model: true } }));
  assert.equal(r.model, "task");
  assert.deepEqual(calls, ["haiku", "sonnet", "opus"], "stops at Opus");
  assert.ok(r.task);

  calls.length = 0;
  r = await applyAnswer(C, Q(), fake({ haiku: { needs_ben: true, task_title: "Ask Priya for the SSO doc" } }));
  assert.deepEqual([r.model, r.task, calls], ["task", "Ask Priya for the SSO doc", ["haiku"]]);

  calls.length = 0;
  r = await applyAnswer(C, Q({ plan: "task" }), fake({}));
  assert.deepEqual([r.model, calls.length], ["task", 0], "a question planned as a task never calls a model");

  calls.length = 0;
  r = await applyAnswer(C, Q({ plan: "sonnet" }), fake({ sonnet: { needs_bigger_model: true, replied: ["9"] } }));
  assert.deepEqual(calls, ["sonnet"], "no escalation once something was written");
});

test("edit guard: that page, granular edits on nodes that exist", () => {
  const ids = localIds('<p local-id="a1">x</p><ul data-local-id="b2"></ul>');
  assert.deepEqual([...ids], ["a1", "b2"]);
  const q = Q();
  assert.equal(checkEdit(q, { contentId: "123", edits: [{ name: "replaceNode", localId: "a1", value: "<p>y</p>" }] }, ids), "");
  assert.match(checkEdit(q, { contentId: "999", edits: [{ name: "replaceNode", localId: "a1" }] }, ids), /Only the question's page/);
  assert.match(checkEdit(q, { contentId: "123", body: { value: "all new" } }, ids), /granular/);
  assert.match(checkEdit(q, { contentId: "123", edits: [{ name: "deleteNode", localId: "a1" }] }, ids), /isn't allowed/);
  assert.match(checkEdit(q, { contentId: "123", edits: [{ name: "replaceNode", localId: "zz" }] }, ids), /No node/);
  assert.match(checkEdit(q, { contentId: "123", edits: [{ name: "replaceNode", localId: "a1" }] }, null), /Read the page first/);
  assert.match(checkEdit(Q({ effect: "reply" }), { contentId: "123", edits: [{ name: "replaceNode", localId: "a1" }] }, ids), /only gets a reply/);
});

test("forms are cleaned up, answers read as text", () => {
  const f = cleanFields([{ label: "Owner", kind: "choice", options: ["Ben", "Priya", "Ben"] }, { label: "Owner", kind: "date" }, { label: "Bad", kind: "choice", options: ["one"] }]);
  assert.deepEqual(f.map((x) => [x.key, x.kind, x.options]), [["owner", "choice", ["Ben", "Priya"]], ["owner_", "date", undefined], ["bad", "text", undefined]]);
  assert.deepEqual(cleanFields([]), [{ key: "answer", label: "Answer", kind: "longtext", required: true }]);
  assert.equal(answerText({ fields: f, answer: { owner: "Priya", owner_: "2026-12-10" } }), "Owner: Priya\nOwner: 2026-12-10");
  assert.equal(questionKey("1", "Who  owns it?"), questionKey("1", "who owns it?"));
});

test("posting plan, comment ids, and replies (own replies aren't answers)", () => {
  const steps = planQuestions([Q({ id: "a", status: "pending", commentId: undefined }), Q({ id: "b", status: "pending", commentId: undefined }), Q({ id: "c", pageId: "777" })], 8);
  assert.deepEqual(steps.map((s) => `${s.kind}:${s.pageId}:${s.qid ?? ""}`), ["read:123:", "post:123:a", "post:123:b", "list:777:"]);
  assert.equal(commentIdOf([{ type: "text", text: JSON.stringify({ id: "98765", status: "current" }) }]), "98765");
  const out = [{ type: "text", text: JSON.stringify({ results: [{ id: "555", body: { value: "q" }, replies: [{ id: "601", body: { value: "Priya owns it" } }, { id: "602", body: "✅ Set owner" }] }] }) }];
  assert.deepEqual(repliesOf(out, ["555"]).get("555"), [{ id: "601", text: "Priya owns it" }, { id: "602", text: "✅ Set owner" }]);
});

test("the mirror's questions: anchors must be on the page, Fable can't be picked, known ones aren't re-asked", () => {
  const c = { site: "hello.atlassian.net", root: "1", sections: { meeting: "10" }, model: "m", maxPages: 40, inbox: { dir: null, slackChannel: null, loom: false, maxItems: 1 }, stateDir: "/tmp" };
  const seen = newSeen();
  seen.pages.set("123", { id: "123", title: "2026-12-03 — Acme", kind: "meeting" });
  seen.listed.add("123");
  seen.bodies.set("123", "Action items: send the SSO guide (owner?)");
  const q = (question: string, anchor: string | null, answer_model: string) => ({ question, why: "No owner", anchor, fields: [{ label: "Owner", kind: "text" as const, options: null, required: true }], answer_model: answer_model as "haiku", model_why: "one edit", effect: "edit-note" as const });
  const answer = { listed: true, note: "", pages: [{ page_id: "123", date: null, summary: "s", account_id: null, people: [], meeting_id: null, action_items: [],
    questions: [q("Who owns the SSO guide?", "send the SSO guide", "haiku"), q("Is it due Friday?", "not on the page", "fable"), q("Third?", null, "opus")] }] };
  const r = validate(c, { today: "2026-12-04", accounts: [], people: [], meetings: [] }, answer, seen, {}, { 123: [questionKey("123", "Third?")] });
  assert.equal(r.questions.length, 2);
  assert.equal(r.questions[0].anchor, "send the SSO guide");
  assert.equal(r.questions[1].anchor, undefined, "an anchor not on the page is dropped");
  assert.equal(r.questions[1].plan, "haiku", "anything outside Haiku/Sonnet/Opus/task falls back to the smallest");
});
