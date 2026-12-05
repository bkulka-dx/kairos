// Loom (lib/loom.ts): identifiers, the connector output parsers (listLoomObjects, getLoomObjectsContent, in the shapes the
// connector may use), transcript text, and matching a recording to its calendar meeting task.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendLines, cursorsOf, identifierOf, matchMeeting, parseContent, parseList, transcriptText, windowFor } from "../lib/loom";
import type { Task } from "../lib/model";

const VID = "0123456789abcdef0123456789abcdef";
const ARI = `ari:cloud:loom:a436116f-02ce-4520-8fbb-7301462a1674:video/${VID}`;
const mcp = (o: unknown) => ({ content: [{ type: "text", text: JSON.stringify(o) }] });

test("identifiers: ARIs pass through, URLs and bare ids become share links, other text is rejected", () => {
  assert.equal(identifierOf(ARI), ARI);
  assert.equal(identifierOf(`https://www.loom.com/embed/${VID}?t=3`), `https://www.loom.com/share/${VID}`);
  assert.equal(identifierOf(VID), `https://www.loom.com/share/${VID}`);
  assert.equal(identifierOf("T-42"), null);
  assert.equal(identifierOf(`https://example.com/${VID}`), null);
});

test("listLoomObjects: items, pagination, through MCP content blocks", () => {
  const out = parseList(mcp({ data: { items: [
    { ari: ARI, title: "Acme onboarding", url: `https://www.loom.com/share/${VID}`, createdAt: "2026-12-03T17:02:00Z", durationMs: 1_800_000,
      artifactType: "MEETING_RECORDING", descriptionSummary: "Kickoff.", availableComponents: ["transcript", "agentBrief"] },
    { title: "not a recording" },
  ], hasNextPage: true, nextOffset: 25 } }));
  assert.ok(out);
  assert.equal(out.items.length, 1);
  assert.deepEqual({ ...out.items[0], seen: 0 }, {
    ari: ARI, id: VID, url: `https://www.loom.com/share/${VID}`, title: "Acme onboarding", created: "2026-12-03T17:02:00Z",
    durationSec: 1800, type: "meeting", summary: "Kickoff.", components: ["transcript", "agentBrief"], seen: 0,
  });
  assert.equal(out.hasNextPage, true);
  assert.equal(out.nextOffset, 25);
  assert.deepEqual(parseList(mcp({ data: { items: [], hasNextPage: false } }))?.items, []);
});

test("getLoomObjectsContent: brief, action items, transcript segments and cursors", () => {
  const raw = mcp({ data: { results: [{ identifier: ARI, status: "OK", result: {
    ari: ARI, title: "Acme onboarding",
    agentBrief: { markdown: "## Summary\nAgreed on SSO rollout." },
    actionItems: [{ text: "Send the SSO plan", assignee: { name: "Ben" } }, "Book a follow-up"],
    transcript: { segments: [{ startMs: 0, speaker: { name: "Ana" }, text: "Hi all." }, { startMs: 4000, speaker: { name: "Ana" }, text: "Let's start." }, { startMs: 65000, speaker: { name: "Ben" }, text: "Sounds good." }], nextCursor: "c1" },
  } }] } });
  const [c] = parseContent(raw);
  assert.equal(c.key, ARI);
  assert.equal(c.brief, "## Summary\nAgreed on SSO rollout.");
  assert.deepEqual(c.actionItems, [{ text: "Send the SSO plan", owner: "Ben" }, { text: "Book a follow-up" }]);
  assert.equal(c.transcript.length, 3);
  assert.deepEqual(cursorsOf(raw), ["c1"]);
  assert.equal(transcriptText(c.transcript).text, "[0:00] Ana: Hi all. Let's start.\n[1:05] Ben: Sounds good.");
  assert.deepEqual(transcriptText(c.transcript, 30), { text: "", truncated: true });
});

test("getLoomObjectsContent: a failed identifier reports its error", () => {
  const [c] = parseContent(mcp({ data: { results: [{ identifier: ARI, status: "NOT_FOUND", message: "No such video" }] } }));
  assert.equal(c.error, "No such video");
});

test("appendLines skips a resumed page's repeated segment", () => {
  const have = [{ at: 0, text: "a" }, { at: 5, text: "b" }];
  appendLines(have, [{ at: 5, text: "b" }, { at: 9, text: "c" }]);
  assert.deepEqual(have.map((l) => l.text), ["a", "b", "c"]);
});

const meet = (id: string, title: string, start: string, end: string) =>
  ({ id, title, due: start.slice(0, 10), meeting: { id, calendar: "primary", start, end } }) as unknown as Task;

test("matchMeeting: the meeting running when the recording started; title breaks ties; same-day title fallback", () => {
  const tasks = [
    meet("a", "Acme onboarding", "2026-12-03T17:00:00Z", "2026-12-03T17:30:00Z"),
    meet("b", "Globex QBR", "2026-12-03T17:00:00Z", "2026-12-03T18:00:00Z"),
    meet("c", "Initech sync", "2026-12-03T20:00:00Z", "2026-12-03T20:30:00Z"),
  ];
  const S = { tasks };
  assert.equal(matchMeeting(S, { title: "Acme onboarding", created: "2026-12-03T17:02:00Z" })?.id, "a");
  assert.equal(matchMeeting(S, { title: "Globex QBR recording", created: "2026-12-03T17:02:00Z" })?.id, "b");
  assert.equal(matchMeeting(S, { title: "Initech", created: "2026-12-03T19:55:00Z" })?.id, "c"); // 5 min early
  assert.equal(matchMeeting(S, { title: "Something else", created: "2026-12-03T22:00:00Z" }), undefined);
  assert.equal(matchMeeting(S, { title: "Untimed", created: undefined }), undefined);
  assert.deepEqual(windowFor(tasks[0]), { from: "2026-12-03T16:45:00.000Z", to: "2026-12-03T20:30:00.000Z" });
});
