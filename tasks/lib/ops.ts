// Pure state transitions shared by the UI and the MCP server, so both behave identically.
import { addDays, anchorRecur, descendants, nextDue, uid, type State, type Suggestion, type Task } from "./model";
import { createsLoop } from "./org";

/** Patch a task. Completing cascades to subtasks (or advances a recurring task); moving cascades project/initiative. */
export function patchTask(s: State, id: string, p: Partial<Task>): State {
  const t = s.tasks.find((x) => x.id === id);
  if (!t) return s;
  const sub = new Set(descendants(s.tasks, id));

  if (p.done === true && !t.done && (p.recur ?? t.recur)) {
    const r = anchorRecur((p.recur ?? t.recur)!, t.due);
    return {
      ...s, tasks: s.tasks.map((x) => x.id === id
        ? { ...x, ...p, recur: r, done: false, due: nextDue(r, t.due), lastDoneAt: Date.now(), completions: (x.completions ?? 0) + 1, doneLog: [...(x.doneLog ?? []), addDays(0)].slice(-400) }
        : sub.has(x.id) ? { ...x, done: false } : x), // recurring: reset subtasks for the next round
    };
  }

  const moved = "projId" in p || "initId" in p || "accountId" in p;
  const done = p.done === true;
  const now = Date.now(), today = addDays(0);
  return {
    ...s, tasks: s.tasks.map((x) => x.id === id
      ? { ...x, ...p, ...(done && { doneAt: p.doneAt ?? now, doneOn: p.doneOn ?? today }) }
      : !sub.has(x.id) || !(done || moved) ? x : {
        ...x,
        ...(done && !x.done && { done: true, doneAt: now, doneOn: today }),
        ...(moved && {
          projId: p.projId !== undefined ? p.projId : x.projId, initId: p.initId !== undefined ? p.initId : x.initId,
          accountId: p.accountId !== undefined ? p.accountId : x.accountId,
        }),
      }),
  };
}

/**
 * Make task `id` a subtask of `parentId` (or top-level with null). It and its subtasks take the new parent's project, initiative and
 * account (the account only if the parent has one). Refuses moves that would loop: onto itself or one of its own subtasks.
 */
export function reparentTask(s: State, id: string, parentId: string | null): State {
  const t = s.tasks.find((x) => x.id === id);
  if (!t || (t.parentId ?? null) === parentId) return s;
  if (!parentId) return patchTask(s, id, { parentId: null, due: t.due ?? addDays(0) }); // top-level tasks always have a due date
  const p = s.tasks.find((x) => x.id === parentId);
  if (!p || parentId === id || descendants(s.tasks, id).includes(parentId)) return s;
  return patchTask(s, id, { parentId, projId: p.projId ?? null, initId: p.initId ?? null, ...(p.accountId && { accountId: p.accountId }) });
}

export function removeTask(s: State, id: string): State {
  const gone = new Set([id, ...descendants(s.tasks, id)]);
  return { ...s, tasks: s.tasks.filter((t) => !gone.has(t.id)) };
}

/** "Cancelled": delete a meeting's task and remember its calendar event, so the next sync doesn't bring it back. */
export function cancelMeeting(s: State, id: string): State {
  const ev = s.tasks.find((t) => t.id === id)?.meeting?.id;
  const out = removeTask(s, id);
  return ev && !s.cancelledMeetings?.includes(ev) ? { ...out, cancelledMeetings: [...(s.cancelledMeetings ?? []), ev] } : out;
}

export function deleteProject(s: State, id: string): State {
  return {
    ...s, projects: s.projects.filter((p) => p.id !== id),
    tasks: s.tasks.map((t) => (t.projId === id ? { ...t, projId: null, initId: null } : t)),
    people: s.people.map((p) => (p.projects?.includes(id) ? { ...p, projects: p.projects.filter((x) => x !== id).length ? p.projects.filter((x) => x !== id) : undefined } : p)),
  };
}

export function deleteInitiative(s: State, projId: string, id: string): State {
  return {
    ...s,
    projects: s.projects.map((p) => (p.id === projId ? { ...p, initiatives: p.initiatives.filter((i) => i.id !== id) } : p)),
    tasks: s.tasks.map((t) => (t.initId === id ? { ...t, initId: null } : t)),
  };
}

export function deleteAccount(s: State, id: string): State {
  return {
    ...s, accounts: s.accounts.filter((a) => a.id !== id), tasks: s.tasks.map((t) => (t.accountId === id ? { ...t, accountId: null } : t)),
    projects: s.projects.map((p) => (p.accountId === id ? { ...p, accountId: null } : p)),
  };
}

/** Delete a person. They leave their tasks, and anyone who reported to them moves up to their manager. */
export function deletePerson(s: State, id: string): State {
  const up = s.people.find((x) => x.id === id)?.managerId;
  return {
    ...s, people: s.people.filter((x) => x.id !== id).map((x) => (x.managerId === id ? { ...x, managerId: up } : x)),
    tasks: s.tasks.map((t) => (t.people?.includes(id) ? { ...t, people: t.people.filter((x) => x !== id) } : t)),
  };
}

/** Set who a person reports to (null: no one). A manager that doesn't exist or would create a loop leaves the state unchanged. */
export function setManager(s: State, id: string, managerId: string | null): State {
  if (managerId && (!s.people.some((p) => p.id === managerId) || createsLoop(s.people, id, managerId))) return s;
  return { ...s, people: s.people.map((p) => (p.id === id ? { ...p, managerId: managerId ?? undefined } : p)) };
}

export function deleteTicket(s: State, id: string): State {
  return {
    ...s, tickets: s.tickets.filter((x) => x.id !== id),
    tasks: s.tasks.map((t) => (t.tickets?.includes(id) ? { ...t, tickets: t.tickets.filter((x) => x !== id).length ? t.tickets.filter((x) => x !== id) : undefined } : t)),
  };
}

/** Link (or unlink) a ticket on a task. */
export function linkTicket(s: State, taskId: string, ticketId: string, on = true): State {
  return {
    ...s, tasks: s.tasks.map((t) => {
      if (t.id !== taskId) return t;
      const next = on ? [...new Set([...(t.tickets ?? []), ticketId])] : (t.tickets ?? []).filter((x) => x !== ticketId);
      return { ...t, tickets: next.length ? next : undefined };
    }),
  };
}

/** Rename a tag everywhere it's used: tasks, people and project defaults. Renaming onto an existing tag merges them. */
export function renameTag(s: State, from: string, to: string): State {
  const swap = (tags?: string[]) => (tags?.includes(from) ? [...new Set(tags.map((g) => (g === from ? to : g)))] : tags);
  return {
    ...s,
    tasks: s.tasks.map((t) => (t.tags?.includes(from) ? { ...t, tags: swap(t.tags) } : t)),
    people: s.people.map((p) => (p.tags?.includes(from) ? { ...p, tags: swap(p.tags) } : p)),
    projects: s.projects.map((p) => (p.tags?.includes(from) ? { ...p, tags: swap(p.tags) } : p)),
  };
}

/** Remove a tag from every task, person and project default. */
export function deleteTag(s: State, tag: string): State {
  const drop = (tags?: string[]) => { const n = tags?.filter((g) => g !== tag); return n?.length ? n : undefined; };
  return {
    ...s,
    tasks: s.tasks.map((t) => (t.tags?.includes(tag) ? { ...t, tags: drop(t.tags) } : t)),
    people: s.people.map((p) => (p.tags?.includes(tag) ? { ...p, tags: drop(p.tags) } : p)),
    projects: s.projects.map((p) => (p.tags?.includes(tag) ? { ...p, tags: drop(p.tags) } : p)),
  };
}

// ---- ghost tasks (suggestions) ----
/**
 * Accept a pending suggestion: it becomes a real task (with `edits` applied). Returns the new task's id via `out`.
 * `moves` reschedules other tasks in the same step, to make room on its day (the ghost task's "make room" plan, lib/capacity.ts).
 */
export function acceptSuggestion(s: State, id: string, edits: Partial<Pick<Task, "title" | "due" | "pri" | "projId" | "loe">> = {}, out?: { taskId?: string }, moves: { id: string; due: string }[] = []): State {
  const g = s.suggestions?.find((x) => x.id === id);
  if (!g || g.status !== "pending") return s;
  const link = g.url ? `<p><a href="${g.url.replace(/"/g, "%22")}">${g.source === "notes" ? "Open the note in Confluence" : g.source === "dx" ? "Open in Staff Tools" : "Open the email in Gmail"}</a></p>` : "";
  const task: Task = {
    id: uid(), title: edits.title?.trim() || g.title, desc: g.desc + link, done: false, due: edits.due !== undefined ? edits.due : g.due,
    pri: edits.pri ?? g.pri, projId: edits.projId ?? null, initId: null, created: Date.now(), accountId: g.accountId ?? null,
    origin: g.source === "notes" ? "ghost-notes" : g.source === "dx" ? "ghost-dx" : "ghost-gmail",
    ...(g.people?.length && { people: g.people }), ...(g.tags?.length && { tags: g.tags }),
    ...((edits.loe ?? g.loe) && { loe: edits.loe ?? g.loe }),
  };
  if (out) out.taskId = task.id;
  const to = new Map(moves.map((m) => [m.id, m.due]));
  return {
    ...s, tasks: [...s.tasks.map((t) => (to.has(t.id) && !t.done ? { ...t, due: to.get(t.id)! } : t)), task],
    suggestions: s.suggestions!.map((x) => (x.id === id ? { ...x, status: "accepted", decidedAt: Date.now(), taskId: task.id } as Suggestion : x)),
  };
}

/** Decline a pending suggestion. It's kept (as declined) so the same email isn't suggested again. */
export function declineSuggestion(s: State, id: string): State {
  if (!s.suggestions?.some((x) => x.id === id && x.status === "pending")) return s;
  return { ...s, suggestions: s.suggestions.map((x) => (x.id === id ? { ...x, status: "declined", decidedAt: Date.now() } as Suggestion : x)) };
}
