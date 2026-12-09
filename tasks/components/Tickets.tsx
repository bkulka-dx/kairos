"use client";
// Tickets: the section on a task, the editable ticket body, and the ticket pane (right side) used by the Tickets page.
import { useState } from "react";
import { ChevronDown, ChevronRight, ExternalLink, Link2, ListPlus, Plus, Ticket as TicketIcon, Trash2, Unlink, X } from "lucide-react";
import { Checkbox, IconButton } from "./ui";
import { dialog } from "./Feedback";
import { InspectNav, useInspect } from "./inspect";
import LinkedDocs from "./LinkedDocs";
import ClaudeContext from "./ClaudeContext";
import Analyses from "./Analyses";
import { Avatar } from "./People";
import { personFor } from "./PersonDetail";
import { TICKET_PHASES, TICKET_SOURCES, addDays, ticketPhase, uid, type State, type Task, type Ticket } from "@/lib/model";
import { deleteTicket, linkTicket } from "@/lib/ops";
import { age, posted, who } from "@/lib/ticketView";
import { mdToHtml } from "@/lib/markdown";

type Upd = (fn: (s: State) => State, label?: string | false) => void;

/** Same key rule as the server (lib/tickets.ts ticketKey), so a pasted Slack link matches an imported ticket. */
const keyOf = (url: string) => {
  const m = url.match(/\/archives\/([A-Z0-9]+)\/p(\d{10})(\d{6})/);
  return m ? `slack:${m[1]}/${m[2]}.${m[3]}` : url.trim().replace(/[?#].*$/, "").replace(/\/$/, "");
};

export function PhasePill({ t }: { t: Ticket }) {
  const ph = TICKET_PHASES[ticketPhase(t)];
  return <span className="ticket-status" style={{ color: ph.color, background: `color-mix(in srgb, ${ph.color} 16%, transparent)` }}>{ph.label}</span>;
}

/** Make a task from a ticket (linked to it), and open it. */
export function makeTask(upd: Upd, t: Ticket, open?: (id: string) => void) {
  const id = uid();
  const desc = [t.summary, [t.requester && `**Requested by** ${t.requester}`, t.owner && `**AE/CSM** ${t.owner}`].filter(Boolean).join(" · "),
    t.url && `[Open the request](${t.url})`].filter(Boolean).join("\n\n");
  const task: Task = { id, title: `CE: ${t.title}`, desc: mdToHtml(desc), done: false, due: addDays(0), pri: 2, projId: null, initId: null,
    accountId: t.accountId ?? null, tags: t.source === "ce-request" ? ["ce-request"] : undefined, tickets: [t.id], created: Date.now(), origin: "manual" };
  upd((s) => ({ ...s, tasks: [...s.tasks, task] }), "Task from ticket");
  open?.(id);
}

// ---------- on a task ----------
export default function Tickets({ t, S, upd }: { t: Task; S: State; upd: Upd }) {
  const linked = (t.tickets ?? []).map((id) => S.tickets.find((x) => x.id === id)).filter((x): x is Ticket => !!x);
  const others = S.tickets.filter((x) => !t.tickets?.includes(x.id)).sort((a, b) => +(a.status === "closed") - +(b.status === "closed") || +!!b.mine - +!!a.mine || b.updated - a.updated).slice(0, 200);

  const attach = (id: string) => upd((s) => linkTicket(s, t.id, id), "Attach ticket");
  const create = async () => {
    const ref = await dialog.prompt("New ticket", { placeholder: "Link (Slack, Jira…) or title", okLabel: "Add" });
    if (!ref?.trim()) return;
    const isUrl = /^https?:\/\//.test(ref.trim());
    const key = isUrl ? keyOf(ref) : uid();
    const existing = S.tickets.find((x) => x.key === key);
    if (existing) return attach(existing.id);
    const jira = ref.match(/\/browse\/([A-Z][A-Z0-9]+-\d+)/)?.[1];
    const now = Date.now(), id = uid();
    const ticket: Ticket = {
      id, key: jira ?? key, source: jira ? "jira" : /slack\.com\/archives/.test(ref) ? "ce-request" : "other",
      title: isUrl ? jira ?? "New ticket" : ref.trim(), ...(isUrl && { url: ref.trim() }), status: "open", mine: true,
      accountId: t.accountId ?? null, created: now, updated: now,
    };
    upd((s) => linkTicket({ ...s, tickets: [...s.tickets, ticket] }, t.id, id), "Add ticket");
  };

  return (
    <section className="section">
      <h3><TicketIcon size={15} />Tickets{linked.length > 0 && <span className="count">{linked.length}</span>}</h3>
      {linked.map((x) => <TicketCard key={x.id} x={x} S={S} upd={upd} taskId={t.id} />)}
      <div className="ticket-add">
        {others.length > 0 && (
          <select value="" aria-label="Attach a ticket" onChange={(e) => e.target.value && attach(e.target.value)}>
            <option value="">Attach a ticket…</option>
            {others.map((x) => <option key={x.id} value={x.id}>{x.status === "closed" ? "✓ " : x.mine ? "★ " : ""}{x.title}</option>)}
          </select>
        )}
        <button type="button" className="tbtn" onClick={create}><Plus size={14} />New ticket</button>
      </div>
    </section>
  );
}

function TicketCard({ x, S, upd, taskId }: { x: Ticket; S: State; upd: Upd; taskId: string }) {
  const [open, setOpen] = useState(false);
  const inspect = useInspect();
  const acct = x.accountId ? S.accounts.find((a) => a.id === x.accountId) : undefined;
  const others = S.tasks.filter((y) => y.id !== taskId && y.tickets?.includes(x.id));
  return (
    <div className={`ticket ${x.status === "closed" ? "is-closed" : ""}`}>
      <div className="ticket-head">
        <button type="button" className="ticket-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <strong>{x.title}</strong>
        </button>
        <PhasePill t={x} />
        <span className="ticket-tools">
          <IconButton label="Open ticket in the side pane" onClick={() => inspect.ticket(x.id)}><TicketIcon size={14} /></IconButton>
          {x.url && <a className="icon-btn" href={x.url} target="_blank" rel="noreferrer" aria-label="Open in Slack" data-tip="Open in Slack"><ExternalLink size={14} /></a>}
          <IconButton label="Detach from this task" onClick={() => upd((s) => linkTicket(s, taskId, x.id, false), "Detach ticket")}><Unlink size={14} /></IconButton>
        </span>
      </div>
      <div className="ticket-sub">
        {TICKET_SOURCES[x.source]}{(acct?.name || x.accountName) && <> · {acct?.name ?? x.accountName}</>}
        {x.assignees?.length ? <> · {x.assignees.map(who).join(", ")}</> : null}
        {others.length > 0 && <> · <Link2 size={11} /> also on {others.length} other task{others.length > 1 ? "s" : ""}</>}
      </div>
      {!open && x.summary && <p className="ticket-preview">{x.summary}</p>}
      {open && <TicketBody x={x} S={S} upd={upd} />}
    </div>
  );
}

// ---------- editable body ----------
export function TicketBody({ x, S, upd }: { x: Ticket; S: State; upd: Upd }) {
  const inspect = useInspect();
  const set = (p: Partial<Ticket>, label = "Edit ticket") => upd((s) => ({ ...s, tickets: s.tickets.map((y) => (y.id === x.id ? { ...y, ...p, updated: Date.now() } : y)) }), label);
  const person = (name?: string, slack?: Ticket["requesterSlack"]) => {
    if (!name) return null;
    const p = personFor(S, name, slack);
    return p ? <button type="button" className="tk-person" onClick={() => inspect.person(p.id)} data-tip="Inspect"><Avatar p={p} size={18} />{p.name}</button> : name;
  };
  const facts = ([
    x.requester && ["Requested by", person(x.requester, x.requesterSlack)], x.owner && ["AE/CSM", person(x.owner, x.ownerSlack)],
    x.assignees?.length && ["Claimed by", x.assignees.map(who).join(", ")], x.requestType && ["Type", [x.segment, x.requestType].filter(Boolean).join(" · ")],
    x.products?.length && ["Products", x.products.join(", ")], x.tier && ["Tier", x.tier],
    (x.postedAt || x.openedOn) && ["Opened", x.postedAt ? `${new Date(x.postedAt).toLocaleDateString(undefined, { dateStyle: "medium" })} · ${age(x.postedAt)} ago` : x.openedOn],
    x.replies != null && x.replies > 0 && ["Thread", `${x.replies} repl${x.replies === 1 ? "y" : "ies"}${x.lastReplyAt ? ` · last ${age(x.lastReplyAt)} ago` : ""}`],
    x.stage && ["Recap", x.stage], x.lastSeen && ["Last synced", x.lastSeen],
  ].filter(Boolean) as [string, React.ReactNode][]);
  return (
    <div className="ticket-body">
      <label>Title<input defaultValue={x.title} key={x.title} onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== x.title && set({ title: e.target.value.trim() })} /></label>
      <div className="ticket-row">
        <label>Status
          <select value={x.status} onChange={(e) => set({ status: e.target.value as Ticket["status"], phase: e.target.value === "closed" ? "done" : undefined, closedAt: e.target.value === "closed" ? Date.now() : undefined })}>
            <option value="open">Open</option><option value="closed">Closed</option>
          </select>
        </label>
        <label>Account
          <select value={x.accountId ?? ""} onChange={(e) => set({ accountId: e.target.value || null })}>
            <option value="">{x.accountName ? `${x.accountName} (not linked)` : "None"}</option>
            {S.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </label>
      </div>
      <label className="tk-check"><input type="checkbox" checked={!!x.mine} onChange={(e) => set({ mine: e.target.checked })} />In My Tickets</label>
      {facts.length > 0 && <dl className="ticket-facts">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}
      <Field label="Request" value={x.summary} onSave={(v) => set({ summary: v })} />
      <Field label="Context & updates" value={x.context} onSave={(v) => set({ context: v })} />
      <Field label="My notes" value={x.notes} onSave={(v) => set({ notes: v })} placeholder="Findings, links, what you told the customer…" />
      <label>Link<input defaultValue={x.url ?? ""} key={x.url} placeholder="https://…" onBlur={(e) => e.target.value.trim() !== (x.url ?? "") && set({ url: e.target.value.trim() || undefined })} /></label>
    </div>
  );
}

function Field({ label, value, onSave, placeholder }: { label: string; value?: string; onSave: (v: string | undefined) => void; placeholder?: string }) {
  return (
    <label>{label}
      <textarea defaultValue={value ?? ""} key={value} rows={Math.min(12, Math.max(2, Math.ceil((value ?? "").length / 60) + (value ?? "").split("\n").length))} placeholder={placeholder}
        onBlur={(e) => { const v = e.target.value.trim(); if (v !== (value ?? "")) onSave(v || undefined); }} />
    </label>
  );
}

// ---------- the right pane ----------
export function TicketDetail({ x, S, upd, patch, autoGloss = false }: { x: Ticket; S: State; upd: Upd; patch: (id: string, p: Partial<Task>) => void; autoGloss?: boolean }) {
  const inspect = useInspect();
  const tasks = S.tasks.filter((t) => t.tickets?.includes(x.id));
  return (
    <aside className="detail ticket-detail" aria-label="Ticket details">
      <header className="detail-head">
        <InspectNav />
        <div className="crumb"><TicketIcon size={14} /><span>{TICKET_SOURCES[x.source]}</span></div>
        <div className="detail-actions">
          {x.url && <a className="icon-btn" href={x.url} target="_blank" rel="noreferrer" aria-label="Open in Slack" data-tip="Open in Slack"><ExternalLink size={16} /></a>}
          <IconButton label="Delete ticket" className="danger" onClick={async () => {
            if (await dialog.confirm(`Delete ticket “${x.title}”?`, { body: "Its stored details are removed and it's unlinked from every task. Tasks stay. A synced ticket comes back on the next sync while it's open.", okLabel: "Delete", danger: true })) {
              upd((s) => deleteTicket(s, x.id), "Delete ticket"); inspect.close();
            }
          }}><Trash2 size={16} /></IconButton>
          <IconButton label="Close (Esc)" onClick={inspect.close}><X size={18} /></IconButton>
        </div>
      </header>
      <div className="detail-body">
        <div className="tk-head">
          <h2>{x.title}</h2>
          <div className="tk-head-meta"><PhasePill t={x} />{x.mine && <span className="tk-mine">Mine</span>}<span className="muted">{age(posted(x))} old</span></div>
          {x.summary && <p className="tk-summary">{x.summary}</p>}
        </div>
        <section className="section">
          <h3><ListPlus size={15} />Tasks<span className="count">{tasks.length || ""}</span></h3>
          {tasks.length > 0 && (
            <div className="subs">
              {tasks.map((t) => (
                <div key={t.id} className={`sub ${t.done ? "is-done" : ""}`}>
                  <Checkbox done={t.done} pri={t.pri} size={16} onToggle={() => patch(t.id, { done: !t.done })} />
                  <button type="button" className="pd-link" onClick={() => inspect.task(t.id)}>{t.title}</button>
                </div>
              ))}
            </div>
          )}
          <button type="button" className="tbtn" onClick={() => makeTask(upd, x, inspect.task)}><Plus size={14} />{tasks.length ? "Another task" : "Make a task"}</button>
        </section>
        <LinkedDocs S={S} upd={upd} type="ticket" id={x.id} />
        <Analyses S={S} upd={upd} ticket={x} autoGloss={autoGloss} />
        <section className="section"><TicketBody x={x} S={S} upd={upd} /></section>
        <ClaudeContext type="ticket" id={x.id} S={S} autoGloss={autoGloss} />
      </div>
    </aside>
  );
}
