"use client";
import { useState, type CSSProperties } from "react";
import { ArrowRight, Building2, Copy, ExternalLink, FolderKanban, Globe, HeartPulse, Mail, NotebookPen, Pencil, Plus, Trash2, Users, X } from "lucide-react";
import { copy, useContextMenu, type MenuItem } from "./interact";
import { askItems, ctxItem, useAsk } from "./ask";
import RichEditor from "./RichEditor";
import { HEALTH_ICON } from "./healthIcons";
import { IconButton, Tile } from "./ui";
import { HEALTH, TIERS, dateLabel, daysUntil, initials, money, sortTasks, uid, type Account, type Health, type State } from "@/lib/model";
import { dialog } from "./Feedback";
import ClaudeContext from "./ClaudeContext";
import AccountOverview from "./AccountOverview";

const short = (d: string) => new Date(d + "T00:00").toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

export function HealthPill({ h }: { h: Health }) {
  const Icon = HEALTH_ICON[h];
  return <span className="health" style={{ "--hc": HEALTH[h].color } as CSSProperties}><Icon size={12} />{HEALTH[h].label}</span>;
}
function Renewal({ d }: { d?: string | null }) {
  if (!d) return <span className="muted">—</span>;
  const n = daysUntil(d);
  return <span className={n < 0 ? "muted" : n <= 30 ? "danger" : n <= 90 ? "warn" : ""}>{short(d)}<small> · {n < 0 ? `${-n}d ago` : `in ${n}d`}</small></span>;
}

export function AccountsOverview({ S, open, add, update, remove }: {
  S: State; open: (id: string) => void; add: () => void; update?: (id: string, p: Partial<Account>) => void; remove?: (a: Account) => void;
}) {
  const menu = useContextMenu();
  const ask = useAsk();
  const rowMenu = (a: Account): MenuItem[] => [
    { heading: a.name },
    { label: "Open", icon: <ArrowRight size={14} />, kbd: "↵", onSelect: () => open(a.id) },
    ...askItems(ask, ctxItem.account(a)),
    ...(update ? [{
      label: "Health", icon: <HeartPulse size={14} />,
      items: (Object.keys(HEALTH) as Health[]).map((h) => {
        const I = HEALTH_ICON[h];
        return { label: HEALTH[h].label, icon: <I size={14} style={{ color: HEALTH[h].color }} />, checked: a.health === h ? true : undefined, onSelect: () => update(a.id, { health: h }) };
      }),
    } satisfies MenuItem] : []),
    ...(a.website ? [{ label: "Open website", icon: <ExternalLink size={14} />, onSelect: () => window.open(a.website, "_blank", "noreferrer") }] : []),
    "sep",
    { label: "Copy name", icon: <Copy size={14} />, onSelect: () => copy(a.name) },
    ...(remove ? ["sep" as const, {
      label: "Delete account", icon: <Trash2 size={14} />, danger: true,
      onSelect: async () => { if (await dialog.confirm(`Delete ${a.name}?`, { body: "Its tasks stay, unlinked.", okLabel: "Delete account", danger: true })) remove(a); },
    }] : []),
  ];
  const [health, setHealth] = useState<Health | "all">("all");
  const [mineOnly, setMineOnly] = useState(false);
  const [sort, setSort] = useState<"renewal" | "health" | "arr" | "name">("renewal");
  const openOf = (id: string) => S.tasks.filter((t) => !t.done && t.accountId === id);
  const list = S.accounts.filter((a) => (health === "all" || a.health === health) && (!mineOnly || a.mine)).sort((a, b) =>
    sort === "name" ? a.name.localeCompare(b.name) : sort === "arr" ? (b.arr ?? 0) - (a.arr ?? 0)
      : sort === "health" ? HEALTH[a.health].rank - HEALTH[b.health].rank : (a.renewal || "9").localeCompare(b.renewal || "9"));
  const live = S.accounts.filter((a) => a.health !== "churned");
  const renewing = live.filter((a) => a.renewal && daysUntil(a.renewal) >= 0 && daysUntil(a.renewal) <= 90);

  return (
    <div className="accounts">
      <div className="stats">
        <div className="stat"><span className="stat-label">Accounts</span><strong className="stat-value">{S.accounts.length}</strong><span className="stat-sub">{live.length} active</span></div>
        <div className="stat"><span className="stat-label">Total ARR</span><strong className="stat-value">{money(live.reduce((n, a) => n + (a.arr ?? 0), 0))}</strong><span className="stat-sub">excluding churned</span></div>
        <div className={`stat ${S.accounts.some((a) => a.health === "at_risk") ? "danger" : ""}`}><span className="stat-label">At risk</span><strong className="stat-value">{S.accounts.filter((a) => a.health === "at_risk").length}</strong><span className="stat-sub">{S.accounts.filter((a) => a.health === "watch").length} on watch</span></div>
        <div className="stat"><span className="stat-label">Renewing · 90 days</span><strong className="stat-value">{renewing.length}</strong><span className="stat-sub">{money(renewing.reduce((n, a) => n + (a.arr ?? 0), 0))} ARR</span></div>
      </div>

      <div className="toolbar">
        <div className="chips">
          {(["all", ...Object.keys(HEALTH)] as (Health | "all")[]).map((h) => (
            <button key={h} type="button" className={`chip ${health === h ? "is-on" : ""}`} style={{ "--pc": h === "all" ? "var(--accent)" : HEALTH[h].color } as CSSProperties}
              onClick={() => setHealth(h)}>{h === "all" ? "All" : HEALTH[h].label}</button>
          ))}
          <button type="button" className={`chip ${mineOnly ? "is-on" : ""}`} onClick={() => setMineOnly((v) => !v)}>Mine</button>
        </div>
        <select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} aria-label="Sort accounts" style={{ marginLeft: "auto" }}>
          <option value="renewal">Sort: Renewal</option><option value="health">Sort: Health</option><option value="arr">Sort: ARR</option><option value="name">Sort: Name</option>
        </select>
        <button type="button" className="btn-primary" onClick={add}><Plus size={14} />New account</button>
      </div>

      {list.length ? (
        <div className="acct-table" role="table" aria-label="Accounts">
          <div className="acct-row acct-th" role="row"><span>Account</span><span>Health</span><span>ARR</span><span>Renewal</span><span>Open</span><span>Next up</span></div>
          {list.map((a) => {
            const o = openOf(a.id), next = sortTasks(o.filter((t) => t.due), "due", "asc")[0];
            return (
              <button key={a.id} type="button" className="acct-row" role="row" onClick={() => open(a.id)} onContextMenu={(e) => menu(e, rowMenu(a))}>
                <span className="acct-name"><Tile color={a.color} size={30}><b>{initials(a.name)}</b></Tile>
                  <span><strong>{a.name}</strong><small className="muted">{[a.tier, a.contacts.length ? `${a.contacts.length} contacts` : "", a.dx?.accountId ? "DX connected" : a.dx?.staffId ? "DX linked" : ""].filter(Boolean).join(" · ") || "—"}</small></span>
                </span>
                <span><HealthPill h={a.health} /></span>
                <span className="num">{money(a.arr)}</span>
                <span><Renewal d={a.renewal} /></span>
                <span className="num">{o.length || "—"}</span>
                <span className="acct-next">{next ? <>{next.title}<small className="muted"> · {dateLabel(next.due!)}</small></> : <span className="muted">—</span>}</span>
              </button>
            );
          })}
        </div>
      ) : (
        <div className="empty"><Tile color="#6cc3e0" size={52}><Building2 size={24} /></Tile>
          <p>{S.accounts.length ? "No accounts match." : "Add the accounts you own to track health, renewals and tasks."}</p></div>
      )}
    </div>
  );
}

export function AccountPanel({ acct: a, S, update, remove, openProject, linkProject }: {
  acct: Account; S: State; update: (p: Partial<Account>) => void; remove: () => void;
  openProject: (id: string) => void; linkProject: (projectId: string, accountId: string | null) => void;
}) {
  const setContact = (id: string, p: Partial<Account["contacts"][number]>) => update({ contacts: a.contacts.map((c) => (c.id === id ? { ...c, ...p } : c)) });
  const projects = S.projects.filter((p) => p.accountId === a.id);
  const others = S.projects.filter((p) => p.accountId !== a.id);
  return (
    <section className="acct-card">
     <div className="acct-layout">
      <div className="acct-main">
      <div className="acct-fields">
        <label>Mine</label>
        <label className="tk-check"><input type="checkbox" checked={!!a.mine} onChange={(e) => update({ mine: e.target.checked })} />Track this account as mine</label>
        <label>Health</label>
        <div className="seg">
          {(Object.keys(HEALTH) as Health[]).map((h) => (
            <button key={h} type="button" className={a.health === h ? "is-on" : ""} style={{ "--pc": HEALTH[h].color } as CSSProperties} onClick={() => update({ health: h })}>
              <span className="dot" style={{ background: HEALTH[h].color, "--dc": HEALTH[h].color } as CSSProperties} />{HEALTH[h].label}
            </button>
          ))}
        </div>
        <label>Tier</label>
        <select value={a.tier ?? ""} onChange={(e) => update({ tier: e.target.value || undefined })}>
          <option value="">—</option>{TIERS.map((t) => <option key={t}>{t}</option>)}
        </select>
        <label>ARR</label>
        <span className="field-money"><span className="muted">$</span>
          <input type="number" min={0} step={1000} key={a.arr ?? ""} defaultValue={a.arr ?? ""} aria-label="Annual recurring revenue"
            onBlur={(e) => update({ arr: e.target.value === "" ? null : Math.max(0, +e.target.value) })} />
          <span className="muted">{money(a.arr)}</span></span>
        <label>Renewal</label>
        <span className="field-inline"><input type="date" value={a.renewal ?? ""} onChange={(e) => update({ renewal: e.target.value || null })} /><Renewal d={a.renewal} /></span>
        <label>Website</label>
        <span className="field-inline"><Globe size={14} className="muted" />
          <input className="text-input" type="url" placeholder="https://…" key={a.website} defaultValue={a.website ?? ""} onBlur={(e) => update({ website: e.target.value.trim() || undefined })} />
          {a.website && <a className="icon-btn" href={a.website} target="_blank" rel="noreferrer" aria-label="Open website"><ExternalLink size={14} /></a>}</span>
      </div>

      <div className="acct-cols">
        <div className="section">
          <h3><Users size={15} />Contacts<span className="count">{a.contacts.length || ""}</span></h3>
          <div className="contacts">
            {a.contacts.map((c) => (
              <div className="contact" key={c.id}>
                <span className="avatar">{initials(c.name)}</span>
                <div className="contact-fields">
                  <input defaultValue={c.name} placeholder="Name" aria-label="Name" className="contact-name" onBlur={(e) => setContact(c.id, { name: e.target.value.trim() })} />
                  <input defaultValue={c.role} placeholder="Role" aria-label="Role" onBlur={(e) => setContact(c.id, { role: e.target.value.trim() || undefined })} />
                  <span className="field-inline"><Mail size={12} className="muted" />
                    <input defaultValue={c.email} placeholder="Email" aria-label="Email" type="email" onBlur={(e) => setContact(c.id, { email: e.target.value.trim() || undefined })} /></span>
                </div>
                <IconButton label="Remove contact" className="danger" onClick={() => update({ contacts: a.contacts.filter((x) => x.id !== c.id) })}><X size={14} /></IconButton>
              </div>
            ))}
            <button type="button" className="sub-add as-btn" onClick={() => update({ contacts: [...a.contacts, { id: uid(), name: "" }] })}><Plus size={15} />Add contact</button>
          </div>
        </div>
        <div className="section">
          <h3><NotebookPen size={15} />Notes</h3>
          <RichEditor key={a.id} value={a.notes} variant="compact" placeholder="Account notes, context, next steps…" onChange={(notes) => update({ notes })} />
        </div>
        <div className="section">
          <h3><FolderKanban size={15} />Projects<span className="count">{projects.length || ""}</span></h3>
          <div className="acct-projects">
            {projects.map((p) => {
              const n = S.tasks.filter((t) => !t.done && t.projId === p.id).length;
              return (
                <div className="acct-project" key={p.id}>
                  <button type="button" className="as-btn" onClick={() => openProject(p.id)}>
                    <span className="dot" style={{ background: p.color }} /><strong>{p.name}</strong>
                    <small className="muted">{[p.desc, n ? `${n} open` : ""].filter(Boolean).join(" · ")}</small>
                  </button>
                  <IconButton label="Unlink project" className="danger" onClick={() => linkProject(p.id, null)}><X size={14} /></IconButton>
                </div>
              );
            })}
            {others.length > 0 && (
              <select className="sub-add" value="" aria-label="Link a project" onChange={(e) => { if (e.target.value) linkProject(e.target.value, a.id); }}>
                <option value="">+ Link a project…</option>
                {others.map((p) => <option key={p.id} value={p.id}>{p.name}{p.accountId ? ` (now ${S.accounts.find((x) => x.id === p.accountId)?.name ?? "another account"})` : ""}</option>)}
              </select>
            )}
            {!projects.length && !others.length && <p className="muted">No projects yet.</p>}
          </div>
        </div>
        <ClaudeContext type="account" id={a.id} S={S} />
      </div>

      <div className="acct-actions">
        <button type="button" className="tbtn" onClick={async () => { const n = await dialog.prompt("Rename account", { value: a.name }); if (n && n !== a.name) update({ name: n }); }}><Pencil size={13} />Rename</button>
        <button type="button" className="tbtn danger" onClick={async () => { if (await dialog.confirm(`Delete ${a.name}?`, { body: "Its tasks stay, unlinked from the account.", okLabel: "Delete account", danger: true })) remove(); }}><Trash2 size={13} />Delete account</button>
      </div>
      </div>
      <AccountOverview key={a.id} accountId={a.id} />
     </div>
    </section>
  );
}
