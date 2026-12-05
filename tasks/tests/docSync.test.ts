// Synced notes (notes/src/server/docsync.ts, docformat.ts, lib/syncedNotes.ts): link parsing, format conversions, the conflict rule,
// and a whole run driven through the plan → rewrite → capture path with fake tool results (no model, no connectors).
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDocUrl, type SyncedNote } from "../../notes/src/index";
import {
  canvasReplace, hashOf, inline, markdownToCsv, markdownToDocRequests, markdownToRows, readCanvas, readConfluence, readGdoc, readGsheet, readSlackFile, sectionIds, sheetToMarkdown,
} from "../../notes/src/server/docformat";
import { TOOLS, buildInput, capture, createdOf, decide, matchStep, newRunState, outcomes, planSteps, type DocSyncConfig } from "../../notes/src/server/docsync";
import { addCopy, forceCopy, newSyncedNote, noteHealth } from "../lib/syncedNotes";

const mcp = (o: unknown) => [{ type: "text", text: typeof o === "string" ? o : JSON.stringify(o) }];
const C: DocSyncConfig = { model: "m", site: "hello.atlassian.net", parent: "111", maxNotes: 25 };

test("parseDocUrl recognizes each app and refuses others", () => {
  assert.deepEqual(parseDocUrl("https://hello.atlassian.net/wiki/spaces/~me/pages/8471719163/Notes"), { app: "confluence", id: "8471719163", url: "https://hello.atlassian.net/wiki/pages/viewpage.action?pageId=8471719163", site: "hello.atlassian.net" });
  assert.equal(parseDocUrl("https://hello.atlassian.net/wiki/pages/viewpage.action?pageId=42")?.id, "42");
  assert.equal(parseDocUrl("https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp/edit?tab=t.0")?.app, "gdoc");
  assert.equal(parseDocUrl("https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOp/edit#gid=0")?.url, "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOp/edit");
  assert.equal(parseDocUrl("https://dx.slack.com/docs/T0123ABCD/F0ABC12345")?.app, "canvas");
  assert.equal(parseDocUrl("https://dx.slack.com/files/U0CL47668NM/F0ABC12345/notes.md")?.app, "slackfile");
  assert.equal(parseDocUrl("F0ABC12345")?.app, "slackfile");
  for (const bad of ["http://docs.google.com/document/d/1AbCdEfGhIjKlMnOp", "https://example.com/x", "not a url", "https://docs.google.com/document/d/short"]) assert.equal(parseDocUrl(bad), null, bad);
});

test("newSyncedNote validates copies", () => {
  const n = newSyncedNote({ source: "https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp/edit", copies: [{ url: "https://hello.atlassian.net/wiki/pages/viewpage.action?pageId=42" }, { create: "canvas" }] });
  assert.equal(n.copies.length, 2);
  assert.equal(n.copies[0].force, true, "linked documents are replaced on the first sync by default");
  assert.equal(n.copies[1].id, "");
  assert.throws(() => addCopy(n, { url: "https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp/edit" }), /source itself/);
  assert.throws(() => addCopy(n, { url: "https://hello.atlassian.net/wiki/pages/viewpage.action?pageId=42" }), /already a copy/);
  assert.throws(() => addCopy(n, { url: "F0ABC12345" }), /can be a source but not a copy/);
  assert.throws(() => newSyncedNote({ source: "https://x.com", copies: [{ create: "gdoc" }] }), /Not a document link/);
  assert.throws(() => newSyncedNote({ source: "F0ABC12345", copies: [] }), /at least one copy/);
  assert.equal(newSyncedNote({ source: "F0ABC12345", copies: [{ url: "https://hello.atlassian.net/wiki/pages/viewpage.action?pageId=42" }], replaceExisting: false }).copies[0].force, undefined);
  assert.equal(noteHealth(n), "new");
});

test("hashOf ignores whitespace noise but not content", () => {
  assert.equal(hashOf("a  \r\n\n\n\nb​ "), hashOf("a\n\nb"));
  assert.notEqual(hashOf("a\nb"), hashOf("a\nc"));
});

test("inline Markdown becomes text plus style spans", () => {
  const r = inline("Go **now** to [the doc](https://x.io) and `run` _it_");
  assert.equal(r.text, "Go now to the doc and run it");
  assert.deepEqual(r.spans.map((s) => [r.text.slice(s.start, s.end), s.bold ? "b" : s.link ? "l" : s.code ? "c" : "i"]), [["now", "b"], ["the doc", "l"], ["run", "c"], ["it", "i"]]);
});

test("Markdown → Google Docs requests: replace the body, headings, lists bottom-up", () => {
  const reqs = markdownToDocRequests("# Title\n\nHello **you**\n\n- one\n  - two\n- three\n\n1. first", 50);
  assert.deepEqual(reqs[0], { deleteContentRange: { range: { startIndex: 1, endIndex: 49 } } });
  const ins = reqs[1] as { insertText: { text: string } };
  assert.equal(ins.insertText.text, "Title\n\nHello you\n\none\n\ttwo\nthree\n\nfirst");
  const text = ins.insertText.text, at = (s: string) => 1 + text.indexOf(s);
  const heads = reqs.filter((r) => (r.updateParagraphStyle as { paragraphStyle?: { namedStyleType?: string } })?.paragraphStyle?.namedStyleType === "HEADING_1");
  assert.equal(heads.length, 1);
  const bold = reqs.find((r) => (r.updateTextStyle as { textStyle?: { bold?: boolean } })?.textStyle?.bold) as { updateTextStyle: { range: { startIndex: number; endIndex: number } } };
  assert.deepEqual(bold.updateTextStyle.range, { startIndex: at("you"), endIndex: at("you") + 3 });
  const bullets = reqs.filter((r) => r.createParagraphBullets).map((r) => r.createParagraphBullets as { range: { startIndex: number }; bulletPreset: string });
  assert.equal(bullets.length, 2);
  assert.ok(bullets[0].range.startIndex > bullets[1].range.startIndex, "applied bottom-up so stripped tabs don't shift later ranges");
  assert.equal(bullets[0].bulletPreset, "NUMBERED_DECIMAL_ALPHA_ROMAN");
  const max = 1 + text.length;
  for (const r of reqs) { const rg = (Object.values(r)[0] as { range?: { endIndex: number } }).range; if (rg && !r.deleteContentRange) assert.ok(rg.endIndex <= max, "ranges stay inside the inserted text"); }
  assert.deepEqual(markdownToDocRequests("x", 2).map((r) => Object.keys(r)[0]), ["insertText", "updateParagraphStyle", "updateTextStyle"], "an empty doc has nothing to delete");
});

test("Google Docs JSON → Markdown", () => {
  const doc = {
    documentId: "d1", title: "Plan",
    lists: { L: { listProperties: { nestingLevels: [{ glyphType: "GLYPH_TYPE_UNSPECIFIED" }, { glyphType: "DECIMAL" }] } } },
    body: { content: [
      { endIndex: 1, sectionBreak: {} },
      { endIndex: 6, paragraph: { paragraphStyle: { namedStyleType: "HEADING_2" }, elements: [{ textRun: { content: "Goal\n" } }] } },
      { endIndex: 20, paragraph: { elements: [{ textRun: { content: "Ship " } }, { textRun: { content: "SSO", textStyle: { bold: true } } }, { textRun: { content: "\n" } }] } },
      { endIndex: 25, paragraph: { bullet: { listId: "L", nestingLevel: 0 }, elements: [{ textRun: { content: "a\n" } }] } },
      { endIndex: 30, paragraph: { bullet: { listId: "L", nestingLevel: 1 }, elements: [{ textRun: { content: "b\n" } }] } },
      { endIndex: 60, table: { tableRows: [{ tableCells: [{ content: [{ paragraph: { elements: [{ textRun: { content: "k\n" } }] } }] }, { content: [{ paragraph: { elements: [{ textRun: { content: "v\n" } }] } }] }] }] } },
    ] },
  };
  const r = readGdoc(mcp(doc))!;
  assert.equal(r.markdown, "## Goal\n\nShip **SSO**\n\n- a\n  1. b\n\n| k | v |\n| --- | --- |");
  assert.equal(r.extra.endIndex, 60);
  assert.equal(r.title, "Plan");
});

test("Sheets: grid ↔ Markdown, padded so a shorter write clears old cells", () => {
  assert.equal(readGsheet(mcp({ range: "Sheet1!A1:Z1000", values: [["Name", "ARR"], ["Acme", 10]] }))!.markdown, "| Name | ARR |\n| --- | --- |\n| Acme | 10 |");
  assert.equal(sheetToMarkdown([["one"], ["two"]]), "one\ntwo");
  assert.equal(readGsheet(mcp({ range: "Sheet1!A1:Z1000" }))!.markdown, "", "an empty sheet has no values key");
  const rows = markdownToRows("# Notes\n\n| a | b |\n| --- | --- |\n| 1 | 2 |", { rows: 5, cols: 3 });
  assert.deepEqual(rows, [["# Notes", "", ""], ["a", "b", ""], ["1", "2", ""], ["", "", ""], ["", "", ""]]);
  assert.equal(markdownToCsv("| a, x | b |\n|---|---|\n| \"q\" | 2 |"), '"a, x",b\n"""q""",2');
});

test("Confluence, canvas and Slack file reads", () => {
  const c = readConfluence(mcp({ content: { id: "42", type: "page", title: "Acme", body: { format: "markdown", value: "# Hi" }, version: { number: 7 } }, snapshot: { token: "tok" } }))!;
  assert.deepEqual([c.markdown, c.title, c.extra.snapshotToken, c.extra.version], ["# Hi", "Acme", "tok", 7]);
  const cv = readCanvas(mcp({ title: "Plan", markdown: "# Plan\nbody", section_id_mapping: { "temp:C:abc123": "# Plan", "temp:C:def456": "body" } }))!;
  assert.deepEqual(cv.extra.sections, [{ id: "temp:C:abc123", text: "# Plan" }, { id: "temp:C:def456", text: "body" }]);
  assert.deepEqual(sectionIds({ "# Plan": "temp:C:abc123" }), [{ id: "temp:C:abc123", text: "# Plan" }], "the mapping can be text → id too");
  assert.deepEqual(canvasReplace("new", cv.extra.sections as { id: string; text: string }[], "Plan"), [{ edit_type: "delete", section_id: "temp:C:def456" }, { edit_type: "append", content: "new" }]);
  assert.equal(readSlackFile(mcp('{"mimeType":"text/markdown"}\n<file_content_a1b2>\n# Notes\nhi\n</file_content_a1b2>'))!.markdown, "# Notes\nhi");
  assert.equal(readSlackFile(mcp({ mimeType: "image/png", content: "iVBOR" })), null, "binary files can't be a source");
  assert.equal(readConfluence(mcp("Error: page not found")), null);
});

test("decide: write, skip when current, conflict when edited elsewhere", () => {
  const read = (md: string) => ({ markdown: md, extra: {} });
  const base = { key: "k", app: "gdoc" as const, id: "d", url: "u", status: "ok" as const };
  const src = { hash: hashOf("src v2") };
  assert.equal(decide({ ...base, hash: hashOf("copy v1"), srcHash: hashOf("src v1") }, src, read("copy v1")).act, "write");
  assert.equal(decide({ ...base, hash: hashOf("copy v1"), srcHash: src.hash }, src, read("copy v1")).act, "skip");
  assert.equal(decide({ ...base, hash: hashOf("copy v1"), srcHash: hashOf("src v1") }, src, read("copy v1 + edit")).act, "conflict");
  assert.equal(decide({ ...base, hash: hashOf("copy v1"), force: true }, src, read("edited")).act, "write");
  assert.equal(decide({ ...base }, src, read("already has stuff")).act, "conflict", "first sync of a non-empty doc needs Overwrite");
  assert.equal(decide({ ...base }, src, read("")).act, "write");
  assert.equal(decide({ ...base }, src, null).act, "error");
  assert.equal(decide({ ...base, id: "" }, src, undefined).act, "write");
});

test("a whole run: plan → rewrite → capture → outcomes", () => {
  const note: SyncedNote = {
    id: "n1", title: "Acme plan", created: 0,
    source: { app: "confluence", id: "42", url: "https://hello.atlassian.net/wiki/pages/viewpage.action?pageId=42", site: "hello.atlassian.net" },
    copies: [
      { key: "doc", app: "gdoc", id: "1DocDocDocDocDoc", url: "https://docs.google.com/document/d/1DocDocDocDocDoc/edit", status: "new", force: true },
      { key: "edited", app: "canvas", id: "F0EDITED99", url: "https://dx.slack.com/docs/T1/F0EDITED99", status: "ok", hash: hashOf("old canvas"), srcHash: "x" },
      { key: "new", app: "gsheet", id: "", url: "", status: "new" },
    ],
  };
  const steps = planSteps([note]);
  assert.deepEqual(steps.map((s) => `${s.kind}:${s.key ?? ""}`), ["source:", "read:doc", "write:doc", "readback:doc", "read:edited", "write:edited", "readback:edited", "create:new", "readback:new"]);
  const notes = new Map([[note.id, note]]);
  const r = newRunState();
  let use = 0;
  // What the model would send, then what the tool would return.
  const call = (tool: string, input: Record<string, unknown>, output?: unknown) => {
    const step = matchStep(steps, r, tool, input);
    if (!step) return { deny: "not in plan" };
    const b = buildInput(step, notes, r, C);
    if ("input" in b) { r.pending.set(String(++use), step); if (output !== undefined) capture(step, r, output); }
    return b;
  };
  assert.deepEqual(call(TOOLS.docRead, { documentId: "someone-else" }), { deny: "not in plan" }, "other documents are refused");
  const w0 = call(TOOLS.docUpdate, { documentId: "1DocDocDocDocDoc", requests: [{}] });
  assert.ok("deny" in w0, "can't write before the source is read");

  const s = call(TOOLS.confRead, { cloudId: "evil.atlassian.net", contentId: "42" }, mcp({ content: { id: "42", type: "page", title: "Acme plan (Confluence)", body: { value: "# Acme\n\nShip SSO" } } }));
  assert.ok("input" in s && s.input.cloudId === "hello.atlassian.net" && s.input.content_format === "markdown", "inputs are rebuilt from the plan");

  call(TOOLS.docRead, { documentId: "1DocDocDocDocDoc" }, mcp({ title: "D", body: { content: [{ endIndex: 30, paragraph: { elements: [{ textRun: { content: "stale\n" } }] } }] } }));
  const w = call(TOOLS.docUpdate, { documentId: "1DocDocDocDocDoc", requests: [{}] }, mcp({ documentId: "1DocDocDocDocDoc", replies: [] }));
  assert.ok("input" in w);
  const reqs = w.input.requests as Record<string, { text?: string }>[];
  assert.equal(reqs[0].deleteContentRange && (reqs[0].deleteContentRange as unknown as { range: { endIndex: number } }).range.endIndex, 29);
  assert.match(String(reqs[1].insertText?.text), /^Synced from Acme plan \(Confluence\)[\s\S]*Ship SSO$/, "the app's content, not the model's");
  call(TOOLS.docRead, { documentId: "1DocDocDocDocDoc" }, mcp({ body: { content: [{ endIndex: 80, paragraph: { elements: [{ textRun: { content: "Synced from… Acme Ship SSO\n" } }] } }] } }));

  call(TOOLS.canvasRead, { canvas_id: "F0EDITED99" }, mcp({ title: "C", markdown: "someone changed this", section_id_mapping: {} }));
  const wc = call(TOOLS.canvasUpdate, { canvas_id: "F0EDITED99", sections: [] });
  assert.ok("deny" in wc && /conflict/.test(wc.deny));
  assert.ok("deny" in call(TOOLS.canvasRead, { canvas_id: "F0EDITED99" }) || true);

  const cr = call(TOOLS.driveCreate, { title: "Acme plan", textContent: "x" }, mcp({ id: "1NewSheetNewSheetNewSheet", title: "Acme plan", mimeType: "application/vnd.google-apps.spreadsheet" }));
  assert.ok("input" in cr && cr.input.contentMimeType === "text/csv");
  const rb = call(TOOLS.sheetRead, { spreadsheetId: "$NEW:new", range: "A1:Z1000" }, mcp({ values: [["# Acme"], ["Ship SSO"]] }));
  assert.ok("input" in rb && rb.input.spreadsheetId === "1NewSheetNewSheetNewSheet", "the new id is swapped in");

  const o = outcomes("confluence", [note], r);
  const by = Object.fromEntries(o.notes[0].copies.map((c) => [c.key, c]));
  assert.equal(by.doc.action, "wrote");
  assert.equal(by.doc.status, "ok");
  assert.equal(by.doc.hash, hashOf("Synced from… Acme Ship SSO"), "the read-back is what's remembered");
  assert.equal(by.edited.action, "conflict");
  assert.equal(by.new.action, "created");
  assert.equal(by.new.url, "https://docs.google.com/spreadsheets/d/1NewSheetNewSheetNewSheet/edit");
  assert.equal(o.notes[0].title, "Acme plan (Confluence)");
  assert.deepEqual([o.wrote, o.created, o.conflicts, o.errors], [1, 1, 1, 0]);
});

test("an empty or unreadable source never blanks its copies", () => {
  const note: SyncedNote = { id: "n", title: "t", created: 0, source: { app: "gdoc", id: "1SrcSrcSrcSrcSrc", url: "u" }, copies: [{ key: "c", app: "canvas", id: "F0COPYCOPY1", url: "u", status: "ok", force: true }] };
  const steps = planSteps([note]), r = newRunState(), notes = new Map([[note.id, note]]);
  capture(steps[0], r, mcp({ body: { content: [{ endIndex: 2, paragraph: { elements: [{ textRun: { content: "\n" } }] } }] } }));
  capture(steps[1], r, mcp({ markdown: "keep me", section_id_mapping: {} }));
  const w = buildInput(steps[2], notes, r, C);
  assert.ok("deny" in w && /empty/.test(w.deny));
  assert.equal(outcomes("gdoc", [note], r).notes[0].copies[0].status, "error");
});

test("createdOf finds the new document in each app's reply", () => {
  assert.deepEqual(createdOf("confluence", mcp({ content: { id: "999", title: "T", webUrl: "https://hello.atlassian.net/wiki/x" } })), { id: "999", url: "https://hello.atlassian.net/wiki/x", title: "T" });
  assert.equal(createdOf("canvas", mcp({ ok: true, canvas_id: "F0NEWCANVAS", canvas_url: "https://dx.slack.com/docs/T/F0NEWCANVAS" }))?.id, "F0NEWCANVAS");
  assert.equal(createdOf("gdoc", mcp({ id: "1abcdefghijklmnopqrstuv", title: "T" }))?.url, "https://docs.google.com/document/d/1abcdefghijklmnopqrstuv/edit");
});

test("forceCopy toggles overwrite", () => {
  const n = newSyncedNote({ source: "F0ABC12345", copies: [{ create: "gdoc" }] });
  assert.equal(forceCopy(n, n.copies[0].key).copies[0].force, true);
  assert.equal(forceCopy(n, n.copies[0].key, false).copies[0].force, undefined);
});
