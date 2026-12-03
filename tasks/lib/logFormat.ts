// Turns console.* arguments into one message string (+ the first Error's stack), the same way on client and server.
// No Node or DOM imports: used by instrumentation-client.ts and lib/serverLog.ts.

const errInfo = (e: unknown): { msg: string; stack?: string } | null => {
  if (e instanceof Error) {
    const cause = e.cause instanceof Error ? `\nCaused by: ${e.cause.stack || e.cause.message}` : "";
    return { msg: `${e.name}: ${e.message}`, stack: (e.stack || "") + cause || undefined };
  }
  if (e && typeof e === "object" && "message" in e && "stack" in e) return { msg: String((e as Error).message), stack: String((e as Error).stack) };
  return null;
};

function show(v: unknown, depth = 0, seen = new WeakSet<object>()): string {
  if (typeof v === "string") return v;
  if (v === undefined) return "undefined";
  if (typeof v === "function") return `[fn ${v.name || "anonymous"}]`;
  if (typeof v === "bigint") return `${v}n`;
  if (typeof v === "symbol") return v.toString();
  if (v === null || typeof v !== "object") return String(v);
  const err = errInfo(v);
  if (err) return err.msg;
  if (typeof Element !== "undefined" && v instanceof Element) return `<${v.tagName.toLowerCase()}${v.id ? `#${v.id}` : ""}${v.className && typeof v.className === "string" ? `.${v.className.trim().split(/\s+/).join(".")}` : ""}>`;
  if (seen.has(v)) return "[circular]";
  seen.add(v);
  try {
    if (depth >= 3) return Array.isArray(v) ? `[Array(${v.length})]` : "[Object]";
    if (v instanceof Map) return `Map(${v.size}) {${[...v].slice(0, 20).map(([k, x]) => `${show(k, depth + 1, seen)} => ${show(x, depth + 1, seen)}`).join(", ")}}`;
    if (v instanceof Set) return `Set(${v.size}) {${[...v].slice(0, 20).map((x) => show(x, depth + 1, seen)).join(", ")}}`;
    if (Array.isArray(v)) return `[${v.slice(0, 50).map((x) => (typeof x === "string" ? JSON.stringify(x) : show(x, depth + 1, seen))).join(", ")}${v.length > 50 ? `, …${v.length - 50} more` : ""}]`;
    const keys = Object.keys(v).slice(0, 40);
    const body = keys.map((k) => { const x = (v as Record<string, unknown>)[k]; return `${k}: ${typeof x === "string" ? JSON.stringify(x.length > 300 ? x.slice(0, 300) + "…" : x) : show(x, depth + 1, seen)}`; });
    const name = v.constructor && v.constructor !== Object ? `${v.constructor.name} ` : "";
    return `${name}{${body.join(", ")}${Object.keys(v).length > 40 ? ", …" : ""}}`;
  } catch { return "[unprintable]"; }
}

/** console-style formatting: %s/%d/%i/%f/%o/%O/%j substitution in a leading string, %c styles dropped, the rest space-joined. */
export function formatArgs(args: unknown[]): { msg: string; stack?: string } {
  const a = [...args];
  let head = "";
  if (typeof a[0] === "string" && /%[sdifoOjc%]/.test(a[0])) {
    head = (a.shift() as string).replace(/%([sdifoOjc%])/g, (m, k) => {
      if (k === "%") return "%";
      if (!a.length) return m;
      const x = a.shift();
      if (k === "c") return "";
      if (k === "d" || k === "i") return String(parseInt(String(x), 10));
      if (k === "f") return String(parseFloat(String(x)));
      return show(x);
    });
  }
  const parts = (head ? [head] : []).concat(a.map((x) => show(x)));
  const stack = args.map(errInfo).find((x) => x?.stack)?.stack;
  return { msg: parts.join(" ").trim(), stack };
}

export { errInfo };
