// Data Studio query guard (lib/dx/query.ts): one read-only statement, LIMIT enforced, comment/literal tricks blocked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { blank, guardQuery, guardVariables, QueryError, shapeRows } from "../lib/dx/query";

test("plain SELECT gets a LIMIT", () => {
  const g = guardQuery("SELECT id FROM github_pulls", { max: 100 });
  assert.equal(g.sql, "SELECT id FROM github_pulls\nLIMIT 100");
  assert.equal(g.addedLimit, true);
});

test("an existing smaller LIMIT is kept; a larger one is lowered", () => {
  assert.equal(guardQuery("select * from t limit 10", { max: 100 }).sql, "select * from t limit 10");
  assert.equal(guardQuery("select * from t LIMIT 5000", { max: 100 }).sql, "select * from t LIMIT 100");
  assert.equal(guardQuery("select * from t limit all", { max: 100 }).sql, "select * from t LIMIT 100");
});

test("a LIMIT inside a subquery doesn't count", () => {
  const g = guardQuery("select * from (select * from t limit 5) x", { max: 50 });
  assert.match(g.sql, /\nLIMIT 50$/);
});

test("WITH … SELECT is allowed; one trailing semicolon is fine", () => {
  assert.ok(guardQuery("with a as (select 1) select * from a;").sql.endsWith("LIMIT 500"));
});

test("non-SELECT and multi-statement queries are refused", () => {
  for (const q of ["delete from t", "update t set a=1", "select 1; drop table t", "drop table t", "insert into t values (1)",
    "with x as (delete from t returning *) select * from x", "select * into t2 from t", "  ", "vacuum"])
    assert.throws(() => guardQuery(q), QueryError, q);
});

test("keywords hidden in comments or literals don't matter; real ones can't hide behind them", () => {
  assert.doesNotThrow(() => guardQuery("select 'drop table t; delete' as s -- update everything\nfrom t"));
  assert.doesNotThrow(() => guardQuery('select "update" from t /* insert */'));
  assert.throws(() => guardQuery("select 1 /* ok */; delete from t"), QueryError);
  assert.throws(() => guardQuery("select 1 -- x\n; drop table t"), QueryError);
  assert.throws(() => guardQuery("select 'unterminated"), /Unterminated/);
  assert.throws(() => guardQuery("select 1 /* unterminated"), /Unterminated/);
  assert.doesNotThrow(() => guardQuery("select $$ drop $$ as s"));
});

test("columns that merely contain keywords are fine", () => {
  assert.doesNotThrow(() => guardQuery("select updated_at, deleted_at, created_by from github_pulls"));
});

test("blank keeps length", () => {
  const s = "select 'a;b' -- c\nfrom t";
  assert.equal(blank(s).length, s.length);
});

test("variables", () => {
  assert.deepEqual(guardVariables({ team: ["a", "b"], days: 90 }), ["team=a,b", "days=90"]);
  assert.throws(() => guardVariables({ "bad name": "x" }), QueryError);
  assert.throws(() => guardVariables({ a: "x\ny" }), QueryError);
});

test("shapeRows handles object rows and column arrays, and caps", () => {
  assert.deepEqual(shapeRows({ data: [{ a: 1, b: 2 }, { a: 3, b: 4 }] }), { columns: ["a", "b"], rows: [[1, 2], [3, 4]], total: 2, truncated: false });
  const big = { columns: ["x"], rows: Array.from({ length: 10 }, (_, i) => [i]) };
  assert.deepEqual(shapeRows(big, 3), { columns: ["x"], rows: [[0], [1], [2]], total: 10, truncated: true });
});
