"use client";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type FormEvent } from "react";
import { Building2, CalendarDays, ChartColumn, Files, ChevronRight, FolderClosed, ListChecks, ListTodo, Network, PanelLeft, Pencil, Plus, Redo2, SearchX, Settings as SettingsIcon, ShieldCheck, Sparkles, Tag, Target, Ticket as TicketIcon, Undo2, UserRound, Users } from "lucide-react";
import Calendar, { type CalMode } from "@/components/Calendar";
import TagsManager from "@/components/Tags";
import SettingsPage from "@/components/Settings";
import Analytics from "@/components/Analytics";
import { AccountPanel, AccountsOverview } from "@/components/Accounts";
import PeopleManager, { PersonPanel } from "@/components/People";
import OrgChart from "@/components/OrgChart";
import { orgKeyOf } from "@/lib/org";
import { DxCapture, DxPanel, type NewDxTask } from "@/components/Dx";
import Sidebar, { type SidebarActions } from "@/components/Sidebar";
import ProjectModal, { ICONS as PROJECT_ICON_MAP, type ProjectFields } from "@/components/ProjectModal";
import Toolbar from "@/components/Toolbar";
import SyncButton from "@/components/SyncButton";
import ScopeAnalytics from "@/components/ScopeAnalytics";
import TaskList from "@/components/TaskList";
import TaskDetail from "@/components/TaskDetail";
import TicketsPage from "@/components/TicketsPage";
import RulesPage, { RulesStrip } from "@/components/Rules";
import { TicketDetail } from "@/components/Tickets";
import PersonDetail from "@/components/PersonDetail";
import LinkedDocs from "@/components/LinkedDocs";
import DocsPage from "@/components/DocsPage";
import { onOpenDoc } from "@/components/docUi";
import NoteQuestions from "@/components/NoteQuestions";
import { Dock, useDock } from "@/components/Dock";
import { InspectProvider, personSel, selOf, ticketSel, useInspectTrail, type Inspect } from "@/components/inspect";
import TodayBoard from "@/components/TodayBoard";
import { BotActionsProvider, taskRenderers } from "@/components/BotCards";
import { InteractionLayer } from "@/components/interact";
import { TaskActionsProvider, type TaskActions } from "@/components/menus";
import { BenbotIcon, BenbotPanel, SmartLinkProvider, useBenbot, type ContextItem, type SmartLinkContextValue } from "benbot/react";
import { faviconUrl, linkTitles, openInChrome } from "@/lib/linkClient";
import { BOT_SKILLS } from "@/lib/botSkills";
import { tagMentions } from "@/lib/mentions";
import { DX_GLOSSARY } from "@/lib/dxGlossary";
import { autoGlossFor, autoGlossVersion, requestAutoGloss, subscribeAutoGloss } from "@/lib/autoGloss";
import { AskProvider, ctxItem, type Ask } from "@/components/ask";
import type { TriageResult } from "@/lib/ai";
import { Dot, IconButton, Tile } from "@/components/ui";
import Feedback, { dialog, toast } from "@/components/Feedback";
import { useStore } from "@/lib/useStore";
import * as ops from "@/lib/ops";
import { fmtMin, roomPlan } from "@/lib/capacity";
import GhostTasks from "@/components/GhostTasks";
import { TaskPickerHost } from "@/components/TaskPicker";
import {
  COLORS, LOE, LOE_SIZES, VIEW_COLORS, addDays, allTags, dateLabel, applyFilters, defaultDisplay, dropLabel, groupTasks, initials, inView, migrate, parse, plain, sortTasks, uid,
  type Account, type Display, type Loe, type Person, type Project, type Settings, type State, type Task,
} from "@/lib/model";

const BUILTIN = {
  today: ["Today", CalendarDays], all: ["Tasks", ListTodo],
  tickets: ["Tickets", TicketIcon], accounts: ["Accounts", Building2], people: ["People", Users], tags: ["Tags", Tag], settings: ["Settings", SettingsIcon], analytics: ["Analytics", ChartColumn], rules: ["Rules", ShieldCheck],
  org: ["Org charts", Network], docs: ["Docs", Files],
} as const;
const PAGES = ["tickets", "docs", "accounts", "people", "org", "tags", "settings", "analytics", "rules"];
const LAYOUTS = [["list", "List"], ["day", "Day"], ["week", "Week"], ["month", "Month"]] as const;
type Layout = (typeof LAYOUTS)[number][0];
const DISPLAY_KEY = "tasks-display-v2"; // v2: "all" became the do-order Tasks list
const SETTINGS_KEY = "tasks-settings-v1";
const BOT_KEY = "tasks-bot-open";
const NAV_RAIL_KEY = "tasks-nav-rail";
const LAYOUT_KEY = "tasks-layout";
const RETIRED = ["inbox", "upcoming", "calendar"]; // merged into "all" (Tasks); calendar is now a Tasks layout
const RENAMED: Record<string, string> = { notes: "docs" }; // old view keys in saved links
const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export default function App() {
  const { S, upd, replace, status, history: undoStack } = useStore();
  const [view, setView] = useState("today");
  const [docSel, setDocSel] = useState<string | null>(null); // the doc open in the Docs page's pane
  // Org charts: the org to open first when arriving from an account or person page (else the last one viewed).
  const [orgStart, setOrgStart] = useState<string | null>(null);
  // Secondary tab on Today, projects and initiatives: the task list, or charts for that view. Sticky across those views.
  const [tab, setTab] = useState<"tasks" | "analytics">("tasks");
  // What the right pane inspects, with a back / forward trail (components/inspect.tsx). setSel switches and records it.
  const trail = useInspectTrail((x) => {
    if (!S) return false;
    const { personId, ticketId } = selOf(x);
    return personId ? S.people.some((p) => p.id === personId) : ticketId ? S.tickets.some((t) => t.id === ticketId) : S.tasks.some((t) => t.id === x);
  });
  const { sel, go: setSel } = trail;
  const trailNav = useRef(trail);
  trailNav.current = trail;
  const [q, setQ] = useState("");
  const [displays, setDisplays] = useState<Record<string, Display>>({});
  const [navOpen, setNavOpen] = useState(false);
  // Desktop: the nav can collapse to a rail of icons (⌘\), remembered across reloads.
  const [navRail, setNavRail] = useState(false);
  useEffect(() => { try { setNavRail(localStorage.getItem(NAV_RAIL_KEY) === "1"); } catch {} }, []);
  const toggleRail = () => setNavRail((r) => { try { localStorage.setItem(NAV_RAIL_KEY, r ? "0" : "1"); } catch {} return !r; });
  const [draft, setDraft] = useState("");
  const [qd, setQd] = useState("");
  const [qp, setQp] = useState(4);
  const [ql, setQl] = useState<Loe | "">(""); // plain mode: effort for the next task
  const [today, setToday] = useState("");
  const [layout, setLayoutRaw] = useState<Layout>("list"); // Tasks view: list, or a calendar range
  const [anchor, setAnchor] = useState("");
  const [capture, setCapture] = useState<{ u: string; t: string } | null>(null); // from the Staff Tools bookmarklet
  const [projModal, setProjModal] = useState<string | null>(null); // "new" or the id of the project being edited
  const composer = useRef<HTMLInputElement>(null);
  const [settings, setSettings] = useState<Settings>({ claude: true });
  const [flip, setFlip] = useState(false); // one-off: use the other input mode for the next task only
  const [filing, setFiling] = useState(0); // Claude triage requests in flight
  // Per-task filing state for the row's loading → revealed animation ("filed" clears itself after the reveal).
  const [filingIds, setFilingIds] = useState<Record<string, "filing" | "filed">>({});
  const markFiling = (id: string, st: "filing" | "filed" | null) => setFilingIds((m) => {
    const n = { ...m };
    if (st) n[id] = st; else delete n[id];
    return n;
  });
  const [botOpen, setBotOpen] = useState(false);
  // The inspection pane and benbot share the right side, tabbed or split (components/Dock.tsx).
  const dock = useDock();
  const botBehind = useRef(false); // benbot is open but its tab is behind the inspection pane's
  const showDetail = dock.show;
  useEffect(() => { if (sel) showDetail("detail"); }, [sel, showDetail]); // inspecting something brings its tab forward
  // Chat state lives here (not in the panel) so right-click → Ask can reach it while the panel is closed.
  const bot = useBenbot({ endpoint: "/api/benbot", storageKey: "tasks-benbot", augment: settings.augment });
  const recentEdits = useRef<string[]>([]); // newest first, from undo labels; sent as context at High+
  const latestS = useRef(S);
  latestS.current = S;
  const doUndo = useRef(() => {});
  const doRedo = useRef(() => {});
  doUndo.current = () => {
    const l = undoStack.undo();
    toast(l ? `Undid: ${l}` : "Nothing to undo", { action: l ? { label: "Redo", run: () => doRedo.current() } : undefined, ms: 3000 });
  };
  doRedo.current = () => {
    const l = undoStack.redo();
    toast(l ? `Redid: ${l}` : "Nothing to redo", { action: l ? { label: "Undo", run: () => doUndo.current() } : undefined, ms: 3000 });
  };
  /** Toast with an Undo button, for destructive actions. */
  const undoable = (text: string) => toast(text, { tone: "ok", action: { label: "Undo", run: () => doUndo.current() } });

  // Client-only init: "today", and per-view display prefs (sort/filter/group) from localStorage.
  useEffect(() => {
    try {
      const v2 = localStorage.getItem(DISPLAY_KEY);
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { all, inbox, upcoming, ...rest } = JSON.parse(v2 ?? localStorage.getItem("tasks-display-v1") ?? "{}");
      setDisplays(v2 ? JSON.parse(v2) : rest);
    } catch {}
    try { setSettings((x) => ({ ...x, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}") })); } catch {}
    try { setBotOpen(localStorage.getItem(BOT_KEY) === "1"); } catch {}
    try { const l = localStorage.getItem(LAYOUT_KEY); if (LAYOUTS.some(([k]) => k === l)) setLayoutRaw(l as Layout); } catch {}
    const h = new URLSearchParams(location.hash.slice(1));
    if (h.get("v") === "calendar") setLayoutRaw("week");
    if (h.get("v")) setView(RETIRED.includes(h.get("v")!) ? "all" : RENAMED[h.get("v")!] ?? h.get("v")!);
    if (h.get("d")) setDocSel(h.get("d"));
    if (h.get("t")) setSel(h.get("t"));
    if (h.get("tab") === "analytics") setTab("analytics");
    if (h.get("capture")) {
      try { const c = JSON.parse(h.get("capture")!); if (typeof c?.u === "string") setCapture({ u: c.u.slice(0, 2000), t: String(c.t ?? "").slice(0, 300) }); } catch {}
      setView("accounts");
    }
    const t = addDays(0); setToday(t); setQd(t); setAnchor(t);
    const iv = setInterval(() => setToday(addDays(0)), 60_000);
    return () => clearInterval(iv);
  }, []);
  // Keep the URL in sync so views and tasks are linkable.
  useEffect(() => {
    if (!today) return;
    const tabbed = view === "today" || view.startsWith("p:") || view.startsWith("i:");
    history.replaceState(null, "", "#" + new URLSearchParams({ v: view, ...(tabbed && tab === "analytics" ? { tab } : {}), ...(view === "docs" && docSel ? { d: docSel } : {}), ...(sel ? { t: sel } : {}) }));
  }, [view, sel, today, tab, docSel]);
  // A doc opened from anywhere (Linked docs on a task, ticket, account or person) opens in the Docs page's pane.
  useEffect(() => onOpenDoc((id) => { setDocSel(id); setView("docs"); setNavOpen(false); }), []);
  useEffect(() => { try { localStorage.setItem(DISPLAY_KEY, JSON.stringify(displays)); } catch {} }, [displays]);
  useEffect(() => {
    const l = undoStack.undoLabel;
    if (l && recentEdits.current[0] !== l) recentEdits.current = [l, ...recentEdits.current.filter((x) => x !== l)].slice(0, 10);
  }, [undoStack.undoLabel]);
  const toggleBot = (open?: boolean) => {
    if (open !== false) dock.show("bot");
    // ⌘J with benbot open behind the other tab brings it forward instead of closing it.
    if (open === undefined && botBehind.current) { setTimeout(() => document.querySelector<HTMLTextAreaElement>(".bb-composer textarea")?.focus(), 50); return; }
    setBotOpen((o) => {
    const n = open ?? !o;
    try { localStorage.setItem(BOT_KEY, n ? "1" : "0"); } catch {}
    if (n) setTimeout(() => document.querySelector<HTMLTextAreaElement>(".bb-composer textarea")?.focus(), 50);
    return n;
    });
  };
  const setLayout = (l: Layout) => { setLayoutRaw(l); try { localStorage.setItem(LAYOUT_KEY, l); } catch {} };
  const updSettings = (p: Partial<Settings>) => setSettings((x) => {
    const n = { ...x, ...p };
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(n)); } catch {}
    return n;
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null;
      const typing = /INPUT|SELECT|TEXTAREA/.test(el?.tagName ?? "") || el?.isContentEditable;
      if (dialog.isOpen()) return;
      if (e.key === "q" && !typing) { e.preventDefault(); composer.current?.focus(); }
      if (e.key.toLowerCase() === "j" && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) { e.preventDefault(); toggleBot(); }
      if (e.key === "\\" && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) { e.preventDefault(); toggleRail(); }
      if (e.key === "Escape" && !typing && !document.querySelector(".menu-panel, .ctx-menu")) setSel(null);
      // ⌘[ / ⌘] — back / forward through what the side pane has shown.
      if ((e.key === "[" || e.key === "]") && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && !typing) {
        e.preventDefault();
        if (e.key === "[") trailNav.current.back(); else trailNav.current.forward();
      }
      // ⌘Z / ⇧⌘Z / ⌘Y — app-level undo, unless a text field has focus (it keeps its own native undo).
      const mod = (e.metaKey || e.ctrlKey) && !e.altKey;
      const k = e.key.toLowerCase();
      if (mod && !typing && (k === "z" || k === "y")) {
        e.preventDefault();
        if (k === "y" || e.shiftKey) doRedo.current(); else doUndo.current();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  // Mouse back / forward buttons over the side pane step through its trail (instead of the page's history).
  useEffect(() => {
    const onUp = (e: MouseEvent) => {
      if ((e.button !== 3 && e.button !== 4) || !(e.target as Element | null)?.closest?.(".detail")) return;
      e.preventDefault();
      if (e.button === 3) trailNav.current.back(); else trailNav.current.forward();
    };
    window.addEventListener("mouseup", onUp);
    return () => window.removeEventListener("mouseup", onUp);
  }, []);

  // Smart links (hooks must run before the loading return); openRef.current is set once navigation helpers exist.
  const openRef = useRef<(r: { type: string; id: string }) => void>(() => {});
  // Person ref chips (chat, cards) show the person's photo or initials; read from latestS so the value stays stable.
  const smartLinks = useMemo<SmartLinkContextValue>(() => ({
    titles: linkTitles, favicon: faviconUrl, openExternal: openInChrome, openRef: (r) => openRef.current(r),
    refAvatar: (r) => {
      if (r.type !== "person") return undefined;
      const p = latestS.current?.people.find((x) => x.id === r.id);
      return p && { src: p.avatar, initials: initials(p.name) };
    },
  }), []);
  // Tags benbot chat text for hover cards (always on, like Analyses) and merges in this message's Haiku-learned terms
  // (Settings > Claude > "Auto tooltips & links"), kicking off the lookup the first time each message is shown.
  // autoGlossVer forces a new function identity once terms for an already-shown message arrive (lib/autoGloss.ts).
  const autoGlossVer = useSyncExternalStore(subscribeAutoGloss, autoGlossVersion, () => 0);
  const postMarkdown = useCallback((html: string) => {
    if (!S) return html;
    const text = plain(html);
    if (settings.autoGloss) requestAutoGloss(text);
    const extra = settings.autoGloss ? autoGlossFor(text) : [];
    return tagMentions(html, S, extra.length ? [...DX_GLOSSARY, ...extra] : DX_GLOSSARY);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [S, settings.autoGloss, autoGlossVer]);
  // Every external link in the app (chips, cards, chat, tickets…) opens in a new Chrome tab, whatever window the app is in.
  // Capture phase on window: runs before React and every component handler, so nothing (stopPropagation in a row, the
  // editor, a chip) can let the browser open its own tab. It is the only path; components never see the click.
  // Alt/Shift-click keep the default (editing a link in the editor, selecting text).
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.altKey || e.shiftKey || e.button > 1) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || !/^https?:$/.test(a.protocol) || a.origin === location.origin) return;
      e.preventDefault();
      e.stopPropagation();
      openInChrome(a.href);
    };
    window.addEventListener("click", onClick, true);
    window.addEventListener("auxclick", onClick, true); // middle-click
    return () => { window.removeEventListener("click", onClick, true); window.removeEventListener("auxclick", onClick, true); };
  }, []);
  if (!S || !today) return <div className="loading">{status || "Loading…"}</div>;

  // ---- derived ----
  const d = displays[view] ?? defaultDisplay(view);
  const setD = (p: Partial<Display>) => setDisplays((x) => ({ ...x, [view]: { ...d, ...p } }));
  const resetD = () => setDisplays((x) => { const n = { ...x }; delete n[view]; return n; });

  const base = S.tasks.filter((t) => inView(t, view, today));
  const shown = sortTasks(applyFilters(base, d, q, today), d.sort, d.dir);
  const groups = groupTasks(shown, d.group, S, view, today);
  const count = (v: string) => S.tasks.filter((t) => !t.done && inView(t, v, today)).length;
  const selTask = S.tasks.find((t) => t.id === sel);
  // The right pane also inspects people and tickets (see components/inspect.tsx).
  const { personId: selPersonId, ticketId: selTicketId } = selOf(sel);
  const selPerson = selPersonId ? S.people.find((x) => x.id === selPersonId) : undefined;
  const selTicket = selTicketId ? S.tickets.find((x) => x.id === selTicketId) : undefined;
  const detailOpen = !!(selTask || selPerson || selTicket);
  const dockMode = dock.modeFor(detailOpen && botOpen, (detailOpen ? 1 : 0) + (botOpen ? bot.tabs.length : 0));
  botBehind.current = botOpen && detailOpen && dockMode === "tabbed" && dock.tab !== "bot";
  const inspect: Inspect = {
    task: setSel, person: (id) => setSel(personSel(id)), ticket: (id) => setSel(ticketSel(id)), close: () => setSel(null), selected: sel,
    back: trail.back, forward: trail.forward, canBack: trail.canBack, canForward: trail.canForward,
  };

  const viewProj = view.startsWith("p:") ? S.projects.find((p) => p.id === view.slice(2))
    : view.startsWith("i:") ? S.projects.find((p) => p.initiatives.some((i) => i.id === view.slice(2))) : undefined;
  const viewInit = view.startsWith("i:") ? viewProj?.initiatives.find((i) => i.id === view.slice(2)) : undefined;
  const inProject = !!viewProj;
  const viewAcct = view.startsWith("a:") ? S.accounts.find((x) => x.id === view.slice(2)) : undefined;
  const viewTag = view.startsWith("t:") ? view.slice(2) : undefined;
  const viewPerson = view.startsWith("u:") ? S.people.find((x) => x.id === view.slice(2)) : undefined;
  const updPerson = (id: string, p: Partial<Person>) => upd((s) => ({ ...s, people: s.people.map((x) => (x.id === id ? { ...x, ...p } : x)) }), "Edit person");
  /** Create a person and return their id (used by the task-detail picker). */
  const createPerson = (name: string) => { const id = uid(); upd((s) => ({ ...s, people: [...s.people, { id, name, created: Date.now() }] }), "Add person"); return id; };
  const addPerson = async () => { const name = await ask("New person", "", "Name"); if (name) createPerson(name); };
  const openOrg = (key: string | null) => { setOrgStart(key); go("org"); };
  const newAccount = (name: string, n = S.accounts.length): Account =>
    ({ id: uid(), name, color: COLORS[n % COLORS.length], health: "healthy", notes: "", contacts: [], created: Date.now() });
  const updAccount = (id: string, p: Partial<Account>) => upd((s) => ({ ...s, accounts: s.accounts.map((x) => (x.id === id ? { ...x, ...p } : x)) }), "Edit account");

  // ---- mutations ----
  const setProjects = (fn: (ps: Project[]) => Project[], label = "Edit project") => upd((s) => ({ ...s, projects: fn(s.projects) }), label);
  const patchLabel = (id: string, p: Partial<Task>) => {
    const k = Object.keys(p);
    if ("done" in p) return p.done ? "Complete task" : "Reopen task";
    if (k.length === 1) return ({ title: "Rename task", due: "Change due date", pri: "Change priority", loe: "Change effort", desc: "Edit notes", comments: "Edit comments", tags: "Edit tags", people: "Edit people" } as Record<string, string>)[k[0]] ?? "Edit task";
    return S?.tasks.find((t) => t.id === id) ? "Edit task" : "Edit";
  };
  const patch = (id: string, p: Partial<Task>) => upd((s) => ops.patchTask(s, id, p), patchLabel(id, p));
  const removeTask = (id: string) => {
    const t = S.tasks.find((x) => x.id === id);
    upd((s) => ops.removeTask(s, id), "Delete task");
    undoable(`Deleted “${t?.title ?? "task"}”`);
  };
  const cancelMeeting = (id: string) => {
    const t = S.tasks.find((x) => x.id === id);
    upd((s) => ops.cancelMeeting(s, id), "Cancel meeting");
    undoable(`Removed cancelled meeting “${t?.title ?? "meeting"}”`);
  };
  const addSubtask = (parent: Task, text: string) => {
    const p = parse(text);
    if (!p.title) return;
    const task: Task = {
      id: uid(), title: p.title, desc: "", done: false, due: p.due, pri: p.pri || 4, recur: p.recur, ...(p.loe && { loe: p.loe }),
      projId: parent.projId, initId: parent.initId, accountId: parent.accountId, people: parent.people, tags: p.tags.length ? p.tags : undefined, parentId: parent.id, created: Date.now(), origin: "manual",
    };
    upd((s) => ({ ...s, tasks: [...s.tasks, task] }), "Add subtask");
  };
  const addDxTask = (t: NewDxTask) => upd((s) => ({
    ...s, tasks: [...s.tasks, {
      id: uid(), title: t.title, desc: t.desc ?? "", done: false, due: null, pri: 3, projId: null, initId: null,
      accountId: t.accountId, tags: ["dx"], created: Date.now(), origin: "manual",
    }],
  }), "Add task");
  const toggle = (t: Task) => patch(t.id, { done: !t.done });
  /**
   * After adding a task: does its day still fit (lib/capacity.ts)? If not, a toast offers the fix in one undoable step:
   * move lower-priority to-dos to days with room, or move this task to the nearest day with room. `flexible`: nobody picked the date.
   */
  const checkRoom = (id: string, flexible = false) => setTimeout(() => {
    const s = latestS.current, t = s?.tasks.find((x) => x.id === id);
    if (!s || !t || t.done || t.parentId || t.meeting || !t.loe) return;
    const p = roomPlan(s, { date: t.due ?? today, minutes: 0, pri: t.pri, exclude: t.id, flexible });
    if (p.kind === "fits") return;
    const day = dateLabel(p.date), head = `${day} is over capacity by ${fmtMin(p.over)} with “${t.title}”.`;
    if (p.kind === "make-room") {
      const moves = p.moves;
      toast(`${head} Make room by moving ${moves.map((m) => `“${m.task.title}” to ${dateLabel(m.to)}`).join(", ")}?`, {
        ms: 15_000, action: { label: "Make room", run: () => {
          upd((x) => ({ ...x, tasks: x.tasks.map((k) => { const m = moves.find((y) => y.task.id === k.id); return m && !k.done ? { ...k, due: m.to } : k; }) }), "Make room");
          undoable(`Moved ${moves.length} task${moves.length > 1 ? "s" : ""} to make room on ${day}`);
        } },
      });
    } else if (p.kind === "move-it") {
      toast(`${head} ${dateLabel(p.to)} is the nearest workday with room.`, { ms: 15_000, action: { label: `Move to ${dateLabel(p.to)}`, run: () => patch(id, { due: p.to }) } });
    } else toast(`${head} No workday in the next four weeks has room for it.`, { tone: "bad", ms: 10_000 });
  }, 60);
  const go = (v: string) => { setView(v); setNavOpen(false); setQd(v === "today" ? today : ""); if (v !== "org") setOrgStart(null); };
  const addAccount = async () => { const name = await ask("New account", "", "Account name"); if (!name) return; const acc = newAccount(name); upd((s) => ({ ...s, accounts: [...s.accounts, acc] }), "Add account"); go("a:" + acc.id); };
  const ask = (title: string, value = "", placeholder?: string) => dialog.prompt(title, { value, placeholder, okLabel: value ? "Save" : "Create" });

  const addInitiative = (projId: string, name: string, id = uid()) =>
    setProjects((ps) => ps.map((p) => (p.id === projId ? { ...p, initiatives: [...p.initiatives, { id, name }] } : p)), "Add initiative");

  const a: SidebarActions = {
    addProject: () => setProjModal("new"),
    editProject: (id) => setProjModal(id),
    addInit: async (projId) => { const name = await ask("New initiative", "", "Initiative name"); if (name) { const id = uid(); addInitiative(projId, name, id); go("i:" + id); } },
    renameInit: async (projId, id) => {
      const i = S.projects.find((p) => p.id === projId)!.initiatives.find((x) => x.id === id)!;
      const name = await ask("Rename initiative", i.name);
      if (name && name !== i.name) setProjects((ps) => ps.map((p) => (p.id === projId ? { ...p, initiatives: p.initiatives.map((x) => (x.id === id ? { ...x, name } : x)) } : p)), "Rename initiative");
    },
    deleteInit: async (projId, id) => {
      const i = S.projects.find((p) => p.id === projId)?.initiatives.find((x) => x.id === id);
      if (!await dialog.confirm(`Delete “${i?.name ?? "this initiative"}”?`, { body: "Its tasks stay in the project.", okLabel: "Delete initiative", danger: true })) return;
      upd((s) => ops.deleteInitiative(s, projId, id), "Delete initiative");
      undoable(`Deleted initiative “${i?.name ?? ""}”`);
      if (view === "i:" + id) go("p:" + projId);
    },
  };
  const backup = {
    exportData: () => {
      const el = document.createElement("a");
      el.href = URL.createObjectURL(new Blob([JSON.stringify(S, null, 2)], { type: "application/json" }));
      el.download = `tasks-${today}.json`;
      el.click();
      toast(`Exported ${S.tasks.length} tasks`, { tone: "ok" });
    },
    importData: async (f?: File) => {
      if (!f) return;
      let data: State;
      try { data = migrate(JSON.parse(await f.text())); } catch { return void dialog.alert("Couldn't import that file", "It isn't a valid Tasks export."); }
      if (!await dialog.confirm("Replace all data?", { body: `This replaces everything with the ${data.tasks.length} tasks in “${f.name}”. You can undo this.`, okLabel: "Replace", danger: true })) return;
      replace(data); setSel(null); go("today");
      undoable(`Imported ${data.tasks.length} tasks`);
    },
  };

  // ---- project modal (create / edit / delete) ----
  const editing = projModal && projModal !== "new" ? S.projects.find((p) => p.id === projModal) : undefined;
  const saveProject = (f: ProjectFields) => {
    if (editing) setProjects((ps) => ps.map((x) => (x.id === editing.id ? { ...x, ...f } : x)), "Edit project");
    else { const id = uid(); setProjects((ps) => [...ps, { id, initiatives: [], ...f }], "Add project"); go("p:" + id); }
    setProjModal(null);
  };
  /** Deleting a project removes it and its initiatives; its tasks stay, unassigned (see ops.deleteProject). */
  const deleteProject = (p: Project) => {
    upd((s) => ops.deleteProject(s, p.id), "Delete project");
    undoable(`Deleted project “${p.name}”`);
    if (viewProj?.id === p.id) go("all");
    setProjModal(null);
  };

  const claudeOn = settings.claude !== flip;

  function add(e: FormEvent) {
    e.preventDefault();
    const text = draft.trim();
    const p = parse(text);
    if (!p.title) return;
    const useClaude = claudeOn;
    let projects = S!.projects;
    // Project: "#name" (created if new) → else the current view's project.
    let proj = p.proj ? projects.find((x) => eq(x.name, p.proj!)) : viewProj;
    if (p.proj && !proj) {
      proj = { id: uid(), name: p.proj, color: COLORS[projects.length % COLORS.length], initiatives: [] };
      projects = [...projects, proj];
    }
    // Initiative: "/name" within that project (created if new) → else the current initiative view.
    let initId: string | null = !p.proj && viewInit ? viewInit.id : null;
    if (p.init && proj) {
      const found = proj.initiatives.find((i) => eq(i.name, p.init!));
      initId = found?.id ?? uid();
      if (!found) {
        const np: Project = { ...proj, initiatives: [...proj.initiatives, { id: initId, name: p.init }] };
        projects = projects.map((x) => (x.id === np.id ? np : x));
      }
    }
    // Account: "@name" (created if new) → else the current account view. Tags: "+tag" plus the current tag view.
    let accounts = S!.accounts;
    // The project's default account applies when no account was typed or implied by the view; its default tags are always added.
    const projAcct = !p.acct && !viewAcct && proj?.accountId ? accounts.find((x) => x.id === proj!.accountId) : undefined;
    let acct = p.acct ? accounts.find((x) => eq(x.name, p.acct!)) : viewAcct ?? projAcct;
    if (p.acct && !acct) { acct = newAccount(p.acct, accounts.length); accounts = [...accounts, acct]; }
    const tags = [...new Set([...p.tags, ...(viewTag ? [viewTag] : []), ...(proj?.tags ?? [])])];
    // In Claude mode the date/priority pickers are hidden, so only typed tokens count as explicit.
    const due = p.due || (useClaude ? null : qd || (calMode ? anchor : null));
    const task: Task = {
      id: uid(), title: p.title, desc: "", done: false, due, pri: p.pri || (useClaude ? 4 : qp),
      ...((p.loe || (!useClaude && ql)) && { loe: (p.loe || ql) as Loe }),
      projId: proj?.id ?? null, initId, recur: p.recur, accountId: acct?.id ?? null, tags: tags.length ? tags : undefined,
      people: viewPerson ? [viewPerson.id] : undefined, created: Date.now(), origin: useClaude ? "claude" : "manual",
    };
    upd((s) => ({ ...s, projects, accounts, tasks: [...s.tasks, task] }), "Add task");
    setDraft(""); setQp(4); setQl(""); setFlip(false); composer.current?.focus();
    if (!useClaude) checkRoom(task.id);
    if (useClaude) fileWithClaude(text, task, { due: !!p.due, pri: !!p.pri, proj: !!p.proj, init: !!p.init, acct: !!p.acct || !!projAcct, loe: !!p.loe });
  }

  /** Ask Claude to fill in the fields the user didn't type, then patch any field the user hasn't touched since. */
  async function fileWithClaude(text: string, t0: Task, explicit: Record<"due" | "pri" | "proj" | "init" | "acct" | "loe", boolean>) {
    setFiling((n) => n + 1);
    markFiling(t0.id, "filing");
    const tid = toast(`Claude is filing “${t0.title}”…`, { ms: 60_000 });
    try {
      const r = await fetch("/api/ai", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "triage", text, today,
          hint: { taskId: t0.id, projId: t0.projId, initId: t0.initId, accountId: t0.accountId, personId: viewPerson?.id ?? null, tag: viewTag ?? null },
        }),
      });
      const c = await r.json() as TriageResult & { error?: string };
      if (!r.ok) throw new Error(c.error || "Claude couldn't file this task");
      const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
      // Plan the patch against a given state: only fields the user hasn't changed since adding (and didn't type explicitly).
      const plan = (s: State) => {
        const cur = s.tasks.find((x) => x.id === t0.id);
        if (!cur) return null;
        const p: Partial<Task> = {};
        const set = <K extends keyof Task>(k: K, v: Task[K], ok = true) => { if (ok && same(cur[k], t0[k]) && !same(v, cur[k])) p[k] = v; };
        set("title", c.title);
        set("desc", c.desc, !!c.desc);
        // Undated tasks are dated today by the server on save; that isn't the user picking a date, so Claude's pick still applies.
        if (!explicit.due && c.due && c.due !== cur.due && (same(cur.due, t0.due) || (!t0.due && cur.due === today))) p.due = c.due;
        set("pri", c.pri, !explicit.pri);
        set("loe", c.loe ?? undefined, !explicit.loe && !!c.loe);
        // Project + initiative move together; an explicit #project keeps Claude to initiatives inside it.
        if (!explicit.proj && !explicit.init) { set("projId", c.projId); set("initId", c.initId); }
        else if (!explicit.init && c.projId === cur.projId) set("initId", c.initId);
        set("accountId", c.accountId, !explicit.acct);
        const tags = [...new Set([...(t0.tags ?? []), ...c.tags])];
        set("tags", tags.length ? tags : undefined);
        const people = [...new Set([...(t0.people ?? []), ...c.people])];
        set("people", people.length ? people : undefined);
        return { p, n: { ...cur, ...p } };
      };
      upd((s) => { const r = plan(s); return r && Object.keys(r.p).length ? ops.patchTask(s, t0.id, r.p) : s; }, "Claude filing");
      markFiling(t0.id, "filed");
      checkRoom(t0.id, !explicit.due && !c.due); // once Claude has sized and dated it
      setTimeout(() => markFiling(t0.id, null), 1800);
      const s = latestS.current!, n = plan(s)?.n ?? { ...t0, ...c };
      const proj = s.projects.find((x) => x.id === n.projId), init = proj?.initiatives.find((i) => i.id === n.initId);
      const summary = [
        proj ? proj.name + (init ? ` › ${init.name}` : "") : "No project", `P${n.pri}`, n.loe ? LOE[n.loe].label : "", n.due ? dateLabel(n.due) : "",
        s.accounts.find((x) => x.id === n.accountId)?.name ?? "",
        ...(n.people ?? []).map((id) => s.people.find((x) => x.id === id)?.name ?? ""),
        ...(n.tags ?? []).map((g) => "#" + g),
      ].filter(Boolean).join(" · ");
      toast(`Filed “${c.title}” → ${summary}`, { id: tid, tone: "ok", ms: 8000, action: { label: "Undo", run: () => doUndo.current() } });
    } catch (e) {
      markFiling(t0.id, null);
      toast(`${(e as Error).message} — added “${t0.title}” as typed.`, { id: tid, tone: "bad", ms: 12_000 });
    } finally {
      setFiling((n) => n - 1);
    }
  }

  // ---- page header ----
  const builtin = BUILTIN[view as keyof typeof BUILTIN];
  const HeadIcon = builtin?.[1];
  const filtersOn = !!q || d.pri.length > 0 || d.due !== "any" || !!d.tags?.length;
  const viewColor = VIEW_COLORS[view] ?? viewProj?.color ?? viewAcct?.color ?? (viewTag ? "#9f8fef" : viewPerson ? "#e774bb" : "#579dff");
  const HeaderIcon = HeadIcon ?? (viewInit ? Target : viewProj?.icon ? PROJECT_ICON_MAP[viewProj.icon] : viewAcct ? Building2 : viewTag ? Tag : viewPerson ? UserRound : FolderClosed);
  const page = PAGES.includes(view) ? view : null;
  const tabbed = view === "today" || !!viewProj;
  const charts = tabbed && tab === "analytics"; // showing the Analytics tab instead of the list
  const composerOn = !page && !charts;
  const calMode: CalMode | null = view === "all" && layout !== "list" ? layout : null;
  const pageTitle = builtin?.[0] ?? viewInit?.name ?? viewProj?.name ?? viewAcct?.name ?? (viewTag ? "#" + viewTag : viewPerson?.name ?? "Tasks");

  // ---- benbot: what the user is looking at, and the task cards it can render ----
  // Items carry refs; the server resolves them at the chosen strength (lib/benbotContext.ts, lib/augment.ts).
  const augment = settings.augment ?? "medium";
  const filters = Object.fromEntries(Object.entries({
    search: q || undefined, priority: d.pri.length ? d.pri : undefined, due: d.due !== "any" ? d.due : undefined,
    tags: d.tags?.length ? d.tags : undefined, layout: calMode ?? undefined,
  }).filter(([, v]) => v !== undefined));
  const botContext: ContextItem[] = [
    { id: "view:" + view, kind: "Page", label: pageTitle, ref: { type: "view", id: view, ids: page ? [] : shown.filter((t) => !t.done).slice(0, 50).map((t) => t.id) } },
    ...(viewInit && viewProj ? [ctxItem.initiative(viewProj, viewInit.id)] : viewProj ? [ctxItem.project(viewProj)] : []),
    ...(viewAcct ? [ctxItem.account(viewAcct)] : []), ...(viewPerson ? [ctxItem.person(viewPerson)] : []), ...(viewTag ? [ctxItem.tag(viewTag)] : []),
    ...(selTask ? [ctxItem.task(selTask)] : []),
    ...(augment !== "low" ? [{
      id: "ambient", kind: "Now", label: "Time & filters",
      ref: { type: "ambient", text: JSON.stringify({
        now: new Date().toLocaleString(undefined, { weekday: "short", year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }),
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone, filters, recent: recentEdits.current,
      }) },
    }] : []),
  ];
  /**
   * Ask benbot. A preset question sends now; otherwise the item is attached and the composer focused. `fresh` (right-click
   * menus) starts a new chat first; a chat that's still answering keeps going in the background (benbot runs several at once).
   */
  const askBot: Ask = (item, prompt, { fresh = false, skill } = {}) => {
    toggleBot(true);
    const pinned = { ...item, pinned: true };
    if (fresh) {
      bot.newChat();
      if (prompt) { bot.clearStaged(); bot.send(prompt, { context: [pinned, ...botContext.filter((c) => c.id !== item.id)], skill }); }
      else bot.stage({ context: [item], replace: true });
      return;
    }
    if (prompt && !bot.busy) {
      const staged = (bot.staged?.context ?? []).filter((c) => c.id !== item.id);
      bot.send(prompt, { context: [pinned, ...staged, ...botContext.filter((c) => c.id !== item.id && !staged.some((x) => x.id === c.id))] });
      bot.clearStaged();
    } else bot.stage({ context: [item], text: prompt });
  };
  // Smart links everywhere (sidebar, descriptions, comments): fetched titles, favicons, and ref: links that open app items.
  openRef.current = ({ type, id }) => {
    if (type === "task") setSel(id);
    else if (type === "person") inspect.person(id);
    else if (type === "ticket") inspect.ticket(id);
    else if (type === "project") go("p:" + id);
    else if (type === "initiative") go("i:" + id);
    else if (type === "account") go("a:" + id);
  };
  const botActions = { S, today, selected: sel, open: setSel, toggle, upd };
  const reparent = (id: string, parentId: string | null) =>
    upd((s) => ops.reparentTask(s, id, parentId), parentId ? `Make subtask of “${S.tasks.find((x) => x.id === parentId)?.title ?? "task"}”` : "Make top-level task");
  const taskActions: TaskActions = { S, open: setSel, patch, remove: removeTask, cancelMeeting, addSubtask, reparent, filing: filingIds };
  const deleteAccount = (x: Account) => { upd((s) => ops.deleteAccount(s, x.id), "Delete account"); undoable(`Deleted account “${x.name}”`); };

  return (
    <SmartLinkProvider value={smartLinks}>
    <AskProvider value={askBot}><InteractionLayer><TaskActionsProvider value={taskActions}><InspectProvider value={inspect}>
    <div className={`app ${navRail ? "nav-rail" : ""} ${detailOpen ? "has-detail" : ""} ${botOpen ? "has-bot" : ""} ${dockMode === "tabbed" ? "dock-tabbed" : dockMode === "split" && dock.order[0] === "bot" ? "dock-swap" : ""} ${calMode || charts || view === "analytics" || view === "tags" || view === "accounts" || view === "people" || view === "org" || view === "tickets" || view === "docs" || view === "rules" ? "wide" : ""}`} style={{ "--view": viewColor } as CSSProperties}>
      <Sidebar S={S} view={view} go={go} count={count} status={status} open={navOpen} a={a} collapsed={navRail && !navOpen} toggleCollapsed={toggleRail} />
      {navOpen && <div className="scrim" onClick={() => setNavOpen(false)} />}

      <main className="main">
        <div className="main-inner" key={view}>
          <header className="page-head">
            <IconButton label="Open navigation" className="nav-toggle" onClick={() => setNavOpen(true)}><PanelLeft size={18} /></IconButton>
            <div className="page-title">
              {viewInit && viewProj && (
                <button type="button" className="crumb-link" onClick={() => go("p:" + viewProj.id)}>
                  <Dot color={viewProj.color} />{viewProj.name}<ChevronRight size={14} />
                </button>
              )}
              <h1>
                <Tile color={viewColor} size={34}><HeaderIcon size={18} strokeWidth={2.25} /></Tile>
                {pageTitle}
                {viewProj && !viewInit && <IconButton label="Edit project" className="head-edit" onClick={() => setProjModal(viewProj.id)}><Pencil size={15} /></IconButton>}
              </h1>
              {viewProj && !viewInit && viewProj.desc && <span className="page-sub">{viewProj.desc}</span>}
              {viewAcct && <span className="page-sub">{[viewAcct.tier, viewAcct.contacts.length ? `${viewAcct.contacts.length} contacts` : ""].filter(Boolean).join(" · ") || "Account"}</span>}
              {viewTag && (
                <button type="button" className="crumb-link" onClick={() => go("tags")}><Tag size={14} />Tags<ChevronRight size={14} /></button>
              )}
              {viewPerson && (
                <button type="button" className="crumb-link" onClick={() => go("people")}><Users size={14} />People<ChevronRight size={14} /></button>
              )}
              {viewPerson && <span className="page-sub">{[viewPerson.role, viewPerson.company ?? S.accounts.find((x) => x.id === viewPerson.accountId)?.name, viewPerson.email].filter(Boolean).join(" · ") || "Person"}</span>}
              {view === "today" && <span className="page-sub">{new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}</span>}
            </div>
            <div className="page-actions">
              {(viewAcct || (viewPerson && orgKeyOf(S, viewPerson))) && (
                <button type="button" className="tbtn" onClick={() => openOrg(viewAcct ? "a:" + viewAcct.id : orgKeyOf(S, viewPerson!))}><Network size={14} />Org chart</button>
              )}
              <SyncButton />
            </div>
          </header>
          {tabbed && (
            <div className="view-tabs" role="tablist" aria-label="View">
              {([["tasks", "Tasks", ListChecks], ["analytics", "Analytics", ChartColumn]] as const).map(([k, l, Icon]) => (
                <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? "is-on" : ""} onClick={() => setTab(k)}>
                  <Icon size={14} />{l}
                </button>
              ))}
            </div>
          )}

          {viewPerson && <PersonPanel p={viewPerson} S={S} update={(p) => updPerson(viewPerson.id, p)} />}
          {viewPerson && <LinkedDocs S={S} upd={upd} type="person" id={viewPerson.id} limit={5} className="page-notes" />}
          {viewPerson && <h2 className="section-title">Tasks</h2>}
          {viewAcct && <AccountPanel acct={viewAcct} S={S} update={(p) => updAccount(viewAcct.id, p)} openProject={(id) => go("p:" + id)}
            linkProject={(pid, aid) => setProjects((ps) => ps.map((x) => (x.id === pid ? { ...x, accountId: aid } : x)), aid ? "Link project" : "Unlink project")}
            remove={() => { upd((s) => ops.deleteAccount(s, viewAcct.id), "Delete account"); undoable(`Deleted account “${viewAcct.name}”`); go("accounts"); }} />}
          {viewAcct && <DxPanel key={viewAcct.id} acct={viewAcct} update={(p) => updAccount(viewAcct.id, p)} addTask={addDxTask} />}
          {viewAcct && <LinkedDocs S={S} upd={upd} type="account" id={viewAcct.id} limit={5} className="page-notes" />}
          {viewAcct && <h2 className="section-title">Tasks</h2>}
          {view === "today" && !charts && <RulesStrip S={S} today={today} go={go} open={setSel} />}
          {view === "today" && !charts && <TodayBoard S={S} today={today} claude={settings.claude} open={setSel} />}
          {!page && !charts && <Toolbar d={d} set={setD} q={q} setQ={setQ} inProject={inProject} reset={resetD} tags={allTags(S)} calendar={!!calMode}>
            {view === "all" && (
              <div className="seg layout-seg" role="tablist" aria-label="Layout">
                {LAYOUTS.map(([k, l]) => (
                  <button key={k} type="button" role="tab" aria-selected={layout === k} className={layout === k ? "is-on" : ""} onClick={() => setLayout(k)}>{l}</button>
                ))}
              </div>
            )}
          </Toolbar>}

          {composerOn && <><form className={`composer ${claudeOn ? "is-claude" : ""}`} onSubmit={add}>
            {claudeOn ? <Sparkles size={18} className="composer-plus" /> : <Plus size={18} className="composer-plus" />}
            <input ref={composer} value={draft} onChange={(e) => setDraft(e.target.value)} autoComplete="off"
              aria-label={claudeOn ? "New task for Claude to file" : "New task"}
              placeholder={claudeOn ? "Tell Claude about a task — it picks the project, priority, due date and tags…"
                : `Add a task${viewInit ? ` to ${viewInit.name}` : viewProj ? ` to ${viewProj.name}` : viewAcct ? ` for ${viewAcct.name}` : viewPerson ? ` with ${viewPerson.name}` : ""}…`} />
            {!claudeOn && <>
              <input type="date" value={calMode ? qd || anchor : qd} onChange={(e) => setQd(e.target.value)} aria-label="Due date" className="composer-date" />
              <select value={qp} onChange={(e) => setQp(+e.target.value)} aria-label="Priority" className={`composer-pri pri-${qp}`}>
                {[4, 3, 2, 1].map((p) => <option key={p} value={p}>P{p}</option>)}
              </select>
              <select value={ql} onChange={(e) => setQl(e.target.value as Loe | "")} aria-label="Effort" className="composer-loe" data-tip="Effort (or type ~m, ~2h)">
                <option value="">Size</option>
                {LOE_SIZES.map((l) => <option key={l} value={l}>{LOE[l].label} · {LOE[l].range.replace(/;.*/, "")}</option>)}
              </select>
            </>}
            <button type="button" className={`composer-mode ${claudeOn ? "is-on" : ""}`} aria-pressed={claudeOn}
              data-tip={settings.claude ? (flip ? "Back to Claude for this task" : "Add this one task without Claude") : (flip ? "Back to plain add" : "Let Claude file this one task")}
              onClick={() => { setFlip((f) => !f); composer.current?.focus(); }}>
              {claudeOn ? <><Sparkles size={14} />Claude</> : <><Plus size={14} />Plain</>}
            </button>
            <button className="btn-primary" disabled={!draft.trim()} data-tip={claudeOn ? "Add, then let Claude file it" : "Add task"} data-tip-kbd="↵">Add</button>
          </form>
          {filing > 0 ? <p className="composer-hint composer-note" role="status">
              <Sparkles size={12} className="pulse" />Claude is filing {filing > 1 ? `${filing} tasks` : "your task"}…
            </p>
            : claudeOn ? <p className="composer-hint">
              Claude files and sizes it for you · typed <kbd>p1</kbd> <kbd>~m</kbd> <kbd>#project</kbd> <kbd>@account</kbd> <kbd>+tag</kbd> <kbd>fri</kbd> still win · {flip ? "this task only" : "toggle Claude off for one task"}
            </p>
            : <p className="composer-hint">
              Type <kbd>tomorrow</kbd> <kbd>fri</kbd> <kbd>p1</kbd> <kbd>~m</kbd> <kbd>#project</kbd> <kbd>/initiative</kbd> <kbd>@account</kbd> <kbd>+tag</kbd> <kbd>every mon</kbd> · <kbd>q</kbd> to focus
            </p>}
          </>}
          {((view === "today" && !charts) || (view === "all" && !calMode)) && <GhostTasks S={S} today={today} upd={upd} open={setSel} undoable={undoable} />}
          {view === "today" && !charts && <NoteQuestions S={S} compact />}
          {charts ? (
            <ScopeAnalytics S={S} today={today} openInitiative={(id) => go("i:" + id)}
              scope={view === "today" || !viewProj ? { kind: "today" } : viewInit ? { kind: "initiative", projId: viewProj.id, initId: viewInit.id } : { kind: "project", projId: viewProj.id }} />
          ) : calMode ? (
            <Calendar S={{ ...S, tasks: applyFilters(S.tasks, d, q, today) }} plan={S} today={today} mode={calMode} setMode={setLayout} anchor={anchor || today} setAnchor={setAnchor}
              selected={sel} onOpen={setSel} onToggle={toggle} onMove={(id, date) => patch(id, { due: date })} />
          ) : view === "tickets" ? (
            <TicketsPage S={S} />
          ) : view === "docs" ? (
            <DocsPage S={S} upd={upd} sel={docSel} setSel={setDocSel} openAccount={(id) => go("a:" + id)} />
          ) : view === "rules" ? (
            <RulesPage S={S} upd={upd} open={setSel} />
          ) : view === "analytics" ? (
            <Analytics S={S} openAccount={(id) => go("a:" + id)} />
          ) : view === "accounts" ? (
            <AccountsOverview S={S} open={(id) => go("a:" + id)} add={addAccount} update={updAccount} remove={deleteAccount} />
          ) : view === "org" ? (
            <OrgChart S={S} initial={orgStart} openAccount={(id) => go("a:" + id)}
              setManager={(id, m) => upd((s) => ops.setManager(s, id, m), m ? "Set manager" : "Clear manager")}
              addPerson={(org, name, managerId) => {
                const id = uid();
                upd((s) => ({ ...s, people: [...s.people, { id, name, created: Date.now(), company: org.name, ...(org.account && { accountId: org.account.id }), ...(managerId && { managerId }) }] }), "Add person");
                return id;
              }} />
          ) : view === "tags" ? (
            <TagsManager S={S} open={(g) => go("t:" + g)}
              rename={(from, to) => { upd((s) => ops.renameTag(s, from, to), "Rename tag"); undoable(`Renamed #${from} → #${to}`); }}
              remove={(g) => { upd((s) => ops.deleteTag(s, g), "Delete tag"); undoable(`Deleted #${g}`); }} />
          ) : view === "settings" ? (
            <SettingsPage S={S} settings={settings} setSettings={updSettings} {...backup}
              setDayHours={(h) => upd((s) => ({ ...s, prefs: { ...s.prefs, dayHours: h } }), "Change workday hours")} />
          ) : view === "people" ? (
            <PeopleManager S={S} add={addPerson} open={(id) => go("u:" + id)} update={updPerson} remove={(id) => { const p = S.people.find((x) => x.id === id); upd((s) => ops.deletePerson(s, id), "Delete person"); undoable(`Deleted ${p?.name ?? "person"}`); }} />
          ) : shown.length ? (
            <TaskList groups={groups} S={S} today={today} selected={sel} onOpen={setSel} onToggle={toggle}
              hideProject={inProject || d.group === "project"} hideInit={d.group === "project" || !!viewInit} hideAcct={!!viewAcct || d.group === "account"}
              rowSort={d.group === "none" ? d.sort : undefined} dragGroups={() => groupTasks(shown, d.group, S, view, today, true)}
              onMove={(t, p) => { patch(t.id, p); undoable(`Moved “${t.title.length > 40 ? t.title.slice(0, 39) + "…" : t.title}” to ${dropLabel(p, S)}`); }} />
          ) : (
            <div className="empty">
              <Tile color={viewColor} size={52}>{filtersOn ? <SearchX size={24} /> : <Sparkles size={24} />}</Tile>
              <p>{filtersOn ? "No tasks match these filters." : view === "today" ? "You're all clear for today." : "Nothing here yet."}</p>
              {filtersOn && <button type="button" className="tbtn" onClick={() => { setQ(""); setD({ pri: [], due: "any", tags: [] }); }}>Clear filters</button>}
            </div>
          )}
        </div>
      </main>

      <Dock dock={dock} panes={[
        { id: "detail", open: detailOpen, close: () => setSel(null),
          label: selTask?.title || selPerson?.name || selTicket?.title || "Details",
          icon: selPerson ? <UserRound size={14} /> : selTicket ? <TicketIcon size={14} /> : <ListTodo size={14} />,
          node: detailOpen && (
            selTask ? (
              <TaskDetail task={selTask} S={S} patch={patch} addInitiative={addInitiative} open={setSel}
                addSubtask={(text) => addSubtask(selTask, text)} remove={removeTask} createPerson={createPerson} upd={upd}
                onClose={() => setSel(null)} autoGloss={!!settings.autoGloss} />
            ) : selPerson ? (
              <PersonDetail p={selPerson} S={S} patch={patch} upd={upd} update={(p) => updPerson(selPerson.id, p)} openPage={() => { go("u:" + selPerson.id); }}
                remove={() => { const name = selPerson.name; setSel(null); upd((s) => ops.deletePerson(s, selPerson.id), "Delete person"); undoable(`Deleted ${name}`); }} />
            ) : selTicket ? <TicketDetail x={selTicket} S={S} upd={upd} patch={patch} autoGloss={!!settings.autoGloss} /> : null
          ) },
        { id: "bot", open: botOpen, close: () => toggleBot(false), label: bot.title || "benbot", icon: <BenbotIcon size={16} />,
          // One tab per open chat; closing the last one closes benbot.
          tabs: bot.tabs.map((t) => ({
            key: t.key, label: t.title, active: t.key === bot.tabKey, busy: t.running, dot: t.unread && t.key !== bot.tabKey,
            tip: t.waiting ? `${t.title} — needs your approval` : t.running ? `${t.title} — answering` : t.title,
            select: () => { void bot.openChat(t.key); setTimeout(() => document.querySelector<HTMLTextAreaElement>(".bb-composer textarea")?.focus(), 50); },
            close: () => { if (bot.tabs.length === 1) toggleBot(false); else void bot.closeTab(t.key); },
          })),
          add: { label: "New chat", run: () => { bot.newChat(); setTimeout(() => document.querySelector<HTMLTextAreaElement>(".bb-composer textarea")?.focus(), 50); } },
          node: botOpen && (
            <BotActionsProvider value={botActions}>
            <BenbotPanel bot={bot} storageKey="tasks-benbot" onClose={() => toggleBot(false)} context={botContext} renderers={taskRenderers} skills={BOT_SKILLS}
              linkTitles={linkTitles} favicon={faviconUrl} onOpenRef={smartLinks.openRef} openExternal={openInChrome} refAvatar={smartLinks.refAvatar}
              postMarkdown={postMarkdown}
              toolLabels={(name, input) => {
                const t = name.replace(/^mcp__tasks__/, "");
                if (t === name) return null;
                const title = typeof input.task_id === "string" ? S.tasks.find((x) => x.id === input.task_id)?.title : undefined;
                const labels: Record<string, string> = {
                  list_tasks: "Looked at tasks", get_task: "Opened task", create_task: "Created task", quick_add: "Added task", update_task: "Updated task",
                  update_tasks: "Updated tasks", delete_tasks: "Deleted tasks",
                  complete_task: "Completed task", delete_task: "Deleted task", add_comment: "Commented", list_projects: "Looked at projects",
                  list_accounts: "Looked at accounts", get_account: "Opened account", get_analytics: "Pulled analytics", list_calendar_events: "Checked calendar",
                  get_capacity: "Checked capacity", size_tasks: "Sized tasks", set_day_capacity: "Set workday hours",
                };
                return labels[t] ? { label: labels[t], detail: title ?? (typeof input.title === "string" ? input.title : typeof input.account === "string" ? input.account : undefined), kind: /^(list|get)/.test(t) ? "context" : "action", favicon: "app" } : null;
              }}
              suggestions={view === "today" ? ["What should I focus on today?", "Does today fit my capacity?", "Which accounts need attention?"]
                : selTask ? ["Break this task into subtasks", "Draft a follow-up note for this", "When should I do this?"]
                  : ["What's on this page?", "Add a task for me", "Show my P1s"]} />
            </BotActionsProvider>
        ) },
      ]} />
      {!botOpen && (
        <button type="button" className="bot-fab" onClick={() => toggleBot(true)} data-tip="Ask benbot (⌘J)" aria-label="Open benbot"><BenbotIcon size={44} variant="tile" /></button>
      )}
      <div className={`undo-fab ${undoStack.canUndo || undoStack.canRedo ? "" : "is-idle"}`} role="toolbar" aria-label="History">
        <button type="button" onClick={() => doUndo.current()} disabled={!undoStack.canUndo}
          data-tip={undoStack.canUndo ? `Undo ${undoStack.undoLabel} (⌘Z)` : "Nothing to undo"} aria-label="Undo"><Undo2 size={16} /></button>
        <span className="undo-sep" />
        <button type="button" onClick={() => doRedo.current()} disabled={!undoStack.canRedo}
          data-tip={undoStack.canRedo ? `Redo ${undoStack.redoLabel} (⇧⌘Z)` : "Nothing to redo"} aria-label="Redo"><Redo2 size={16} /></button>
      </div>
      <Feedback />
      <TaskPickerHost />
      {projModal && (projModal === "new" || editing) && (
        <ProjectModal key={projModal} S={S} project={editing} save={saveProject} close={() => setProjModal(null)}
          remove={editing ? () => deleteProject(editing) : undefined} />
      )}
      {capture && <DxCapture S={S} data={capture} close={() => setCapture(null)} addTask={addDxTask}
        updAccount={updAccount} openAccount={(id) => go("a:" + id)} />}
    </div>
    </InspectProvider></TaskActionsProvider></InteractionLayer></AskProvider>
    </SmartLinkProvider>
  );
}
