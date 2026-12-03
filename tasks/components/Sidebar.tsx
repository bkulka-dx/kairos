"use client";
import { useEffect, useState, type ReactNode } from "react";
import {
  CalendarDays, ListTodo, ChevronRight, Plus, Pencil, Trash2, Target, Settings as SettingsIcon,
  TriangleAlert, Building2, ChartColumn, Tag, Users, Copy, ArrowRight, ChevronsDownUp, ChevronsUpDown, HeartPulse, Ticket as TicketIcon, type LucideIcon,
  Network, PanelLeftClose, PanelLeftOpen, ShieldCheck,
} from "lucide-react";
import { Dot, IconButton, Tile } from "./ui";
import { isActive } from "@/lib/rules";
import { copy, useContextMenu, type MenuItem } from "./interact";
import { askItems, ctxItem, useAsk } from "./ask";
import { HEALTH_ICON } from "./healthIcons";
import { ICONS } from "./ProjectModal";
import JobsIndicator from "./JobsIndicator";

const ProjIcon = ({ icon, color }: { icon: keyof typeof ICONS; color: string }) => { const I = ICONS[icon]; return <I size={14} className="nav-icon" style={{ color }} />; };
import { HEALTH, VIEW_COLORS, type Account, type Health, type State } from "@/lib/model";

export type SidebarActions = {
  addProject: () => void; editProject: (id: string) => void;
  addInit: (projId: string) => void; renameInit: (projId: string, id: string) => void; deleteInit: (projId: string, id: string) => void;
  addAccount: () => void;
  updAccount?: (id: string, p: Partial<Account>) => void;
};

const NAV: [string, string, LucideIcon][] = [
  ["today", "Today", CalendarDays], ["all", "Tasks", ListTodo],
];
const PAGES: [string, string, LucideIcon][] = [["tickets", "Tickets", TicketIcon], ["rules", "Rules", ShieldCheck], ["analytics", "Analytics", ChartColumn]];
const DATA: [string, string, LucideIcon][] = [["accounts", "Accounts", Building2], ["people", "People", Users], ["org", "Org charts", Network], ["tags", "Tags", Tag]];
const SECTIONS_KEY = "tasks-sidebar-collapsed";

/** A collapsible sidebar section: the header toggles it; `tools` (e.g. a + button) sit on the right. */
function Section({ id, title, shut, flip, tools, children }: {
  id: string; title: string; shut: Set<string>; flip: (id: string) => void; tools?: ReactNode; children: ReactNode;
}) {
  const open = !shut.has(id);
  return <>
    <div className="nav-section">
      <button type="button" className="nav-section-toggle" aria-expanded={open} onClick={() => flip(id)}>
        <span>{title}</span><ChevronRight size={12} className={open ? "rot" : ""} />
      </button>
      {tools}
    </div>
    {open && children}
  </>;
}

export default function Sidebar({ S, view, go, count, status, open, a, collapsed = false, toggleCollapsed }: {
  S: State; view: string; go: (v: string) => void; count: (v: string) => number; status: string; open: boolean; a: SidebarActions;
  /** Shown as a rail of icons (names become tooltips). */
  collapsed?: boolean; toggleCollapsed?: () => void;
}) {
  const tip = (name: string, n?: number) => (collapsed ? (n ? `${name} · ${n}` : name) : undefined);
  const [shut, setShut] = useState<Set<string>>(new Set());
  const flip = (id: string) => setShut((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  // Collapsed sidebar sections, remembered across reloads.
  const [shutSec, setShutSec] = useState<Set<string>>(new Set());
  useEffect(() => { try { setShutSec(new Set(JSON.parse(localStorage.getItem(SECTIONS_KEY) || "[]"))); } catch {} }, []);
  const flipSec = (id: string) => setShutSec((s) => {
    const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id);
    try { localStorage.setItem(SECTIONS_KEY, JSON.stringify([...n])); } catch {}
    return n;
  });
  const menu = useContextMenu();
  const openItem = (v: string): MenuItem => ({ label: "Open", icon: <ArrowRight size={14} />, onSelect: () => go(v) });
  const copyItem = (label: string, text: string): MenuItem => ({ label, icon: <Copy size={14} />, onSelect: () => copy(text) });
  const ask = useAsk();
  const focusComposer = () => setTimeout(() => document.querySelector<HTMLInputElement>(".composer input")?.focus(), 60);

  return (
    <nav className={`sidebar ${open ? "is-open" : ""}`} aria-label="Navigation">
      <div className="brand">
        <img src="/logo.svg" alt="" width={28} height={28} className="brand-logo" /><span>Tasks</span>
        {toggleCollapsed && (
          <IconButton label={collapsed ? "Expand sidebar (⌘\\)" : "Collapse sidebar (⌘\\)"} className="nav-collapse" onClick={toggleCollapsed}>
            {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
          </IconButton>
        )}
      </div>

      <div className="nav-list">
        {NAV.map(([v, name, Icon]) => (
          <button key={v} type="button" className={`nav ${view === v ? "is-on" : ""}`} onClick={() => go(v)} data-tip={tip(name, count(v))} aria-label={name}
            onContextMenu={(e) => menu(e, [{ heading: `${name} · ${count(v)} open` }, openItem(v),
              { label: "Add a task here", icon: <Plus size={14} />, kbd: "Q", onSelect: () => { go(v); focusComposer(); } }])}>
            <Tile color={VIEW_COLORS[v]} size={22}><Icon size={13} strokeWidth={2.25} /></Tile><span className="nav-name">{name}</span>
            <span className="count">{count(v) || ""}</span>
          </button>
        ))}
      </div>

      <div className="nav-list nav-pages">
        {PAGES.map(([v, name, Icon]) => (
          <button key={v} type="button" className={`nav ${view === v ? "is-on" : ""}`} onClick={() => go(v)} data-tip={tip(name)} aria-label={name}
            onContextMenu={(e) => menu(e, [{ heading: name }, openItem(v)])}>
            <Tile color={VIEW_COLORS[v] ?? "#579dff"} size={22}><Icon size={13} strokeWidth={2.25} /></Tile><span className="nav-name">{name}</span>
            {v === "tickets" && <span className="count" data-tip="My open tickets">{S.tickets.filter((t) => t.mine && t.status === "open").length || ""}</span>}
            {v === "rules" && <span className="count" data-tip="Active rules">{(S.rules ?? []).filter((r) => isActive(r)).length || ""}</span>}
          </button>
        ))}
      </div>

      <Section id="data" title="Data" shut={shutSec} flip={flipSec}>
        <div className="nav-list">
          {DATA.map(([v, name, Icon]) => (
            <button key={v} type="button" className={`nav ${view === v ? "is-on" : ""}`} onClick={() => go(v)} data-tip={tip(name)} aria-label={name}
              onContextMenu={(e) => menu(e, [{ heading: name }, openItem(v)])}>
              <Tile color={VIEW_COLORS[v] ?? "#579dff"} size={22}><Icon size={13} strokeWidth={2.25} /></Tile><span className="nav-name">{name}</span>
            </button>
          ))}
        </div>
      </Section>

      <Section id="projects" title="Projects" shut={shutSec} flip={flipSec}
        tools={<IconButton label="New project" onClick={a.addProject}><Plus size={15} /></IconButton>}>
      <div className="nav-list">
        {S.projects.map((p) => {
          const expanded = !shut.has(p.id);
          return (
            <div key={p.id}>
              <div className={`nav ${view === "p:" + p.id ? "is-on" : ""}`} role="button" tabIndex={0} data-tip={tip(p.name, count("p:" + p.id))} aria-label={p.name}
                onClick={() => go("p:" + p.id)} onKeyDown={(e) => e.key === "Enter" && go("p:" + p.id)}
                onContextMenu={(e) => menu(e, [
                  { heading: p.name }, openItem("p:" + p.id), ...askItems(ask, ctxItem.project(p)), "sep",
                  { label: "Add initiative…", icon: <Plus size={14} />, onSelect: () => { a.addInit(p.id); setShut((s) => { const n = new Set(s); n.delete(p.id); return n; }); } },
                  { label: "Edit project…", icon: <Pencil size={14} />, onSelect: () => a.editProject(p.id) },
                  ...(p.initiatives.length ? [{ label: expanded ? "Collapse" : "Expand", icon: expanded ? <ChevronsDownUp size={14} /> : <ChevronsUpDown size={14} />, onSelect: () => flip(p.id) }] : []),
                  "sep", copyItem("Copy name", p.name),
                ])}>
                {p.initiatives.length > 0
                  ? <IconButton label={expanded ? "Collapse" : "Expand"} className="twisty" onClick={() => flip(p.id)}>
                      <ChevronRight size={14} className={expanded ? "rot" : ""} />
                    </IconButton>
                  : <span className="twisty-spacer" />}
                {p.icon ? <ProjIcon icon={p.icon} color={p.color} /> : <Dot color={p.color} />}<span className="nav-name">{p.name}</span>
                <span className="count">{count("p:" + p.id) || ""}</span>
                <span className="nav-tools">
                  <IconButton label="Add initiative" onClick={() => { a.addInit(p.id); setShut((s) => { const n = new Set(s); n.delete(p.id); return n; }); }}><Plus size={14} /></IconButton>
                  <IconButton label="Edit project" onClick={() => a.editProject(p.id)}><Pencil size={13} /></IconButton>
                </span>
              </div>
              {expanded && p.initiatives.map((i) => (
                <div key={i.id} className={`nav nav-sub ${view === "i:" + i.id ? "is-on" : ""}`} role="button" tabIndex={0}
                  onClick={() => go("i:" + i.id)} onKeyDown={(e) => e.key === "Enter" && go("i:" + i.id)}
                  onContextMenu={(e) => menu(e, [
                    { heading: `${p.name} › ${i.name}` }, openItem("i:" + i.id), ...askItems(ask, ctxItem.initiative(p, i.id)), "sep",
                    { label: "Rename…", icon: <Pencil size={14} />, onSelect: () => a.renameInit(p.id, i.id) },
                    "sep", copyItem("Copy name", i.name), "sep",
                    { label: "Delete initiative", icon: <Trash2 size={14} />, danger: true, onSelect: () => a.deleteInit(p.id, i.id) },
                  ])}>
                  <Target size={14} className="nav-icon" style={{ color: p.color }} /><span className="nav-name">{i.name}</span>
                  <span className="count">{count("i:" + i.id) || ""}</span>
                  <span className="nav-tools">
                    <IconButton label="Rename initiative" onClick={() => a.renameInit(p.id, i.id)}><Pencil size={13} /></IconButton>
                    <IconButton label="Delete initiative" className="danger" onClick={() => a.deleteInit(p.id, i.id)}><Trash2 size={13} /></IconButton>
                  </span>
                </div>
              ))}
            </div>
          );
        })}
        {!S.projects.length && <button type="button" className="nav nav-empty" onClick={a.addProject}><Plus size={15} />Add a project</button>}
      </div>
      </Section>

      <Section id="accounts" title="Accounts" shut={shutSec} flip={flipSec}
        tools={<IconButton label="New account" onClick={a.addAccount}><Plus size={15} /></IconButton>}>
      <div className="nav-list">
        {S.accounts.map((x) => (
          <button key={x.id} type="button" className={`nav ${view === "a:" + x.id ? "is-on" : ""}`} onClick={() => go("a:" + x.id)} data-tip={collapsed ? `${x.name} · ${HEALTH[x.health].label}` : `Health: ${HEALTH[x.health].label}`} aria-label={x.name}
            onContextMenu={(e) => menu(e, [
              { heading: x.name }, openItem("a:" + x.id), ...askItems(ask, ctxItem.account(x)),
              ...(a.updAccount ? [{
                label: "Health", icon: <HeartPulse size={14} />,
                items: (Object.keys(HEALTH) as Health[]).map((h) => {
                  const I = HEALTH_ICON[h];
                  return { label: HEALTH[h].label, icon: <I size={14} style={{ color: HEALTH[h].color }} />, checked: x.health === h ? true : undefined, onSelect: () => a.updAccount!(x.id, { health: h }) };
                }),
              } satisfies MenuItem] : []),
              "sep", copyItem("Copy name", x.name),
            ])}>
            <span className="health-dot" style={{ background: HEALTH[x.health].color }} /><span className="nav-name">{x.name}</span>
            <span className="count">{count("a:" + x.id) || ""}</span>
          </button>
        ))}
        {!S.accounts.length && <button type="button" className="nav nav-empty" onClick={a.addAccount}><Plus size={15} />Add an account</button>}
      </div>
      </Section>

      <div className="sidebar-foot">
        {status && <div className="status"><TriangleAlert size={14} />{status}</div>}
        <JobsIndicator collapsed={collapsed} />
        <button type="button" className={`nav ${view === "settings" ? "is-on" : ""}`} onClick={() => go("settings")} data-tip={tip("Settings")} aria-label="Settings">
          <Tile color={VIEW_COLORS.settings} size={22}><SettingsIcon size={13} strokeWidth={2.25} /></Tile><span className="nav-name">Settings</span>
        </button>
      </div>
    </nav>
  );
}
