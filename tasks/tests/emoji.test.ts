// Slack-style emoji shortcodes (lib/emoji.ts): lookup, the ":query" being typed, closing ":" and search ranking.
import { test } from "node:test";
import assert from "node:assert/strict";
import { closedShortcode, emojiFor, searchEmoji, typedShortcode } from "../lib/emoji";

test("shortcodes and Slack's aliases resolve", () => {
  assert.equal(emojiFor("tada")?.char, "🎉");
  assert.equal(emojiFor("+1")?.char, "👍");
  assert.equal(emojiFor("thumbsup")?.char, "👍");
  assert.equal(emojiFor("white_check_mark")?.char, "✅");
  assert.equal(emojiFor("not_an_emoji"), undefined);
});

test("the picker opens after ':' and two characters, at a word start only", () => {
  assert.deepEqual(typedShortcode("nice :ta"), { query: "ta", at: 5 });
  assert.deepEqual(typedShortcode(":+1"), { query: "+1", at: 0 });
  assert.equal(typedShortcode("nice :t"), null);
  assert.equal(typedShortcode("at 10:30"), null);
  assert.equal(typedShortcode("see https://x"), null);
  assert.equal(typedShortcode("done :tada: "), null);
});

test("a closing ':' converts known shortcodes only", () => {
  assert.equal(closedShortcode("great :tada:")?.emoji.char, "🎉");
  assert.equal(closedShortcode("great :tada:")?.at, 6);
  assert.equal(closedShortcode("great :nope_nope:"), null);
  assert.equal(closedShortcode("a:tada:"), null);
});

test("search ranks exact, then prefix, then word, then substring; recents lead", () => {
  assert.equal(searchEmoji("tada")[0].emoji.char, "🎉");
  const smile = searchEmoji("smile", 20).map((r) => r.name);
  assert.equal(smile[0], "smile");
  assert.ok(smile.indexOf("smiley") < smile.indexOf("sweat_smile"));
  const order = (recent: string[]) => searchEmoji("check", 20, recent).map((r) => r.emoji.char);
  assert.ok(order([]).indexOf("✅") < order([]).indexOf("✔️"));
  assert.ok(order(["✔️"]).indexOf("✔️") < order(["✔️"]).indexOf("✅"));
  assert.equal(searchEmoji("zzzzqq").length, 0);
});
