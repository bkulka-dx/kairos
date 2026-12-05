"use client";
// A person in the right pane: contact fields, tags/projects/account/notes, and the tasks and tickets they're on.
import { ArrowUpRight, Briefcase, Building, Calendar, Hash, ListTodo, Mail, Ticket as TicketIcon, Trash2, UserRound, X } from "lucide-react";
import { Checkbox, IconButton } from "./ui";
import { Avatar, PersonPanel } from "./People";
import { InspectNav, useInspect } from "./inspect";
import LinkedDocs from "./LinkedDocs";
import ClaudeContext from "./ClaudeContext";
import { dialog } from "./Feedback";
import { dateLabel, sortTasks, ticketPhase, TICKET_PHASES, type Person, type State, type Task, type Ticket } from "@/lib/model";

/** Tickets a person is on: as requester, AE/CSM (by Slack id, else exact name) or assignee. */
export function ticketsOf(S: State, p: Person): Ticket[] {
  const ids = new Set((p.slack ?? []).map((s) => `${s.workspace}/${s.id}`));
  const same = (n?: string) => !!n && n.trim().toLowerCase() === p.name.trim().toLowerCase();
  const sid = (r?: { workspace: string; id: string }) => !!r && ids.has(`${r.workspace}/${r.id}`);
  return S.tickets.filter((t) => sid(t.requesterSlack) || sid(t.ownerSlack) || (!t.requesterSlack && same(t.requester)) || (!t.ownerSlack && same(t.owner)));
}

/** The People record behind a name or Slack id on a ticket, if there is one. */
export function personFor(S: State, name?: string, slack?: { workspace: string; id: string }): Person | undefined {
  return (slack && S.people.find((p) => p.slack?.some((s) => s.workspace === slack.workspace && s.id === slack.id)))
    || (name ? S.people.find((p) => p.name.trim().toLowerCase() === name.trim().toLowerCase()) : undefined);
}

type Props = {
  p: Person; S: State; update: (x: Partial<Person>) => void; remove: () => void; openPage: () => void;
  patch: (id: string, x: Partial<Task>) => void;
  upd: (fn: (s: State) => State, label?: string | false) => void;
};

export default function PersonDetail({ p, S, update, remove, openPage, patch, upd }: Props) {
  const inspect = useInspect();
  const today = new Date().toISOString().slice(0, 10);
  const tasks = sortTasks(S.tasks.filter((t) => t.people?.includes(p.id)), "next", "asc");
  const open = tasks.filter((t) => !t.done), done = tasks.length - open.length;
  const tickets = ticketsOf(S, p).sort((a, b) => +(a.status === "closed") - +(b.status === "closed") || (b.postedAt ?? b.created) - (a.postedAt ?? a.created));
  const field = (k: "name" | "role" | "email" | "company", ph: string, Icon: typeof Mail) => (
    <label className="pd-field"><Icon size={14} />
      <input key={p[k] ?? ""} defaultValue={p[k] ?? ""} placeholder={ph} aria-label={ph} type={k === "email" ? "email" : "text"}
        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
        onBlur={(e) => { const v = e.target.value.trim(); if (v !== (p[k] ?? "")) update({ [k]: v || undefined }); }} />
    </label>
  );

  return (
    <aside className="detail person-detail" aria-label="Person details">
      <header className="detail-head">
        <InspectNav />
        <div className="crumb"><UserRound size={14} /><span>Person</span></div>
        <div className="detail-actions">
          <IconButton label="Open their page" onClick={openPage}><ArrowUpRight size={16} /></IconButton>
          <IconButton label="Delete person" className="danger" onClick={async () => {
            if (await dialog.confirm(`Delete ${p.name}?`, { body: tasks.length ? `They'll be removed from ${tasks.length} task${tasks.length > 1 ? "s" : ""}.` : undefined, okLabel: "Delete", danger: true })) remove();
          }}><Trash2 size={16} /></IconButton>
          <IconButton label="Close (Esc)" onClick={inspect.close}><X size={18} /></IconButton>
        </div>
      </header>

      <div className="detail-body">
        <div className="pd-head">
          <Avatar p={p} size={56} />
          <div className="pd-name">
            <input key={p.name} defaultValue={p.name} aria-label="Name" className="pd-title"
              onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
              onBlur={(e) => { const v = e.target.value.trim(); if (!v) e.target.value = p.name; else if (v !== p.name) update({ name: v }); }} />
            <span className="muted">{[p.role, p.company ?? S.accounts.find((a) => a.id === p.accountId)?.name].filter(Boolean).join(" · ") || "No role yet"}</span>
          </div>
        </div>

        <div className="pd-fields">
          {field("role", "Role", Briefcase)}
          {field("email", "Email", Mail)}
          {field("company", "Company", Building)}
          {p.email && <a className="tbtn pd-mail" href={`mailto:${p.email}`}><Mail size={13} />Email</a>}
          {(p.slack ?? []).map((s) => <span key={s.workspace + s.id} className="hint-chip pd-slack"><Hash size={12} />Slack {s.workspace}: {s.id}</span>)}
        </div>

        <PersonPanel p={p} S={S} update={update} compact />

        <section className="section">
          <h3><ListTodo size={15} />Tasks<span className="count">{open.length} open{done ? ` · ${done} done` : ""}</span></h3>
          {open.length ? (
            <div className="subs">
              {open.slice(0, 30).map((t) => (
                <div key={t.id} className="sub">
                  <Checkbox done={t.done} pri={t.pri} size={16} onToggle={() => patch(t.id, { done: !t.done })} />
                  <button type="button" className="pd-link" onClick={() => inspect.task(t.id)}>{t.title}</button>
                  {t.due && <span className={`meta ${t.due < today ? "danger" : ""}`}><Calendar size={12} />{dateLabel(t.due)}</span>}
                </div>
              ))}
            </div>
          ) : <p className="muted pd-empty">No open tasks with {p.name.split(" ")[0]}.</p>}
        </section>

        <LinkedDocs S={S} upd={upd} type="person" id={p.id} />
        <ClaudeContext key={p.id} type="person" id={p.id} />

        {tickets.length > 0 && (
          <section className="section">
            <h3><TicketIcon size={15} />Tickets<span className="count">{tickets.filter((t) => t.status === "open").length} open</span></h3>
            <div className="pd-tickets">
              {tickets.slice(0, 30).map((t) => {
                const ph = TICKET_PHASES[ticketPhase(t)];
                const role = [t.requesterSlack || t.requester ? (personFor(S, t.requester, t.requesterSlack)?.id === p.id ? "requested" : "") : "",
                  personFor(S, t.owner, t.ownerSlack)?.id === p.id ? "AE/CSM" : ""].filter(Boolean).join(", ");
                return (
                  <button key={t.id} type="button" className="pd-ticket" onClick={() => inspect.ticket(t.id)}>
                    <span className="tk-dot" style={{ background: ph.color }} title={ph.label} />
                    <span className="pd-ticket-title">{t.title}</span>
                    <span className="muted">{role}</span>
                  </button>
                );
              })}
            </div>
          </section>
        )}
        <p className="stamp">Added {new Date(p.created).toLocaleDateString(undefined, { dateStyle: "medium" })}</p>
      </div>
    </aside>
  );
}
