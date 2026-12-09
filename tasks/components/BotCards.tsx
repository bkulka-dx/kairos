"use client";
// Tasks-specific benbot cards: live task cards (show_tasks) and the create-task form (ask_task_form).
import { createContext, useContext, useState, type CSSProperties } from "react";
import { CircleCheck, ListTodo, Plus, SearchX, Users } from "lucide-react";
import { PeopleGrid, PersonChip } from "./PersonChip";
import type { RendererProps, Renderers } from "benbot/react";
import TaskList from "./TaskList";
import { COLORS, LOE, LOE_SIZES, addDays, normTag, toLoe, uid, type Account, type Loe, type Project, type State, type Task } from "@/lib/model";
import { mdToHtml } from "@/lib/markdown";
import { DxProposalCard } from "./DxProposalCard";

export type BotActions = {
  S: State; today: string; selected: string | null;
  open: (id: string) => void;
  toggle: (t: Task) => void;
  upd: (fn: (s: State) => State, label?: string | false) => void;
};

const BotCtx = createContext<BotActions | null>(null);
export const BotActionsProvider = BotCtx.Provider;
function useBot(): BotActions {
  const a = useContext(BotCtx);
  if (!a) throw new Error("useBot: no BotActionsProvider");
  return a;
}

type TasksData = { title?: string; task_ids: string[] };
type PeopleData = { title?: string; person_ids: string[] };
type FormIn = { title: string; description?: string; due?: string; priority?: number; effort?: string; project?: string; initiative?: string; account?: string; tags?: string[] };
type FormOut = { created: true; task_id: string; title: string; due: string | null; priority: number; effort: string | null; project: string | null; initiative: string | null; account: string | null; tags: string[] } | { created: false };

const eq = (a?: string, b?: string) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

function TaskCards({ data, a }: RendererProps<TasksData> & { a: BotActions }) {
  const ids = [...new Set(data.task_ids ?? [])];
  const tasks = ids.map((id) => a.S.tasks.find((t) => t.id === id)).filter((t): t is Task => !!t);
  const gone = ids.length - tasks.length;
  return (
    <div className="bb-card bot-tasks">
      <div className="bb-card-title"><ListTodo size={14} /><span>{data.title ?? (tasks.length === 1 ? "Task" : "Tasks")}</span>
        <span className="bb-card-extra">{tasks.filter((t) => t.done).length ? `${tasks.filter((t) => t.done).length}/${tasks.length} done` : `${tasks.length}`}</span>
      </div>
      {tasks.length > 0 && <TaskList groups={[{ key: "bot", label: "", tasks }]} S={a.S} today={a.today} selected={a.selected}
        onOpen={a.open} onToggle={a.toggle} hideProject={false} hideInit={false} />}
      {gone > 0 && <div className="bot-gone"><SearchX size={13} />{gone === ids.length ? "These tasks were deleted." : `${gone} task${gone > 1 ? "s" : ""} no longer exist${gone > 1 ? "" : "s"}.`}</div>}
    </div>
  );
}

function PeopleCards({ data, a }: RendererProps<PeopleData> & { a: BotActions }) {
  const ids = [...new Set(data.person_ids ?? [])];
  const people = ids.map((id) => a.S.people.find((p) => p.id === id)).filter((p): p is NonNullable<typeof p> => !!p);
  const gone = ids.length - people.length;
  return (
    <div className="bb-card bot-people">
      <div className="bb-card-title"><Users size={14} /><span>{data.title ?? (people.length === 1 ? "Person" : "People")}</span>
        <span className="bb-card-extra">{people.length}</span>
      </div>
      {people.length > 0 && <PeopleGrid>{people.map((p) => <PersonChip key={p.id} p={p} S={a.S} variant="card" />)}</PeopleGrid>}
      {gone > 0 && <div className="bot-gone"><SearchX size={13} />{gone === ids.length ? "These people were deleted." : `${gone} ${gone > 1 ? "people were" : "person was"} deleted.`}</div>}
    </div>
  );
}

function TaskForm({ data, response, respond, a }: RendererProps<FormIn, FormOut> & { a: BotActions }) {
  const { S } = a;
  const proj0 = S.projects.find((p) => eq(p.name, data.project));
  const [title, setTitle] = useState(data.title ?? "");
  const [desc, setDesc] = useState(data.description ?? "");
  const [due, setDue] = useState(/^\d{4}-\d{2}-\d{2}$/.test(data.due ?? "") ? data.due! : "");
  const [pri, setPri] = useState(Math.min(4, Math.max(1, data.priority ?? 4)));
  const [loe, setLoe] = useState<Loe | "">(toLoe(data.effort) ?? "");
  const [projId, setProjId] = useState(proj0?.id ?? (data.project ? "new" : ""));
  const [initId, setInitId] = useState(proj0?.initiatives.find((i) => eq(i.name, data.initiative))?.id ?? (data.initiative && proj0 ? "new" : ""));
  const [acctId, setAcctId] = useState(S.accounts.find((x) => eq(x.name, data.account))?.id ?? (data.account ? "new" : ""));
  const [tags, setTags] = useState((data.tags ?? []).map(normTag).filter(Boolean).join(", "));
  const proj = S.projects.find((p) => p.id === projId);
  const locked = !!response || !respond;

  if (response?.created) {
    const t = S.tasks.find((x) => x.id === response.task_id);
    return (
      <div className="bb-card bot-tasks">
        <div className="bb-card-title"><CircleCheck size={14} style={{ color: "var(--ok)" }} /><span>Created</span></div>
        {t ? <TaskList groups={[{ key: "bot", label: "", tasks: [t] }]} S={S} today={a.today} selected={a.selected} onOpen={a.open} onToggle={a.toggle} hideProject={false} hideInit={false} />
          : <div className="bot-gone"><SearchX size={13} />“{response.title}” was deleted.</div>}
      </div>
    );
  }

  const create = () => {
    if (!title.trim() || locked) return;
    let projects = S.projects, accounts = S.accounts;
    let p: Project | undefined = proj;
    if (projId === "new" && data.project) { p = { id: uid(), name: data.project.trim(), color: COLORS[projects.length % COLORS.length], initiatives: [] }; projects = [...projects, p]; }
    let iId: string | null = p?.initiatives.some((i) => i.id === initId) ? initId : null;
    if (p && initId === "new" && data.initiative) {
      iId = uid();
      const np = { ...p, initiatives: [...p.initiatives, { id: iId, name: data.initiative.trim() }] };
      projects = projects.some((x) => x.id === np.id) ? projects.map((x) => (x.id === np.id ? np : x)) : [...projects, np];
      p = np;
    }
    let acct: Account | undefined = accounts.find((x) => x.id === acctId);
    if (acctId === "new" && data.account) {
      acct = { id: uid(), name: data.account.trim(), color: COLORS[accounts.length % COLORS.length], health: "healthy", notes: "", contacts: [], created: Date.now() };
      accounts = [...accounts, acct];
    }
    const tg = [...new Set(tags.split(/[,\s]+/).map(normTag).filter(Boolean))];
    const task: Task = {
      id: uid(), title: title.trim(), desc: desc.trim() ? mdToHtml(desc.trim()) : "", done: false, due: due || null, pri, ...(loe && { loe }),
      projId: p?.id ?? null, initId: iId, accountId: acct?.id ?? null, tags: tg.length ? tg : undefined, created: Date.now(), origin: "benbot",
    };
    a.upd((s) => ({ ...s, projects, accounts, tasks: [...s.tasks, task] }), "Add task");
    respond!({
      created: true, task_id: task.id, title: task.title, due: task.due, priority: pri, effort: loe ? LOE[loe].label : null, project: p?.name ?? null,
      initiative: p?.initiatives.find((i) => i.id === iId)?.name ?? null, account: acct?.name ?? null, tags: tg,
    }, `Created “${task.title}”`);
  };

  return (
    <form className={`bb-card bb-form bot-form ${locked ? "is-locked" : ""}`} onSubmit={(e) => { e.preventDefault(); create(); }}>
      <div className="bb-form-head"><div className="bb-q">New task</div></div>
      <fieldset disabled={locked}>
        <div className="bb-field"><input className="bot-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Task title" aria-label="Title" required /></div>
        <div className="bb-field"><textarea rows={2} value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="Notes (optional)" aria-label="Notes" /></div>
        <div className="bot-grid">
          <label className="bb-field"><span className="bb-label">Due</span>
            <span className="bot-due"><input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
              {!due && <button type="button" className="bb-chip" onClick={() => setDue(addDays(0))}>Today</button>}</span></label>
          <label className="bb-field"><span className="bb-label">Priority</span>
            <select value={pri} onChange={(e) => setPri(+e.target.value)} className={`pri-${pri} bot-pri`} style={{ "--pc": `var(--p${pri})` } as CSSProperties}>
              {[1, 2, 3, 4].map((n) => <option key={n} value={n}>P{n}{n === 1 ? " · urgent" : n === 4 ? " · none" : ""}</option>)}
            </select></label>
          <label className="bb-field"><span className="bb-label">Effort</span>
            <select value={loe} onChange={(e) => setLoe(e.target.value as Loe | "")}>
              <option value="">Not sized</option>
              {LOE_SIZES.map((l) => <option key={l} value={l}>{LOE[l].label} · {LOE[l].range.replace(/;.*/, "")}</option>)}
            </select></label>
          <label className="bb-field"><span className="bb-label">Project</span>
            <select value={projId} onChange={(e) => { setProjId(e.target.value); setInitId(""); }}>
              <option value="">No project</option>
              {S.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              {data.project && !proj0 && <option value="new">+ New: {data.project}</option>}
            </select></label>
          <label className="bb-field"><span className="bb-label">Initiative</span>
            <select value={initId} onChange={(e) => setInitId(e.target.value)} disabled={!proj && projId !== "new"}>
              <option value="">None</option>
              {proj?.initiatives.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
              {data.initiative && (projId === "new" || (proj && !proj.initiatives.some((i) => eq(i.name, data.initiative)))) && <option value="new">+ New: {data.initiative}</option>}
            </select></label>
          <label className="bb-field"><span className="bb-label">Account</span>
            <select value={acctId} onChange={(e) => setAcctId(e.target.value)}>
              <option value="">None</option>
              {S.accounts.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              {data.account && !S.accounts.some((x) => eq(x.name, data.account)) && <option value="new">+ New: {data.account}</option>}
            </select></label>
          <label className="bb-field"><span className="bb-label">Tags</span>
            <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="e.g. follow-up, qbr" /></label>
        </div>
      </fieldset>
      {response && !response.created && <div className="bb-meta">Dismissed</div>}
      {!locked && (
        <div className="bb-actions">
          <button type="button" className="bb-btn" onClick={() => respond!({ created: false }, "Never mind, don't create it.")}>Dismiss</button>
          <button className="bb-btn primary" disabled={!title.trim()}><Plus size={14} />Create task</button>
        </div>
      )}
    </form>
  );
}

// Module-level components (not a factory) so React sees the same component identity across
// renders — otherwise every card in the chat would unmount and remount whenever app state changes.
function TasksR(p: RendererProps<TasksData>) {
  return <TaskCards {...p} a={useBot()} />;
}
function PeopleR(p: RendererProps<PeopleData>) {
  return <PeopleCards {...p} a={useBot()} />;
}
function TaskFormR(p: RendererProps<FormIn, FormOut>) {
  return <TaskForm {...p} a={useBot()} />;
}
function DxR(p: RendererProps<{ proposal_id: string }, { status: "pending" | "applied" | "rejected" | "failed" | "stale"; error?: string }>) {
  return <DxProposalCard {...p} />;
}

export const taskRenderers: Renderers = {
  tasks: TasksR as Renderers[string],
  people: PeopleR as Renderers[string],
  task_form: TaskFormR as Renderers[string],
  dx_proposal: DxR as Renderers[string],
};
