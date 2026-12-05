// Claude's context sidecars (server only): one file per task, ticket, person, account, project, initiative or doc, holding what Claude
// has learned about it (notes, saved with the `remember` tool) and what it has done to it (ops, logged automatically when an MCP
// write tool changes it, with the `why` the tool was given). Read back into chat whenever the item is (lib/benbotContext.ts, get_*
// tools); hidden in the UI behind a collapsed "What Claude knows" row (components/ClaudeContext.tsx).
// Files: data/context/<type>/<id>.jsonl, one entry per line. No imports from lib/mcp.ts: lib/serverStore.ts uses this.
import { promises as fs } from "fs";
import path from "path";
import type { State } from "./model";
import { taskRef, ymd } from "./model";

export const CTX_TYPES = ["task", "ticket", "person", "account", "project", "initiative", "doc"] as const;
export type CtxType = (typeof CTX_TYPES)[number];
export type CtxEntry = {
  id: string; at: string; kind: "note" | "op";
  by: string; // who wrote it: benbot, mcp (Claude Code), …
  text: string; // a note's fact, or an op's change summary
  why?: string; tool?: string;
};

const DIR = process.env.CONTEXT_DIR || path.join(path.dirname(process.env.TASKS_FILE || path.join(process.cwd(), "data", "tasks.json")), "context");
const safeId = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 120);
const fileOf = (type: CtxType, id: string) => path.join(DIR, type, safeId(id) + ".jsonl");
const newId = () => Math.random().toString(36).slice(2, 8);
// One write queue per process, on globalThis for the same reason as lib/serverStore.ts.
const G = globalThis as unknown as { __ctxChain?: Promise<unknown>; __ctxChanged?: (type: CtxType, id: string) => void };
G.__ctxChain ??= Promise.resolve();
const queued = <T,>(fn: () => Promise<T>): Promise<T> => { const r = G.__ctxChain!.then(fn); G.__ctxChain = r.catch(() => {}); return r; };

export async function readContext(type: CtxType, id: string): Promise<CtxEntry[]> {
  await G.__ctxChain;
  const raw = await fs.readFile(/*turbopackIgnore: true*/ fileOf(type, id), "utf8").catch(() => "");
  return raw.split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as CtxEntry]; } catch { return []; } });
}

export function appendContext(type: CtxType, id: string, entries: Omit<CtxEntry, "id" | "at">[]): Promise<CtxEntry[]> {
  const at = new Date().toISOString();
  const full = entries.map((e) => ({ id: newId(), at, ...e }));
  if (!full.length) return Promise.resolve([]);
  return queued(async () => {
    const f = fileOf(type, id);
    await fs.mkdir(path.dirname(f), { recursive: true });
    await fs.appendFile(/*turbopackIgnore: true*/ f, full.map((e) => JSON.stringify(e)).join("\n") + "\n");
    G.__ctxChanged?.(type, id); // account overviews refresh when an account's context changes (lib/accountOverview.ts)
    return full;
  });
}

/** Drop entries by id (a wrong or outdated note). Returns how many were removed. */
export function removeContext(type: CtxType, id: string, entryIds: string[]): Promise<number> {
  return queued(async () => {
    const f = fileOf(type, id);
    const raw = await fs.readFile(/*turbopackIgnore: true*/ f, "utf8").catch(() => "");
    const lines = raw.split("\n").filter(Boolean);
    const keep = lines.filter((l) => { try { return !entryIds.includes((JSON.parse(l) as CtxEntry).id); } catch { return true; } });
    if (keep.length === lines.length) return 0;
    const tmp = `${f}.${process.pid}.tmp`;
    await fs.writeFile(/*turbopackIgnore: true*/ tmp, keep.length ? keep.join("\n") + "\n" : "");
    await fs.rename(tmp, f);
    return lines.length - keep.length;
  });
}

const day = (iso: string) => { const d = new Date(iso); return `${ymd(d)} ${d.toTimeString().slice(0, 5)}`; }; // local time, like the rest of the app
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + "…" : s);

/**
 * The context as text for the model, or "" when there's none. Notes come first (all of them, newest last, up to `noteChars`),
 * then the latest `ops` changes. Written by Claude in earlier chats, so it may be out of date.
 */
export function renderContext(label: string, entries: CtxEntry[], { ops = 15, noteChars = 4000 } = {}): string {
  if (!entries.length) return "";
  const notes = entries.filter((e) => e.kind === "note"), hist = entries.filter((e) => e.kind === "op");
  const out: string[] = [];
  if (notes.length) {
    const lines = notes.map((e) => `- [${e.id}] ${day(e.at)} (${e.by}): ${e.text}${e.why ? ` — source: ${e.why}` : ""}`);
    let n = 0, i = lines.length;
    while (i > 0 && n + lines[i - 1].length < noteChars) n += lines[--i].length;
    out.push(`Notes${i ? ` (latest ${lines.length - i} of ${lines.length})` : ""}:`, ...lines.slice(i));
  }
  if (hist.length && ops) {
    const shown = hist.slice(-ops);
    out.push(`History (what Claude changed and why, oldest first${shown.length < hist.length ? `; latest ${shown.length} of ${hist.length}` : ""}):`,
      ...shown.map((e) => `- ${day(e.at)} ${e.by}${e.tool ? ` · ${e.tool}` : ""}: ${e.text}${e.why ? ` — why: ${e.why}` : ""}`));
  }
  return `<claude_context about="${label}" note="What Claude learned about and did to this in earlier chats; the user doesn't see it by default. It may be out of date: check before relying on it. Save new facts with remember; drop wrong ones with forget.">\n${out.join("\n")}\n</claude_context>`;
}

// ---------- what an op changed ----------

type Change = { type: CtxType; id: string; text: string };
// Bookkeeping the store fills in itself, or noise: never worth a history line.
const SKIP = new Set(["num", "created", "updated", "rev", "origin", "rules", "doneAt", "doneOn", "lastDoneAt", "completions", "lastSeen", "fetchedAt", "syncedAt"]);
const LABEL: Record<string, string> = { desc: "description", pri: "priority", projId: "project", initId: "initiative", parentId: "parent", accountId: "account", loe: "effort", recur: "repeat", managerId: "manager" };

function valueOf(s: State, key: string, v: unknown): string {
  if (v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length)) return "none";
  const name = (id: unknown) => {
    const x = String(id);
    if (key === "projId") return s.projects.find((p) => p.id === x)?.name ?? x;
    if (key === "initId") return s.projects.flatMap((p) => p.initiatives).find((i) => i.id === x)?.name ?? x;
    if (key === "accountId") return s.accounts.find((a) => a.id === x)?.name ?? x;
    if (key === "people" || key === "managerId") return s.people.find((p) => p.id === x)?.name ?? x;
    if (key === "parentId") { const t = s.tasks.find((t) => t.id === x); return t ? `${taskRef(t)} ${t.title}` : x; }
    if (key === "tickets") return s.tickets.find((t) => t.id === x)?.key ?? x;
    return x;
  };
  if (["projId", "initId", "accountId", "parentId", "managerId"].includes(key)) return name(v);
  if (["people", "tickets", "tags"].includes(key) && Array.isArray(v)) return v.map(name).join(", ");
  if (key === "pri") return `P${v}`;
  if (key === "initiatives" && Array.isArray(v)) return v.map((i: { name: string }) => i.name).join(", ");
  if (typeof v === "string") return clip(v, 80);
  return clip(JSON.stringify(v), 80);
}

function describe(s: State, prev: Record<string, unknown>, next: Record<string, unknown>): string {
  const parts: string[] = [];
  const pd = prev.doneLog as unknown[] | undefined, nd = next.doneLog as unknown[] | undefined;
  if ((nd?.length ?? 0) > (pd?.length ?? 0)) parts.push(`completed this occurrence (recurring; next due ${next.due ?? "none"})`);
  for (const k of new Set([...Object.keys(prev), ...Object.keys(next)])) {
    if (SKIP.has(k) || k === "doneLog" || JSON.stringify(prev[k]) === JSON.stringify(next[k])) continue;
    if (k === "done") { if (!nd || (nd.length === (pd?.length ?? 0))) parts.push(next.done ? "completed" : "reopened"); continue; }
    if (k === "due" && parts.some((p) => p.startsWith("completed this occurrence"))) continue;
    const label = LABEL[k] ?? k;
    if (k === "comments" || k === "contacts" || k === "links") {
      const a = (prev[k] as unknown[] | undefined)?.length ?? 0, b = (next[k] as unknown[] | undefined)?.length ?? 0;
      parts.push(b > a ? `${label}: ${b - a} added` : b < a ? `${label}: ${a - b} removed` : `${label} edited`);
      continue;
    }
    const pv = prev[k], nv = next[k];
    const long = (v: unknown) => typeof v === "string" && (v.length > 80 || /<[a-z]/i.test(v));
    if (long(pv) || long(nv) || k === "desc" || k === "notes" || k === "summary" || k === "context") { parts.push(`${label} edited`); continue; }
    parts.push(`${label}: ${valueOf(s, k, pv)} → ${valueOf(s, k, nv)}`);
  }
  return parts.join("; ");
}

/** Per item, what one write changed between two states. Projects and their initiatives are both covered. */
export function diffItems(prev: State, next: State): Change[] {
  const out: Change[] = [];
  const lists: [CtxType, (s: State) => { id: string }[]][] = [
    ["task", (s) => s.tasks], ["ticket", (s) => s.tickets ?? []], ["person", (s) => s.people], ["account", (s) => s.accounts],
    ["project", (s) => s.projects], ["initiative", (s) => s.projects.flatMap((p) => p.initiatives)], ["doc", (s) => s.docs ?? []],
  ];
  for (const [type, get] of lists) {
    const before = new Map(get(prev).map((x) => [x.id, x]));
    for (const x of get(next)) {
      const p = before.get(x.id);
      before.delete(x.id);
      if (p === x) continue;
      if (!p) { out.push({ type, id: x.id, text: "created" }); continue; }
      const text = describe(next, p as Record<string, unknown>, x as Record<string, unknown>);
      if (text) out.push({ type, id: x.id, text });
    }
    for (const id of before.keys()) out.push({ type, id, text: "deleted" });
  }
  return out;
}

/** Log one tool call's changes on each item it touched. A call that touches very many items (a bulk sync) isn't logged per item. */
export async function logOp(prev: State, next: State, op: { tool: string; why?: string }, by: string) {
  const changes = diffItems(prev, next);
  if (!changes.length || changes.length > 40) return;
  await Promise.all(changes.map((c) => appendContext(c.type, c.id, [{ kind: "op", by, tool: op.tool, text: c.text, ...(op.why && { why: op.why }) }])));
}
