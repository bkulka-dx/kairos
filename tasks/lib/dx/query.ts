// Data Studio query guard — pure, no Node imports (tested in tests/dxQuery.test.ts).
//
// Data Studio is read-only on DX's side, but we still only send one SELECT/WITH statement, with a LIMIT, so a model
// can't run anything else or pull an unbounded result set. Comments and string literals are blanked before keyword
// checks so `-- DROP` or `'delete'` can't hide or fake a statement.
export class QueryError extends Error {}

export const DEFAULT_ROWS = 500;
const WRITE = /\b(insert|update|delete|merge|drop|create|alter|truncate|grant|revoke|copy|call|execute|vacuum|refresh|lock|into|prepare|listen|notify|attach|pragma)\b/i;

/** Replace comment bodies and quoted literals with spaces (same length), keeping the statement's shape. */
export function blank(sql: string): string {
  let out = "", i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i], d = sql[i + 1];
    if (c === "-" && d === "-") { const j = sql.indexOf("\n", i); const e = j < 0 ? n : j; out += " ".repeat(e - i); i = e; continue; }
    if (c === "/" && d === "*") { const j = sql.indexOf("*/", i + 2); if (j < 0) throw new QueryError("Unterminated /* comment."); out += " ".repeat(j + 2 - i); i = j + 2; continue; }
    if (c === "'" || c === '"' || c === "`") {
      let j = i + 1;
      for (; j < n; j++) { if (sql[j] === c) { if (sql[j + 1] === c) { j++; continue; } break; } }
      if (j >= n) throw new QueryError("Unterminated quoted string.");
      // keep identifiers' quotes so `"table"` still reads as a token; blank the content
      out += c + " ".repeat(j - i - 1) + c; i = j + 1; continue;
    }
    if (c === "$") { // postgres dollar quoting: $$...$$ or $tag$...$tag$
      const m = sql.slice(i).match(/^\$([A-Za-z_]\w*)?\$/);
      if (m) { const tag = m[0]; const j = sql.indexOf(tag, i + tag.length); if (j < 0) throw new QueryError("Unterminated $-quoted string."); out += " ".repeat(j + tag.length - i); i = j + tag.length; continue; }
    }
    out += c; i++;
  }
  return out;
}

export type Guarded = { sql: string; limit: number; addedLimit: boolean };

/** Validate a read-only query and make sure it has a LIMIT ≤ max. Returns the SQL to send. */
export function guardQuery(input: string, o: { max?: number; limit?: number } = {}): Guarded {
  const max = Math.max(1, o.max ?? DEFAULT_ROWS);
  const want = Math.min(max, Math.max(1, Math.floor(o.limit ?? max)));
  let sql = String(input ?? "").trim();
  if (!sql) throw new QueryError("Empty query.");
  if (sql.length > 20_000) throw new QueryError("Query too long (20,000 characters max).");
  let shape = blank(sql);
  // a single trailing semicolon is fine; anything else is a second statement
  const trail = shape.match(/;\s*$/);
  if (trail) { sql = sql.slice(0, trail.index).trimEnd(); shape = shape.slice(0, trail.index).trimEnd(); }
  if (shape.includes(";")) throw new QueryError("Only one statement is allowed.");
  if (!/^\s*\(?\s*(select|with)\b/i.test(shape)) throw new QueryError("Only SELECT (or WITH … SELECT) queries are allowed.");
  const w = shape.match(WRITE);
  if (w) throw new QueryError(`"${w[1].toUpperCase()}" isn't allowed in a read-only query.`);
  if (/\{\{|\}\}/.test(shape) && !/\{\{\s*[\w.]+\s*\}\}/.test(shape)) throw new QueryError("Malformed {{variable}}.");

  // outermost LIMIT: last LIMIT at paren depth 0
  let depth = 0, at = -1;
  const re = /[()]|\blimit\b/gi;
  for (let m; (m = re.exec(shape)); ) {
    if (m[0] === "(") depth++; else if (m[0] === ")") depth--; else if (depth === 0) at = m.index;
  }
  if (at >= 0) {
    const tail = shape.slice(at).match(/^limit\s+(\d+|all)\b/i);
    if (!tail) throw new QueryError("LIMIT must be a number.");
    const n = /all/i.test(tail[1]) ? Infinity : Number(tail[1]);
    if (n <= want) return { sql, limit: n, addedLimit: false };
    return { sql: sql.slice(0, at) + `LIMIT ${want}` + sql.slice(at + tail[0].length), limit: want, addedLimit: true };
  }
  return { sql: `${sql}\nLIMIT ${want}`, limit: want, addedLimit: true };
}

/** `--variable` values: key=value, key an identifier; value no control characters. */
export function guardVariables(v: Record<string, string | number | string[]> | undefined): string[] {
  if (!v) return [];
  return Object.entries(v).map(([k, val]) => {
    if (!/^[A-Za-z_][\w.]{0,63}$/.test(k)) throw new QueryError(`Bad variable name: ${k}`);
    const s = Array.isArray(val) ? val.map(String).join(",") : String(val);
    if (s.length > 2000 || /[\u0000-\u001f\u007f]/.test(s)) throw new QueryError(`Bad value for variable ${k}.`);
    return `${k}=${s}`;
  });
}

/** Normalize `dx studio query --json` output to { columns, rows } and cap it for the model. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function shapeRows(j: any, cap = DEFAULT_ROWS, maxBytes = 200_000) {
  const d = j?.data ?? j?.result ?? j?.results ?? j;
  let columns: string[] = Array.isArray(d?.columns) ? d.columns.map((c: unknown) => (typeof c === "string" ? c : String((c as { name?: string })?.name ?? c))) : [];
  let rows: unknown[][] = [];
  const raw = Array.isArray(d?.rows) ? d.rows : Array.isArray(d) ? d : Array.isArray(d?.records) ? d.records : [];
  if (raw.length && !Array.isArray(raw[0]) && typeof raw[0] === "object") {
    if (!columns.length) columns = Object.keys(raw[0] as object);
    rows = raw.map((r: Record<string, unknown>) => columns.map((c) => r[c]));
  } else rows = raw;
  const total = rows.length;
  rows = rows.slice(0, cap);
  let truncated = total > rows.length;
  while (rows.length > 1 && JSON.stringify(rows).length > maxBytes) { rows = rows.slice(0, Math.floor(rows.length / 2)); truncated = true; }
  return { columns, rows, total, truncated };
}
