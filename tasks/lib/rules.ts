// Standing rules: "whenever a task matches X, do Y, until it's retired", e.g. "on every call with a CSM/AE, add a
// subtask to invite my onboarding buddy and link them". Pure state transitions shared by the server store, the MCP
// server and the UI.
//
// How a rule gets applied: the server store runs applyRules on every save (serverStore.mutate), so a rule reaches
// meetings created by the calendar sync, tasks made in the app and tasks Claude makes over MCP, all the same way.
// It only touches open, top-level tasks due today or later (never the past), and each rule applies to a task once
// (`task.rules` records it), so removing what a rule added sticks.
import { addDays, uid, ymd, type Person, type Rule, type State, type Task } from "./model";
import { removeTask } from "./ops";

export const ruleRef = (r: Pick<Rule, "num">) => (r.num ? `R-${r.num}` : "");

/** Roles that count as "CSM / AE" when a rule asks for them. Matching is case-insensitive; short ones must be whole words. */
export const CSM_AE_ROLES = ["CSM", "Customer Success", "AE", "Account Executive", "Account Manager"];

const roleHit = (role: string | undefined, wanted: string[]) => {
  const r = (role ?? "").toLowerCase();
  return !!r && wanted.some((w) => {
    const k = w.trim().toLowerCase();
    return k.length <= 3 ? new RegExp(`(^|[^a-z])${k.replace(/[^a-z0-9]/g, "")}([^a-z]|$)`).test(r) : r.includes(k);
  });
};

/** People on a task: the ones linked to it, plus (for meetings) People whose email is on the invite. */
export function attendees(s: State, t: Task): Person[] {
  const guests = new Set(t.meeting?.guests ?? []);
  return s.people.filter((p) => t.people?.includes(p.id) || (!!p.email && guests.has(p.email.toLowerCase())));
}
const onCall = (s: State, t: Task, personId: string) => attendees(s, t).some((p) => p.id === personId);

export function isActive(r: Rule, today = addDays(0)) {
  return r.status === "active" && (!r.until?.date || today <= r.until.date) && (!r.until?.count || (r.hits ?? 0) < r.until.count);
}

/** Does `t` meet the rule's conditions (ignoring whether it already applied)? A rule with no conditions matches nothing. */
export function matches(s: State, r: Rule, t: Task, today = addDays(0)): boolean {
  if (t.done || t.parentId || !t.due || t.due < today) return false;
  const w = r.when;
  if (w.kind === "meeting" && !t.meeting) return false;
  if (w.kind === "todo" && t.meeting) return false;
  const conds = [w.roles?.length, w.people?.length, w.tags?.length, w.title?.trim(), w.accountId].filter(Boolean).length;
  if (!conds && w.kind === "any") return false;
  const ppl = w.roles?.length || w.people?.length ? attendees(s, t) : [];
  if (w.roles?.length && !ppl.some((p) => roleHit(p.role, w.roles!))) return false;
  if (w.people?.length && !ppl.some((p) => w.people!.includes(p.id))) return false;
  if (w.tags?.length && !w.tags.some((g) => t.tags?.includes(g))) return false;
  if (w.title?.trim() && !t.title.toLowerCase().includes(w.title.trim().toLowerCase())) return false;
  if (w.accountId && t.accountId !== w.accountId) return false;
  return true;
}

/** Already applied: recorded on the task (now or in `prev`, in case a stale client copy dropped it), or it has the rule's subtask. */
const applied = (s: State, r: Rule, t: Task, prev?: Map<string, Task>) =>
  !!t.rules?.includes(r.id) || !!prev?.get(t.id)?.rules?.includes(r.id) || s.tasks.some((k) => k.parentId === t.id && k.fromRule === r.id);

/** Subtask titles a rule adds to `t`. */
export function subtasksFor(s: State, r: Rule, t: Task): string[] {
  const out: string[] = [];
  const who = r.then.invite ? s.people.find((p) => p.id === r.then.invite) : undefined;
  if (who && !onCall(s, t, who.id)) out.push(`Invite ${who.name} to this call`);
  for (const x of r.then.subtasks ?? []) if (x.trim()) out.push(x.trim());
  return out;
}

/** Apply every active rule to the tasks it newly matches. Returns `s` itself when nothing changes. */
export function applyRules(s: State, prev?: State, today = addDays(0)): State {
  const rules = (s.rules ?? []).filter((r) => isActive(r, today));
  if (!rules.length) return s;
  const before = prev ? new Map(prev.tasks.map((t) => [t.id, t])) : undefined;
  const patches = new Map<string, Partial<Task>>();
  const added: Task[] = [];
  const hits = new Map<string, number>();
  for (const t of s.tasks) {
    for (const r of rules) {
      if (r.until?.count && (r.hits ?? 0) + (hits.get(r.id) ?? 0) >= r.until.count) continue;
      if (!matches(s, r, t, today) || applied(s, r, t, before)) continue;
      const cur = { ...t, ...patches.get(t.id) };
      const people = [...new Set([...(cur.people ?? []), ...(r.then.people ?? []), ...(r.then.invite ? [r.then.invite] : [])])]
        .filter((id) => s.people.some((p) => p.id === id));
      const tags = [...new Set([...(cur.tags ?? []), ...(r.then.tags ?? [])])];
      patches.set(t.id, { rules: [...(cur.rules ?? []), r.id], ...(people.length && { people }), ...(tags.length && { tags }) });
      // Due the day before the meeting (so there's time to act), but never in the past.
      const dayBefore = (() => { const d = new Date(t.due + "T00:00"); d.setDate(d.getDate() - 1); return d; })();
      const due = t.meeting ? [addDays(0), ymd(dayBefore)].sort().at(-1)! : t.due;
      for (const title of subtasksFor(s, r, t)) {
        added.push({
          id: uid(), title, desc: "", done: false, due, pri: Math.min(t.pri, 2), projId: t.projId, initId: t.initId,
          accountId: t.accountId ?? null, parentId: t.id, created: Date.now(), fromRule: r.id,
          ...(/^Invite .+ to this call$/.test(title) && { loe: "xs" as const }), // a calendar invite: trivial
        });
      }
      hits.set(r.id, (hits.get(r.id) ?? 0) + 1);
    }
  }
  if (!patches.size) return s;
  const now = Date.now();
  return {
    ...s,
    tasks: [...s.tasks.map((t) => (patches.has(t.id) ? { ...t, ...patches.get(t.id) } : t)), ...added],
    rules: s.rules!.map((r) => (hits.has(r.id) ? { ...r, hits: (r.hits ?? 0) + hits.get(r.id)!, lastHit: now } : r)),
  };
}

/** Give unnumbered rules the next R-number. Returns `s` itself when nothing changes. */
export function numberRules(s: State): State {
  const rules = s.rules ?? [];
  if (rules.every((r) => r.num)) return s;
  let n = Math.max(0, ...rules.map((r) => r.num ?? 0));
  return { ...s, rules: rules.map((r) => (r.num ? r : { ...r, num: ++n })) };
}

/** Find a rule by id, R-ref ("R-1", "r1") or title. */
export function findRuleRef(s: State, ref: string): Rule | undefined {
  const rules = s.rules ?? [];
  const m = /^\s*r-?(\d+)\s*$/i.exec(ref);
  return rules.find((r) => r.id === ref) ?? (m ? rules.find((r) => r.num === +m[1]) : undefined)
    ?? rules.find((r) => r.title.toLowerCase() === ref.trim().toLowerCase());
}

/**
 * Add a rule. With `checkIn`, also a weekly to-do asking whether it's still needed (deleted when the rule is retired),
 * e.g. "Ask Taylor if I'm cleared to run calls solo".
 */
export function addRule(s: State, r: Omit<Rule, "id" | "created" | "status"> & Partial<Pick<Rule, "status">>, checkIn?: string, out?: { id?: string }): State {
  const id = uid();
  if (out) out.id = id;
  let next: State = { ...s, rules: [...(s.rules ?? []), { status: "active", ...r, id, created: Date.now() }] };
  if (checkIn?.trim()) {
    const tid = uid();
    const task: Task = {
      id: tid, title: checkIn.trim(), desc: "", done: false, due: addDays(7), pri: 3, projId: null, initId: null, created: Date.now(),
      recur: { every: 1, unit: "week" }, rules: [id], ...(r.then.invite && { people: [r.then.invite] }),
    };
    next = { ...next, tasks: [...next.tasks, task], rules: next.rules!.map((x) => (x.id === id ? { ...x, checkInId: tid } : x)) };
  }
  return numberRules(next);
}

export function patchRule(s: State, id: string, p: Partial<Rule>): State {
  return { ...s, rules: (s.rules ?? []).map((r) => (r.id === id ? { ...r, ...p } : r)) };
}

/** Mark a rule cleared: it stops applying (what it already added stays) and its check-in task is removed. */
export function retireRule(s: State, id: string): State {
  const r = s.rules?.find((x) => x.id === id);
  if (!r) return s;
  const next = patchRule(s, id, { status: "retired", retiredAt: Date.now() });
  return r.checkInId ? removeTask(next, r.checkInId) : next;
}

/** Delete a rule. Tasks keep what it added; only the record of it (task.rules / fromRule) and its check-in task go. */
export function deleteRule(s: State, id: string): State {
  const r = s.rules?.find((x) => x.id === id);
  if (!r) return s;
  const base = r.checkInId ? removeTask(s, r.checkInId) : s;
  return {
    ...base, rules: (base.rules ?? []).filter((x) => x.id !== id),
    tasks: base.tasks.map((t) => {
      if (!t.rules?.includes(id) && t.fromRule !== id) return t;
      const { fromRule, ...rest } = t;
      const rules = t.rules?.filter((x) => x !== id);
      return { ...rest, ...(fromRule !== id && fromRule && { fromRule }), rules: rules?.length ? rules : undefined };
    }),
  };
}

/** What a rule is doing right now, for the Today strip / Rules page. */
export function ruleStatus(s: State, r: Rule, today = addDays(0)) {
  const tasks = s.tasks.filter((t) => t.rules?.includes(r.id) && t.id !== r.checkInId);
  const subs = s.tasks.filter((t) => t.fromRule === r.id);
  const pending = subs.filter((t) => !t.done);
  const upcoming = tasks.filter((t) => !t.done && t.due && t.due >= today).sort((a, b) => (a.due! < b.due! ? -1 : 1));
  return { tasks, upcoming, pending, overdue: pending.filter((t) => t.due && t.due <= today) };
}

/** Plain-language summary of a rule's conditions and actions. */
export function describeRule(s: State, r: Rule) {
  const name = (id: string) => s.people.find((p) => p.id === id)?.name ?? "someone";
  const w = r.when, kind = w.kind === "meeting" ? "Meetings" : w.kind === "todo" ? "To-dos" : "Tasks";
  const conds = [
    w.roles?.length && `with a ${w.roles.join(" / ")}`,
    w.people?.length && `with ${w.people.map(name).join(" or ")}`,
    w.tags?.length && `tagged ${w.tags.map((g) => "#" + g).join(" or ")}`,
    w.title?.trim() && `titled “…${w.title.trim()}…”`,
    w.accountId && `for ${s.accounts.find((a) => a.id === w.accountId)?.name ?? "an account"}`,
  ].filter(Boolean);
  const acts = [
    r.then.invite && `add “Invite ${name(r.then.invite)}” (unless they're on it) and link them`,
    ...(r.then.subtasks ?? []).map((x) => `add “${x}”`),
    r.then.people?.length && `link ${r.then.people.map(name).join(", ")}`,
    r.then.tags?.length && `tag ${r.then.tags.map((g) => "#" + g).join(" ")}`,
  ].filter(Boolean);
  const until = [r.until?.date && `until ${r.until.date}`, r.until?.count && `for ${r.until.count} tasks`].filter(Boolean).join(" or ") || "until cleared";
  return { when: `${kind} ${conds.join(", ")}`.trim(), then: acts.join("; ") || "nothing yet", until };
}
