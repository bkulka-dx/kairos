"use client";
// Org charts: pick an account (or a company with no account) and see its people as a reporting tree. Drag a card onto
// someone to set their manager, or onto empty space to clear it. Managers are `person.managerId`; see lib/org.ts.
import { useEffect, useMemo, useState, type CSSProperties, type DragEvent } from "react";
import { ArrowRight, Building2, Copy, Mail, Network, Plus, Search, UserPlus, UserRound, Users, X } from "lucide-react";
import { copy, useContextMenu, type MenuItem } from "./interact";
import { askItems, ctxItem, useAsk } from "./ask";
import { personSel, useInspect } from "./inspect";
import { Avatar } from "./PersonChip";
import { HealthPill } from "./Accounts";
import { dialog } from "./Feedback";
import { Tile } from "./ui";
import { initials, type Person, type State } from "@/lib/model";
import { createsLoop, managerOptions, orgs, orgTree, type Org, type OrgNode } from "@/lib/org";

const SEL_KEY = "tasks-org-sel";

type Props = {
  S: State;
  /** Org key to show first (e.g. from an account page); falls back to the last one viewed. */
  initial?: string | null;
  setManager: (id: string, managerId: string | null) => void;
  /** Create a person in this org (optionally reporting to someone) and return their id. */
  addPerson: (org: Org, name: string, managerId?: string) => string;
  openAccount: (id: string) => void;
};

export default function OrgChart({ S, initial, setManager, addPerson, openAccount }: Props) {
  const all = useMemo(() => orgs(S), [S]);
  const [sel, setSelRaw] = useState<string | null>(initial ?? null);
  useEffect(() => { try { if (initial) localStorage.setItem(SEL_KEY, initial); else setSelRaw(localStorage.getItem(SEL_KEY)); } catch {} }, [initial]);
  const setSel = (k: string) => { setSelRaw(k); try { localStorage.setItem(SEL_KEY, k); } catch {} };
  const [q, setQ] = useState("");
  const ql = q.trim().toLowerCase();
  const hit = (p: Person) => !!ql && [p.name, p.role, p.email].some((v) => v?.toLowerCase().includes(ql));
  const listed = all.filter((o) => !ql || o.name.toLowerCase().includes(ql) || o.people.some(hit));
  const org = all.find((o) => o.key === sel) ?? all.find((o) => o.people.length) ?? all[0];
  const inspect = useInspect();
  const add = async (o: Org, manager?: Person) => {
    const name = await dialog.prompt(manager ? `New report for ${manager.name}` : `Add someone at ${o.name}`, { placeholder: "Name", okLabel: "Add" });
    if (name?.trim()) inspect.person(addPerson(o, name.trim(), manager?.id));
  };

  const accts = listed.filter((o) => o.account), companies = listed.filter((o) => !o.account);
  const item = (o: Org) => (
    <button key={o.key} type="button" className={`org-item ${o.key === org?.key ? "is-on" : ""} ${o.people.length ? "" : "is-empty"}`} onClick={() => setSel(o.key)}>
      {o.account ? <Tile color={o.account.color} size={24}><b>{initials(o.name)}</b></Tile> : <Tile color="#8590a2" size={24}><Building2 size={13} /></Tile>}
      <span className="org-item-name">{o.name}</span>
      <span className="count">{o.people.length || ""}</span>
    </button>
  );

  return (
    <div className="org">
      <aside className="org-list" aria-label="Orgs">
        <label className="search"><Search size={14} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a company or person…" aria-label="Find a company or person" />
          {q && <button type="button" aria-label="Clear" onClick={() => setQ("")}><X size={13} /></button>}</label>
        {accts.length > 0 && <div className="org-list-head">Accounts</div>}
        {accts.map(item)}
        {companies.length > 0 && <div className="org-list-head">Other companies</div>}
        {companies.map(item)}
        {!listed.length && <p className="muted org-none">No company or person matches.</p>}
      </aside>
      {org ? <OrgView key={org.key} S={S} org={org} hit={hit} setManager={setManager} add={add} openAccount={openAccount} />
        : <div className="empty"><Tile color="#579dff" size={52}><Network size={24} /></Tile><p>Add an account, or give people a company, to start an org chart.</p></div>}
    </div>
  );
}

function OrgView({ S, org, hit, setManager, add, openAccount }: {
  S: State; org: Org; hit: (p: Person) => boolean; setManager: Props["setManager"]; add: (o: Org, manager?: Person) => void; openAccount: (id: string) => void;
}) {
  const { roots, loose } = orgTree(org.people);
  const inOrg = new Set(org.people.map((p) => p.id));
  const lines = org.people.filter((p) => p.managerId && inOrg.has(p.managerId)).length;
  const noRole = org.people.filter((p) => !p.role?.trim()).length;
  // Drag state: who's being dragged and which card (or "top" for empty space) it's over.
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const canDrop = (target: string | null) => !!drag && (target === null
    ? !!S.people.find((p) => p.id === drag)?.managerId
    : target !== drag && S.people.find((p) => p.id === drag)?.managerId !== target && !createsLoop(S.people, drag, target));
  // `zone` names what lights up; a card that can't take the drop still swallows it, so it doesn't fall through to "clear".
  const dropProps = (target: string | null, zone = target ?? "top") => ({
    onDragOver: (e: DragEvent) => {
      e.stopPropagation();
      if (!canDrop(target)) { setOver(null); return; }
      e.preventDefault(); e.dataTransfer.dropEffect = "move"; setOver(zone);
    },
    onDragLeave: (e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver((o) => (o === zone ? null : o)); },
    onDrop: (e: DragEvent) => { e.preventDefault(); e.stopPropagation(); if (drag && canDrop(target)) setManager(drag, target); setDrag(null); setOver(null); },
  });
  const card = { S, org, hit, drag, over, setDrag: (id: string | null) => { setDrag(id); setOver(null); }, dropProps, setManager, add };

  return (
    <section className="org-main">
      <header className="org-head">
        <div className="org-title">
          <h2>{org.name}</h2>
          <span className="muted">{org.people.length ? [`${org.people.length} ${org.people.length === 1 ? "person" : "people"}`, `${lines} reporting line${lines === 1 ? "" : "s"}`, noRole ? `${noRole} without a role` : ""].filter(Boolean).join(" · ") : "No one here yet"}</span>
        </div>
        {org.account && <HealthPill h={org.account.health} />}
        <span className="org-actions">
          {org.account && <button type="button" className="tbtn" onClick={() => openAccount(org.account!.id)}><Building2 size={14} />Open account</button>}
          <button type="button" className="btn-primary" onClick={() => add(org)}><UserPlus size={14} />Add person</button>
        </span>
      </header>

      {!org.people.length ? (
        <div className="empty"><Tile color={org.account?.color ?? "#579dff"} size={52}><Users size={24} /></Tile>
          <p>Nobody at {org.name} in People yet.</p>
          <button type="button" className="tbtn" onClick={() => add(org)}><Plus size={14} />Add someone</button>
        </div>
      ) : <>
        <div className={`org-canvas ${over === "top" ? "is-drop" : ""} ${drag ? "is-dragging" : ""}`} {...dropProps(null)}>
          {roots.length ? roots.map((n) => <ul key={n.p.id} className="org-tree"><Branch n={n} {...card} /></ul>)
            : <p className="muted org-hint">No reporting lines yet. Drag someone below onto their manager, or right-click a card and pick <b>Reports to</b>.</p>}
          {drag && <p className="org-drag-hint">Drop on their manager{S.people.find((p) => p.id === drag)?.managerId ? " · drop on empty space to clear" : ""}</p>}
        </div>
        {loose.length > 0 && (
          <div className={`org-loose ${over === "loose" ? "is-drop" : ""}`} {...dropProps(null, "loose")}>
            <h3>Not placed yet <span className="count">{loose.length}</span></h3>
            <div className="org-loose-grid">{loose.map((p) => <Card key={p.id} p={p} {...card} />)}</div>
          </div>
        )}
      </>}
    </section>
  );
}

type CardCtx = {
  S: State; org: Org; hit: (p: Person) => boolean; drag: string | null; over: string | null; setDrag: (id: string | null) => void;
  dropProps: (target: string | null, zone?: string) => object; setManager: Props["setManager"]; add: (o: Org, manager?: Person) => void;
};

function Branch({ n, ...c }: { n: OrgNode } & CardCtx) {
  return (
    <li>
      <Card p={n.p} reports={n.reports.length} {...c} />
      {n.reports.length > 0 && <ul>{n.reports.map((r) => <Branch key={r.p.id} n={r} {...c} />)}</ul>}
    </li>
  );
}

function Card({ p, reports = 0, S, org, hit, drag, over, setDrag, dropProps, setManager, add }: { p: Person; reports?: number } & CardCtx) {
  const inspect = useInspect();
  const menu = useContextMenu();
  const ask = useAsk();
  const boss = p.managerId ? S.people.find((x) => x.id === p.managerId) : undefined;
  const outside = boss && !org.people.some((x) => x.id === boss.id);
  const opts = managerOptions(S.people, org.people, p.id);
  const items: MenuItem[] = [
    { heading: [p.name, p.role].filter(Boolean).join(" · ") },
    { label: "Inspect", icon: <UserRound size={14} />, onSelect: () => inspect.person(p.id) },
    {
      label: "Reports to", icon: <Network size={14} />,
      items: [
        { label: "No one", checked: !p.managerId ? true : undefined, onSelect: () => setManager(p.id, null) },
        ...(opts.length ? ["sep" as const] : []),
        ...opts.map((x): MenuItem => ({ label: x.name, checked: x.id === p.managerId ? true : undefined, onSelect: () => setManager(p.id, x.id) })),
      ],
    },
    { label: "Add a report…", icon: <Plus size={14} />, onSelect: () => add(org, p) },
    ...askItems(ask, ctxItem.person(p)),
    "sep",
    ...(p.email ? [
      { label: "Send email", icon: <Mail size={14} />, onSelect: () => { location.href = `mailto:${p.email}`; } },
      { label: "Copy email", icon: <Copy size={14} />, onSelect: () => copy(p.email!) },
    ] : []),
    { label: "Copy name", icon: <Copy size={14} />, onSelect: () => copy(p.name) },
  ];
  const cls = ["org-card", drag === p.id && "is-dragged", over === p.id && "is-drop", hit(p) && "is-hit", inspect.selected === personSel(p.id) && "is-on"].filter(Boolean).join(" ");
  return (
    <div role="button" tabIndex={0} className={cls} draggable aria-label={p.name} data-tip={[p.name, p.role, p.email].filter(Boolean).join(" · ")}
      style={org.account ? { "--oc": org.account.color } as CSSProperties : undefined}
      onClick={() => inspect.person(p.id)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); inspect.person(p.id); } }}
      onContextMenu={(e) => menu(e, items)}
      onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", p.name); setDrag(p.id); }}
      onDragEnd={() => setDrag(null)} {...dropProps(p.id)}>
      <Avatar p={p} size={32} />
      <span className="org-card-text">
        <span className="org-card-name">{p.name}</span>
        <span className={`org-card-role ${p.role ? "" : "muted"}`}>{p.role || "No role yet"}</span>
        {outside && <span className="org-card-up"><ArrowRight size={11} />Reports to {boss!.name}</span>}
      </span>
      {reports > 0 && <span className="org-card-n" data-tip={`${reports} direct report${reports === 1 ? "" : "s"}`}>{reports}</span>}
    </div>
  );
}
