// Task search ranking (shared): used by the task picker (components/TaskPicker.tsx); pure, so server code can use it too.
import type { State, Task } from "./model";

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
const REF = /^\s*(?:t-?|#)?(\d+)\s*$/i;

/** Score `t` for query words (all must match somewhere); -1 = no match. Ref matches win, then title, then project/account/parent. */
function score(S: State, t: Task, q: string, words: string[]): number {
  const m = REF.exec(q);
  if (m && t.num === +m[1]) return 1000;
  const title = norm(t.title);
  const proj = S.projects.find((p) => p.id === t.projId);
  const init = proj?.initiatives.find((i) => i.id === t.initId);
  const parent = t.parentId ? S.tasks.find((x) => x.id === t.parentId) : undefined;
  const rest = norm([proj?.name, init?.name, S.accounts.find((a) => a.id === t.accountId)?.name, parent?.title, ...(t.tags ?? [])].filter(Boolean).join(" "));
  let n = title.startsWith(norm(q)) ? 5 : 0;
  for (const w of words) {
    if (new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(title)) n += 3;
    else if (title.includes(w)) n += 2;
    else if (rest.includes(w)) n += 1;
    else return -1;
  }
  return n + (t.done ? -2 : 0);
}

/** `tasks` filtered and ranked for query `q` (in their given order when `q` is blank). */
export function searchTasks(S: State, tasks: Task[], q: string, limit = 50): Task[] {
  const words = norm(q).split(/\s+/).filter(Boolean);
  if (!words.length) return tasks.slice(0, limit);
  return tasks.map((t) => ({ t, n: score(S, t, q.trim(), words) })).filter((x) => x.n >= 0)
    .sort((a, b) => b.n - a.n || b.t.created - a.t.created).slice(0, limit).map((x) => x.t);
}
