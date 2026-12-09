// Mentions for hover cards (lib/mentions.ts): links, entity names and refs, and DX glossary terms.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildIndex, findMentions, linkTarget, parseHover, tagMentions } from "../lib/mentions";
import { DX_GLOSSARY } from "../lib/dxGlossary";
import type { State } from "../lib/model";

const S = {
  people: [{ id: "p1", name: "Jane Doe", created: 0 }, { id: "p2", name: "Al", created: 0 }],
  accounts: [{ id: "a1", name: "Acme", color: "#000", health: "healthy", notes: "", contacts: [], created: 0 }],
  tasks: [{ id: "t1", num: 42, title: "Fix", desc: "", done: false, due: null, pri: 2, projId: null, initId: null, created: 0 }],
  tickets: [{ id: "k1", key: "SUP-123", source: "jira", title: "Broken", status: "open", url: "https://x.atlassian.net/browse/SUP-123", created: 0, updated: 0 }],
  docs: [],
} as unknown as State;

test("entities are tagged at every mention, glossary terms only at the first", () => {
  const out = tagMentions("<p>Jane Doe at Acme: DXI fell; DXI again. See T-42 and SUP-123, Jane Doe.</p>", S);
  assert.equal(out.match(/data-hover="person:p1"/g)?.length, 2);
  assert.match(out, /data-hover="account:a1">Acme</);
  assert.equal(out.match(/data-hover="gloss:dxi"/g)?.length, 1);
  assert.match(out, /data-hover="task:t1">T-42</);
  assert.match(out, /data-hover="ticket:k1">SUP-123</);
});

test("names match exactly; capitals-only aliases need capitals; unknown refs are left alone", () => {
  const out = tagMentions("<p>acme and dxi, T-99, Al, a snapshot</p>", S);
  assert.doesNotMatch(out, /account:|gloss:dxi|task:|person:p2/);
  assert.match(out, /gloss:snapshot/);
});

test("longest alias wins", () => {
  assert.match(tagMentions("<p>the DX Core 4 framework</p>", S), /data-hover="gloss:core4">DX Core 4</);
  assert.match(tagMentions("<p>driver scores dropped</p>", S), />driver scores</);
});

test("text in links and code isn't tagged; links get their own target", () => {
  const out = tagMentions('<p><a href="https://x.atlassian.net/browse/SUP-123" title="t">Acme ticket</a> <code>DXI</code> <a href="https://example.com/a?b=1&amp;c=2">x</a> <a href="ref:person/p1">her</a></p>', S);
  assert.match(out, /<a data-hover="ticket:k1" href=/);
  assert.doesNotMatch(out, /title="t"/);
  assert.doesNotMatch(out, /account:a1|gloss:dxi/);
  assert.match(out, /<a data-hover="link:" href="https:\/\/example.com/);
  assert.match(out, /<a data-hover="person:p1"/);
});

test("findMentions: plain-text matches for the live editor decorations (lib/mentionDecorations.ts)", () => {
  const ix = buildIndex(S, DX_GLOSSARY);
  const text = "Jane Doe at Acme: DXI fell; DXI again. See T-42 and SUP-123, Jane Doe.";
  const hits = findMentions(text, ix);
  const at = (start: number, end: number) => text.slice(start, end);
  assert.deepEqual(hits.filter((h) => h.kind === "person").map((h) => at(h.start, h.end)), ["Jane Doe", "Jane Doe"]);
  assert.deepEqual(hits.filter((h) => h.kind === "gloss").map((h) => at(h.start, h.end)), ["DXI"]); // first mention only
  assert.deepEqual(hits.find((h) => h.kind === "task"), { start: text.indexOf("T-42"), end: text.indexOf("T-42") + 4, kind: "task", id: "t1" });
  assert.deepEqual(hits.find((h) => h.kind === "ticket"), { start: text.indexOf("SUP-123"), end: text.indexOf("SUP-123") + 7, kind: "ticket", id: "k1" });
});

test("link targets and hover values", () => {
  assert.equal(linkTarget(S, "mailto:x@y.z"), null);
  assert.equal(linkTarget(S, "ref:project/x"), null);
  assert.deepEqual(parseHover("gloss:dxi"), { kind: "gloss", id: "dxi" });
  assert.equal(parseHover("nope:1"), null);
});
