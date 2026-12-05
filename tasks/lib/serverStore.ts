// Server-side persistence: a JSON file, serialized writes, and a revision counter for conflict detection.
import { promises as fs } from "fs";
import path from "path";
import { migrate, withDue, withNums, type State, type Task } from "./model";
import { applyRules, numberRules } from "./rules";
import { withRollup } from "./capacity";
import { currentAi, noteTouches } from "./aiContext";
import { diffTasks } from "./aiUsage";
import { logOp } from "./entityContext";

const FILE = process.env.TASKS_FILE || path.join(process.cwd(), "data", "tasks.json");
// One write queue per process. Next bundles this module separately per route (and re-evaluates it on hot reload), so a
// module-level queue would let /api/state, /api/mcp and the syncs interleave reads and writes; keep it on globalThis.
const G = globalThis as unknown as { __storeChain?: Promise<unknown>; __afterMutate?: (prev: State, next: State) => void };
G.__storeChain ??= Promise.resolve();

async function readRaw(): Promise<{ state: State; fresh: boolean }> {
  try {
    const raw = JSON.parse(await fs.readFile(/*turbopackIgnore: true*/ FILE, "utf8"));
    return { state: migrate(raw), fresh: raw.version !== 2 };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    return { state: migrate({ tasks: [], projects: ["Personal", "Work"] }), fresh: true };
  }
}

async function write(s: State) {
  await fs.mkdir(path.dirname(FILE), { recursive: true });
  const tmp = `${FILE}.${process.pid}.${Date.now()}.tmp`; // write-then-rename: never a half-written file
  await fs.writeFile(/*turbopackIgnore: true*/ tmp, JSON.stringify(s, null, 2));
  await fs.rename(tmp, FILE);
}

/**
 * Write guard: a write that drops many items at once is logged (with who/where it came from) to data/write-guard.log,
 * so a stale snapshot overwriting newer data can be traced. It doesn't block the write.
 */
async function guard(prev: State, next: State, who = "") {
  const lost = (k: "tasks" | "tickets" | "people") => {
    const ids = new Set((next[k] ?? []).map((x) => x.id));
    return (prev[k] ?? []).filter((x) => !ids.has(x.id)).length;
  };
  const l = { tasks: lost("tasks"), tickets: lost("tickets"), people: lost("people") };
  if (l.tasks < 5 && l.tickets < 5 && l.people < 3) return;
  const line = JSON.stringify({
    at: new Date().toISOString(), pid: process.pid, who, rev: [prev.rev, next.rev], lost: l,
    counts: { tasks: [prev.tasks.length, next.tasks.length], tickets: [prev.tickets?.length ?? 0, next.tickets?.length ?? 0] },
    stack: new Error().stack?.split("\n").slice(2, 9).map((x) => x.trim()),
  });
  console.warn("[store] large deletion:", line);
  await fs.appendFile(/*turbopackIgnore: true*/ path.join(path.dirname(FILE), "write-guard.log"), line + "\n").catch(() => {});
}

export class Conflict extends Error { current: State; constructor(current: State) { super("conflict"); this.current = current; } }

/**
 * Run `fn` against the latest state under a lock; persist whatever it returns with rev + 1.
 * Fills in on the way: undated top-level tasks get today (withDue), active rules apply to tasks they newly match
 * (applyRules, lib/rules.ts), tasks with sized subtasks take their rolled-up size (withRollup, lib/capacity.ts), and
 * unnumbered tasks and rules get a T- / R-number (withNums, numberRules).
 */
export function mutate(fn: (s: State) => State | Promise<State>, who?: string): Promise<State> {
  const ai = currentAi(); // the AI run this write is for, if any (lib/aiContext.ts)
  const run = G.__storeChain!.then(async () => {
    const { state } = await readRaw();
    const next = { ...withNums(numberRules(withRollup(applyRules(withDue(stampOrigins(keepDocs(await fn(state), state), state, ai?.origin)), state))), state), version: 2 as const, rev: (state.rev ?? 0) + 1 };
    await guard(state, next, who);
    await write(next);
    if (ai?.run) noteTouches(ai.run, diffTasks(state.tasks, next.tasks));
    if (ai?.op) await logOp(state, next, ai.op, ai.origin ?? "claude").catch((e) => console.error("[context] log", e));
    G.__afterMutate?.(state, next); // account overviews queue a refresh for the accounts this touched (lib/accountOverview.ts)
    return next;
  });
  G.__storeChain = run.catch(() => {});
  return run;
}

/**
 * A state from before Docs (a browser tab opened before the update) has `notes` and no `docs`: keep the stored docs, so links added
 * by hand aren't lost, and drop the old field.
 */
function keepDocs(next: State, prev: State): State {
  if (next.docs && !next.notes) return next;
  const { notes: _, ...rest } = next;
  return { ...rest, docs: next.docs ?? prev.docs ?? [] };
}

/** New tasks and tickets without an origin get the current AI run's (benbot, a sync); the UI sets its own. */
function stampOrigins(next: State, prev: State, origin: Task["origin"]): State {
  if (!origin) return next;
  const had = new Set(prev.tasks.map((t) => t.id)), hadT = new Set((prev.tickets ?? []).map((t) => t.id));
  return {
    ...next,
    tasks: next.tasks.map((t) => (had.has(t.id) || t.origin ? t : { ...t, origin })),
    tickets: (next.tickets ?? []).map((t) => (hadT.has(t.id) || t.origin ? t : { ...t, origin })),
  };
}

/** Read state, persisting it first if it was migrated or freshly created (so ids stay stable). */
export async function load(): Promise<State> {
  await G.__storeChain;
  const { state, fresh } = await readRaw();
  return fresh ? mutate((s) => s) : state;
}
