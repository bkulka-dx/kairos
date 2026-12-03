"use client";
import { useState } from "react";
import { Building2, ChevronRight, Copy, FolderClosed, ListTodo, Mail, Network, NotebookPen, Plus, Search, Tag, Trash2, Users, X } from "lucide-react";
import { copy, useContextMenu } from "./interact";
import { askItems, ctxItem, useAsk } from "./ask";
import { IconButton, Tile } from "./ui";
import { allTags, plain, type Person, type State, type Task } from "@/lib/model";
import { attendees } from "@/lib/rules";
import { managerOptions, orgKeyOf, reportsOf } from "@/lib/org";
import { Avatar, GuestChip, OnInvite, PeopleGrid, PersonChip } from "./PersonChip";
import RichEditor from "./RichEditor";
import { TagEditor } from "./TaskDetail";
import { dialog } from "./Feedback";
import { useInspect } from "./inspect";

type Props = {
  S: State; add: () => void; open: (id: string) => void;
  update: (id: string, p: Partial<Person>) => void; remove: (id: string) => void;
};

/** Data manager for people: a spreadsheet-style table, every cell editable in place. */
export default function PeopleManager({ S, add, open, update, remove }: Props) {
  const [q, setQ] = useState("");
  const ql = q.trim().toLowerCase();
  const acctName = (id?: string | null) => S.accounts.find((a) => a.id === id)?.name ?? "";
  const list = S.people
    .filter((p) => !ql || [p.name, p.role, p.email, p.company, acctName(p.accountId), ...(p.tags ?? []), p.notes && plain(p.notes)].some((v) => v?.toLowerCase().includes(ql)))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  const tasksOf = (id: string) => S.tasks.filter((t) => t.people?.includes(id));
  const menu = useContextMenu();
  const ask = useAsk();
  const inspect = useInspect();
  const del = async (p: Person, n: number) => {
    if (await dialog.confirm(`Delete ${p.name}?`, { body: n ? `They'll be removed from ${n} task${n > 1 ? "s" : ""}.` : undefined, okLabel: "Delete", danger: true })) remove(p.id);
  };
  // Text cell that commits on blur / Enter; `key` re-mounts it when the stored value changes remotely.
  const cell = (p: Person, k: "name" | "role" | "email" | "company", ph: string) => (
    <input key={p[k] ?? ""} defaultValue={p[k] ?? ""} placeholder={ph} aria-label={ph} className={`cell ${k === "name" ? "cell-name" : ""}`}
      type={k === "email" ? "email" : "text"}
      onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
      onBlur={(e) => {
        const v = e.target.value.trim();
        if (k === "name" && !v) { e.target.value = p.name; return; }
        if (v !== (p[k] ?? "")) update(p.id, { [k]: v || undefined });
      }} />
  );

  return (
    <div className="accounts people">
      <div className="toolbar">
        <label className="search"><Search size={14} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search people…" aria-label="Search people" /></label>
        <span className="muted" style={{ marginLeft: "auto", fontSize: 13 }}>{list.length} of {S.people.length}</span>
        <button type="button" className="btn-primary" onClick={add}><Plus size={14} />New person</button>
      </div>

      {list.length ? (
        <div className="acct-table people-table" role="table" aria-label="People">
          <div className="acct-row people-row acct-th" role="row"><span>Name</span><span>Role</span><span>Email</span><span>Company</span><span>Tags</span><span>Tasks</span><span /></div>
          {list.map((p) => {
            const ts = tasksOf(p.id), openN = ts.filter((t) => !t.done).length;
            return (
              <div key={p.id} className="acct-row people-row" role="row" onContextMenu={(e) => menu(e, [
                { heading: [p.name, p.role].filter(Boolean).join(" · ") },
                { label: "Inspect", icon: <Users size={14} />, onSelect: () => inspect.person(p.id) },
                { label: `View tasks · ${openN} open`, icon: <ListTodo size={14} />, onSelect: () => open(p.id) },
                ...askItems(ask, ctxItem.person(p)),
                ...(p.email ? [
                  { label: "Send email", icon: <Mail size={14} />, onSelect: () => { location.href = `mailto:${p.email}`; } },
                  { label: "Copy email", icon: <Copy size={14} />, onSelect: () => copy(p.email!) },
                ] : []),
                { label: "Copy name", icon: <Copy size={14} />, onSelect: () => copy(p.name) },
                "sep",
                { label: "Delete person", icon: <Trash2 size={14} />, danger: true, onSelect: () => del(p, ts.length) },
              ])}>
                <span className="acct-name">
                  <button type="button" className="avatar-btn" aria-label={`Inspect ${p.name}`} data-tip="Inspect" onClick={() => inspect.person(p.id)}><Avatar p={p} /></button>
                  {cell(p, "name", "Name")}
                </span>
                <span>{cell(p, "role", "Role")}</span>
                <span className="field-inline"><Mail size={12} className="muted" />{cell(p, "email", "Email")}</span>
                <span>{cell(p, "company", "Company")}</span>
                <span className="people-tags" data-tip={[...(p.tags ?? []).map((g) => "#" + g), ...(p.projects ?? []).map((id) => S.projects.find((x) => x.id === id)?.name)].filter(Boolean).join(" · ") || undefined}>
                  {(p.tags ?? []).map((g) => <span key={g} className="tag-pill">#{g}</span>)}
                </span>
                <button type="button" className="tbtn people-tasks" onClick={() => open(p.id)} data-tip="View tasks">
                  <span className="num">{openN}</span><small className="muted">{ts.length > openN ? ` / ${ts.length}` : ""}</small><ChevronRight size={13} />
                </button>
                <IconButton label={`Delete ${p.name}`} className="danger"
                  onClick={() => del(p, ts.length)}>
                  <Trash2 size={13} />
                </IconButton>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="empty"><Tile color="#e774bb" size={52}><Users size={24} /></Tile>
          <p>{S.people.length ? "No people match." : "Add the people you work with, then tag them on tasks."}</p>
          {!S.people.length && <button type="button" className="tbtn" onClick={add}><Plus size={14} />Add a person</button>}
        </div>
      )}
    </div>
  );
}

/**
 * People section of an inspected task or meeting: a grid of person cards. Meetings also show People whose email is on
 * the invite (no ×: the calendar owns that) and a guest card for each invitee not in People yet, with one-click add.
 */
export function TaskPeople({ t, S, set, create, addGuest }: {
  t: Task; S: State; set: (ids: string[]) => void; create: (name: string) => string; addGuest: (email: string) => void;
}) {
  const ids = t.people ?? [];
  const shown = attendees(S, t).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  const known = new Set(S.people.map((p) => p.email?.toLowerCase()).filter(Boolean));
  const guests = (t.meeting?.guests ?? []).filter((g) => !known.has(g));
  const rest = S.people.filter((p) => !shown.some((x) => x.id === p.id)).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <div className="task-people">
      {(shown.length > 0 || guests.length > 0) && (
        <PeopleGrid>
          {shown.map((p) => ids.includes(p.id)
            ? <PersonChip key={p.id} p={p} S={S} variant="card" removeLabel="Remove from task" onRemove={() => set(ids.filter((x) => x !== p.id))} />
            : <PersonChip key={p.id} p={p} S={S} variant="card" badge={<OnInvite />} />)}
          {guests.map((g) => <GuestChip key={g} email={g} onAdd={() => addGuest(g)} />)}
        </PeopleGrid>
      )}
      <select value="" aria-label="Add person" className="person-add" onChange={(e) => {
        const v = e.target.value;
        if (v === "__new") dialog.prompt("New person", { placeholder: "Name", okLabel: "Create" }).then((name) => { if (name) set([...ids, create(name)]); });
        else if (v) set([...ids, v]);
      }}>
        <option value="">{shown.length ? "+ Add person…" : "Add a person…"}</option>
        {rest.map((p) => <option key={p.id} value={p.id}>{p.name}{p.company ? ` · ${p.company}` : ""}</option>)}
        <option value="__new">+ New person…</option>
      </select>
    </div>
  );
}

export { Avatar };

/** "Reports to" picker (people in the same org, minus anyone who'd create a loop) and their direct reports. */
function ReportsTo({ p, S, update }: { p: Person; S: State; update: (x: Partial<Person>) => void }) {
  const org = orgKeyOf(S, p);
  const pool = org ? S.people.filter((x) => orgKeyOf(S, x) === org) : S.people;
  const opts = managerOptions(S.people, pool, p.id);
  const cur = p.managerId ? S.people.find((x) => x.id === p.managerId) : undefined;
  const reports = reportsOf(S.people, p.id);
  return <>
    <label><Network size={13} />Reports to</label>
    <select value={cur?.id ?? ""} aria-label="Reports to" onChange={(e) => update({ managerId: e.target.value || undefined })}>
      <option value="">—</option>
      {cur && !opts.includes(cur) && <option value={cur.id}>{cur.name}</option>}
      {opts.map((x) => <option key={x.id} value={x.id}>{x.name}{x.role ? ` · ${x.role}` : ""}</option>)}
    </select>
    {reports.length > 0 && <>
      <label><Users size={13} />Reports</label>
      <div className="tag-editor">{reports.map((r) => <PersonChip key={r.id} p={r} S={S} />)}</div>
    </>}
  </>;
}

/** Header panel on a person's page: tags, linked projects, account and notes. */
export function PersonPanel({ p, S, update, compact }: { p: Person; S: State; update: (x: Partial<Person>) => void; compact?: boolean }) {
  const projects = (p.projects ?? []).map((id) => S.projects.find((x) => x.id === id)).filter(Boolean) as State["projects"];
  const rest = S.projects.filter((x) => !p.projects?.includes(x.id));
  const setProjects = (ids: string[]) => update({ projects: ids.length ? ids : undefined });
  return (
    <section className={`acct-card person-card ${compact ? "is-compact" : ""}`}>
      {!compact && <div className="person-head"><Avatar p={p} size={56} /></div>}
      <div className="acct-fields">
        <label><Tag size={13} />Tags</label>
        <TagEditor tags={p.tags ?? []} all={allTags(S)} set={(tags) => update({ tags: tags.length ? tags : undefined })} />
        <label><FolderClosed size={13} />Projects</label>
        <div className="tag-editor">
          {projects.map((x) => (
            <span key={x.id} className="tag-pill" style={{ color: x.color, background: `color-mix(in srgb, ${x.color} 14%, transparent)` }}>{x.name}
              <button type="button" aria-label={`Remove ${x.name}`} onClick={() => setProjects((p.projects ?? []).filter((id) => id !== x.id))}><X size={11} /></button></span>
          ))}
          {rest.length > 0 && (
            <select value="" aria-label="Add project" className="person-add" onChange={(e) => e.target.value && setProjects([...(p.projects ?? []), e.target.value])}>
              <option value="">{projects.length ? "Add…" : "Add a project…"}</option>
              {rest.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          )}
        </div>
        <label><Building2 size={13} />Account</label>
        <select value={p.accountId ?? ""} aria-label="Account" onChange={(e) => update({ accountId: e.target.value || null })}>
          <option value="">—</option>
          {S.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        <ReportsTo p={p} S={S} update={update} />
      </div>
      <div className="section">
        <h3><NotebookPen size={15} />Notes</h3>
        <RichEditor key={p.id} value={p.notes ?? ""} variant="compact" placeholder="Who they are, how you work together, things to remember…" onChange={(notes) => update({ notes: plain(notes).trim() ? notes : undefined })} />
      </div>
    </section>
  );
}
