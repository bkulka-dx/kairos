"use client";
// The Docs page. Two tabs:
//   - Library: every doc (lib/docs.ts): Confluence notes mirrored from the 📓 Notes space, and documents added by link (Confluence
//     pages, Google Docs, Slides and Sheets, Slack canvases and files). Search, filter by type or note kind, add by link. Clicking a
//     doc opens it in the doc pane in place of the list (components/DocPane.tsx); Back or Esc returns to the list. Right-click a
//     doc for Ask benbot ›.
//   - Synced: docs whose source document is pushed to copies in other apps by the daily sync (lib/docSync.ts). Add them, see each
//     copy's state, resolve conflicts, sync now.
import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import {
  ArrowUpRight, Building2, CircleAlert, CircleCheck, CircleDashed, CirclePause, Files, Link2, Pause, Play, Plus, RefreshCw, Search, SearchX, Trash2,
  TriangleAlert, X,
} from "lucide-react";
import { Tile } from "./ui";
import NoteQuestions from "./NoteQuestions";
import DocPane from "./DocPane";
import { useInspect } from "./inspect";
import { dialog, toast } from "./Feedback";
import { APP_COLOR, DocIcon, addDocByUrl, appIcon, docMenu, edited } from "./docUi";
import { useContextMenu } from "./interact";
import { useAsk } from "./ask";
import { dateLabel, type State, type SyncedNote } from "@/lib/model";
import { DOC_TYPES, NOTE_KINDS, byRecent, docLabel, docText, displayTitle as docTitle, parseDocUrl as parseLink, type Doc, type NoteKind } from "@/lib/docs";
import {
  DOC_APPS, DOC_SOURCES, WRITABLE_APPS, addCopy, displayTitle, forceCopy, newSyncedNote, noteHealth, parseDocUrl, removeCopy, removeSynced,
  updSynced, type CopySpec, type DocApp, type DocSource,
} from "@/lib/syncedNotes";
import { SYNCABLE_APPS } from "notes";

type Upd = (fn: (s: State) => State, label?: string | false) => void;
type Last = { at: string; error?: string; result?: { wrote: number; created: number; skipped: number; conflicts: number; errors: number } };
type Status = { enabled: boolean; running: DocSource | "all" | null; last: Partial<Record<DocSource, Last>> };

const APP_ICON = Object.fromEntries((Object.keys(DOC_APPS) as DocApp[]).map((a) => [a, appIcon(a)])) as Record<DocApp, ReactNode>;
const HEALTH = {
  ok: { label: "In sync", icon: <CircleCheck size={13} />, tone: "ok" }, new: { label: "Not synced yet", icon: <CircleDashed size={13} />, tone: "" },
  conflict: { label: "Conflict", icon: <TriangleAlert size={13} />, tone: "warn" }, error: { label: "Error", icon: <CircleAlert size={13} />, tone: "danger" },
  paused: { label: "Paused", icon: <CirclePause size={13} />, tone: "" },
} as const;
const COPY_STATUS = { ok: HEALTH.ok, new: HEALTH.new, conflict: HEALTH.conflict, error: HEALTH.error } as const;
const ago = (ms: number) => {
  const m = Math.round((Date.now() - ms) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m}m ago` : m < 48 * 60 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};
const SKILL: Record<DocSource, string> = { confluence: "/confluence-sync", gdoc: "/docs-sync", gsheet: "/sheets-sync", slack: "/slack-sync" };

export default function DocsPage({ S, upd, sel, setSel, openAccount }: { S: State; upd: Upd; sel: string | null; setSel: (id: string | null) => void; openAccount: (id: string) => void }) {
  const [tab, setTab] = useState<"library" | "synced">("library");
  const synced = S.synced ?? [];
  const [status, setStatus] = useState<Status | null>(null);
  const refresh = () => fetch("/api/notes?docs").then((r) => r.json()).then(setStatus).catch(() => {});
  useEffect(() => { refresh(); const iv = setInterval(refresh, 4000); return () => clearInterval(iv); }, []);
  useEffect(() => { if (sel) setTab("library"); }, [sel]);

  const sync = async (source: DocSource | "all") => {
    const r = await fetch("/api/notes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "docs", source }) }).then((x) => x.json()).catch(() => null);
    window.dispatchEvent(new Event("tasks:jobs"));
    if (!r?.ok) toast(r?.error || "Couldn't start the sync.", { tone: "bad" });
    else if (!r.started) toast(`A sync (${r.running}) is already running; try again when it's done.`);
    else toast(source === "all" ? "Syncing every synced doc…" : `Syncing docs from ${DOC_SOURCES[source]}…`);
    refresh();
  };

  const lastLine = useMemo(() => {
    if (!status) return "";
    if (status.running) return `Syncing ${status.running === "all" ? "all" : DOC_SOURCES[status.running]}…`;
    const lasts = Object.values(status.last).filter(Boolean) as Last[];
    if (!lasts.length) return status.enabled ? "Not synced yet · runs in the 06:00 daily sync" : "Synced docs are off (DOCS_SYNC=off)";
    const at = lasts.map((l) => l.at).sort().pop()!;
    return `Last synced ${ago(Date.parse(at))} · daily at 06:00`;
  }, [status]);

  return (
    <div className="notes-page docs-page">
      <div className="tk-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "library"} className={`tk-tab is-primary ${tab === "library" ? "is-on" : ""}`} onClick={() => setTab("library")}>
          Library<span className="count">{(S.docs ?? []).length}</span>
        </button>
        <button type="button" role="tab" aria-selected={tab === "synced"} className={`tk-tab ${tab === "synced" ? "is-on" : ""}`} onClick={() => setTab("synced")}>
          Synced docs<span className="count">{synced.length}</span>
        </button>
        {tab === "synced" && (
          <span className="tk-sync">
            <span className="muted">{lastLine}</span>
            <button type="button" className="tbtn" disabled={!!status?.running || !synced.length} onClick={() => sync("all")}>
              <RefreshCw size={13} className={status?.running ? "spin" : ""} />Sync now
            </button>
          </span>
        )}
      </div>
      <NoteQuestions S={S} />
      {tab === "synced" ? <Synced S={S} upd={upd} status={status} sync={sync} /> : <Library S={S} upd={upd} sel={sel} setSel={setSel} openAccount={openAccount} showSynced={() => { setSel(null); setTab("synced"); }} />}
    </div>
  );
}

// ---------- the library ----------
type Filter = "" | "notes" | DocApp;
const FILTERS: [Filter, string][] = [["", "All"], ["notes", "Notes"], ["confluence", "Pages"], ["gdoc", "Docs"], ["gslides", "Decks"], ["gsheet", "Sheets"], ["canvas", "Slack"]];
const matches = (d: Doc, f: Filter) => !f || (f === "notes" ? !!d.kind : f === "canvas" ? d.app === "canvas" || d.app === "slackfile" : f === "confluence" ? d.app === "confluence" && !d.kind : d.app === f);

function Library({ S, upd, sel, setSel, openAccount, showSynced }: { S: State; upd: Upd; sel: string | null; setSel: (id: string | null) => void; openAccount: (id: string) => void; showSynced: () => void }) {
  const inspect = useInspect();
  const menu = useContextMenu(), ask = useAsk();
  const [q, setQ] = useState("");
  const [f, setF] = useState<Filter>("");
  const [kind, setKind] = useState<NoteKind | "">("");
  const [url, setUrl] = useState("");
  const [adding, setAdding] = useState(false);
  const [reading, setReading] = useState<string[]>([]);
  const all = S.docs ?? [];
  const cur = sel ? all.find((d) => d.id === sel) : undefined;

  // What's being read now (to show "reading…"), while something is.
  useEffect(() => {
    let live = true;
    const poll = () => fetch("/api/docs", { cache: "no-store" }).then((r) => r.json()).then((r) => live && setReading(r.reading ?? [])).catch(() => {});
    poll();
    const iv = setInterval(poll, reading.length ? 2000 : 6000);
    return () => { live = false; clearInterval(iv); };
  }, [reading.length]);
  // Esc closes the pane (unless the right-hand inspector is open: Esc closes that first).
  useEffect(() => {
    if (!sel) return;
    const h = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || inspect.selected) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest("input, textarea, select, [contenteditable=true], [role=dialog]")) return;
      setSel(null);
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [sel, setSel, inspect.selected]);
  useEffect(() => { if (sel && !cur) setSel(null); }, [sel, cur, setSel]);

  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    return all.filter((d) => matches(d, f) && (!kind || d.kind === kind) && (!t || docText(d).toLowerCase().includes(t))).sort(byRecent);
  }, [all, q, f, kind]);
  const linkNames = (d: Doc) => d.links.map((l) => l.type === "task" ? S.tasks.find((x) => x.id === l.id)?.num && `T-${S.tasks.find((x) => x.id === l.id)!.num}`
    : l.type === "account" ? S.accounts.find((x) => x.id === l.id)?.name : l.type === "ticket" ? S.tickets.find((x) => x.id === l.id)?.key : S.people.find((x) => x.id === l.id)?.name)
    .filter(Boolean) as string[];
  const add = async () => {
    if (!parseLink(url)) return;
    setAdding(true);
    const d = await addDocByUrl(url.trim());
    setAdding(false);
    if (d) { setUrl(""); setSel(d.id); }
  };
  const urlOk = !!parseLink(url);

  if (cur) return <DocPane key={cur.id} d={cur} S={S} upd={upd} close={() => setSel(null)} reading={reading.includes(cur.id)} openAccount={openAccount} showSynced={showSynced} />;
  return <>
    <div className="toolbar tk-toolbar">
      <label className="search"><Search size={14} /><input value={q} placeholder="Search docs, slides, sheets" onChange={(e) => setQ(e.target.value)} />
        {q && <button type="button" aria-label="Clear" onClick={() => setQ("")}><X size={13} /></button>}</label>
      {FILTERS.map(([k, l]) => (
        <button key={k} type="button" className={`chip ${f === k ? "is-on" : ""}`} style={{ "--pc": "var(--fg-2)" } as CSSProperties} onClick={() => { setF(k); if (k !== "notes") setKind(""); }}>
          {l}<span className="muted">{all.filter((d) => matches(d, k)).length}</span>
        </button>
      ))}
    </div>
    {f === "notes" && (
      <div className="toolbar tk-toolbar docs-kinds">
        {(["", "meeting", "account", "person", "daily"] as const).map((k) => (
          <button key={k} type="button" className={`chip ${kind === k ? "is-on" : ""}`} style={{ "--pc": "var(--fg-3)" } as CSSProperties} onClick={() => setKind(k)}>
            {k ? NOTE_KINDS[k] : "Every kind"}<span className="muted">{all.filter((d) => d.kind && (!k || d.kind === k)).length}</span>
          </button>
        ))}
      </div>
    )}
    <form className="docs-add" onSubmit={(e) => { e.preventDefault(); void add(); }}>
      <Plus size={15} />
      <input value={url} disabled={adding} onChange={(e) => setUrl(e.target.value)} aria-label="Add a doc by link"
        placeholder="Add a doc: paste a Confluence page, Google Doc, Slides, Sheet, or Slack canvas link" />
      {url && (urlOk ? <span className="sn-chip" style={{ "--ac": APP_COLOR[parseLink(url)!.app] } as CSSProperties}>{appIcon(parseLink(url)!.app)}{DOC_TYPES[parseLink(url)!.app].label}</span>
        : <span className="sn-err">Not a link Docs can read</span>)}
      <button className="btn-primary" disabled={!urlOk || adding}>{adding ? "Adding…" : "Add"}</button>
    </form>
    <div className="docs-body">
      {list.length ? (
        <ul className="mn-list docs-list" aria-label="Docs">
          {list.slice(0, 400).map((d) => {
            const names = linkNames(d);
            return (
              <li key={d.id}>
                <button type="button" className="mn-row" onClick={() => setSel(d.id)} onContextMenu={(e) => menu(e, docMenu(d, ask, { open: false }))}>
                  <span className="mn-icon"><DocIcon d={d} /></span>
                  <span className="mn-main">
                    <span className="mn-title">{docTitle(d)}{reading.includes(d.id) && <RefreshCw size={11} className="spin muted" />}{d.error && <CircleAlert size={12} className="sn-err" />}</span>
                    {d.summary && <span className="mn-summary">{d.summary}</span>}
                    {names.length > 0 && <span className="docs-row-links">{names.slice(0, 4).map((n, i) => <span key={i} className="docs-tag">{n}</span>)}{names.length > 4 && <span className="muted">+{names.length - 4}</span>}</span>}
                  </span>
                  <span className="mn-meta muted">{[docLabel(d), d.date ? dateLabel(d.date) : d.updated ? edited(d.updated) : ""].filter(Boolean).join(" · ")}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="empty">
          <Tile color="#f5cd47" size={52}>{q || f || kind ? <SearchX size={24} /> : <Files size={24} />}</Tile>
          <p>{q || f || kind ? "No docs match." : "No docs yet. Notes arrive with the daily sync; add any other doc by pasting its link above."}</p>
        </div>
      )}
    </div>
    <p className="muted notes-intro">Notes are mirrored from your 📓 Notes space by <code>/confluence-sync</code>: edit them in Confluence. Other docs are read from their apps when added and once a day.</p>
  </>;
}

// ---------- synced docs ----------
function Synced({ S, upd, status, sync }: { S: State; upd: Upd; status: Status | null; sync: (s: DocSource) => void }) {
  const [adding, setAdding] = useState(false);
  const notes = S.synced ?? [];
  const order = { error: 0, conflict: 1, new: 2, ok: 3, paused: 4 } as const;
  const list = [...notes].sort((a, b) => order[noteHealth(a)] - order[noteHealth(b)] || (b.lastRun ?? b.created) - (a.lastRun ?? a.created));
  return <>
    <p className="muted notes-intro">
      Each synced doc has one <b>source</b>. The daily sync copies it into the other apps. Edit the source: a copy edited in its own app
      is flagged as a conflict instead of being overwritten.
    </p>
    {adding ? <AddNote S={S} upd={upd} done={() => setAdding(false)} /> : (
      <div><button type="button" className="tbtn" onClick={() => setAdding(true)}><Plus size={14} />New synced doc</button></div>
    )}
    {list.map((n) => <NoteCard key={n.id} n={n} S={S} upd={upd} running={!!status?.running} sync={sync} />)}
    {!notes.length && !adding && (
      <div className="empty">
        <Tile color="#f5cd47" size={52}><Link2 size={24} /></Tile>
        <p>No synced docs yet. Link a Confluence page, Google Doc or Sheet, or Slack canvas to copies in the other apps.</p>
      </div>
    )}
  </>;
}

function AppChip({ app, url, title }: { app: DocApp; url?: string; title?: string }) {
  const body = <>{APP_ICON[app]}<span className="sn-chip-name">{title || DOC_APPS[app].label}</span>{url && <ArrowUpRight size={12} />}</>;
  return url ? <a className="sn-chip" style={{ "--ac": APP_COLOR[app] } as React.CSSProperties} href={url} target="_blank" rel="noreferrer" title={url}>{body}</a>
    : <span className="sn-chip" style={{ "--ac": APP_COLOR[app] } as React.CSSProperties}>{body}</span>;
}
const Pill = ({ s }: { s: { label: string; icon: ReactNode; tone: string } }) => <span className={`sn-pill ${s.tone}`}>{s.icon}{s.label}</span>;

function NoteCard({ n, S, upd, running, sync }: { n: SyncedNote; S: State; upd: Upd; running: boolean; sync: (s: DocSource) => void }) {
  const h = noteHealth(n);
  const [addingCopy, setAddingCopy] = useState(false);
  const acct = n.accountId ? S.accounts.find((a) => a.id === n.accountId) : undefined;
  const src = DOC_APPS[n.source.app].source;
  const remove = async () => {
    if (!(await dialog.confirm(`Stop syncing “${displayTitle(n)}”?`, { body: "The source and its copies stay as they are in their apps.", okLabel: "Stop syncing", danger: true }))) return;
    upd((s) => removeSynced(s, n.id), "Stop syncing doc");
  };
  return (
    <section className={`card sn-card is-${h}`}>
      <header>
        <h3>{displayTitle(n)}</h3>
        <span className="sn-tools">
          {acct && <span className="muted sn-acct"><Building2 size={12} />{acct.name}</span>}
          <Pill s={HEALTH[h]} />
          <button type="button" className="tbtn" disabled={running || !!n.paused} title={`Runs ${SKILL[src]} for every synced doc with a ${DOC_SOURCES[src]} source`} onClick={() => sync(src)}><RefreshCw size={13} />Sync</button>
          <button type="button" className="tbtn" onClick={() => upd((s) => updSynced(s, n.id, (x) => ({ ...x, paused: !x.paused || undefined })), n.paused ? "Resume syncing" : "Pause syncing")}>
            {n.paused ? <><Play size={13} />Resume</> : <><Pause size={13} />Pause</>}
          </button>
          <button type="button" className="tbtn danger" aria-label="Stop syncing" onClick={remove}><Trash2 size={13} /></button>
        </span>
      </header>
      <div className="sn-row sn-source">
        <span className="sn-role">Source</span>
        <AppChip app={n.source.app} url={n.source.url} title={n.source.title} />
        <span className="muted">{n.source.readAt ? `read ${ago(n.source.readAt)}` : "not read yet"}</span>
        {n.source.error && <span className="sn-err">{n.source.error}</span>}
      </div>
      {n.copies.map((c) => (
        <div key={c.key} className="sn-row">
          <span className="sn-role">Copy</span>
          <AppChip app={c.app} url={c.url || undefined} title={c.url ? c.title : `New ${DOC_APPS[c.app].label}${c.title ? `: ${c.title}` : ""}`} />
          <Pill s={COPY_STATUS[c.status]} />
          {c.syncedAt && c.status === "ok" && <span className="muted">{ago(c.syncedAt)}</span>}
          {c.force && <span className="muted">overwrites on the next sync</span>}
          {c.error && <span className={c.status === "conflict" ? "sn-warn" : "sn-err"}>{c.error}</span>}
          <span className="sn-row-tools">
            {(c.status === "conflict" || c.status === "error") && !c.force && c.id && (
              <button type="button" className="tbtn" onClick={() => upd((s) => updSynced(s, n.id, (x) => forceCopy(x, c.key)), "Overwrite copy")}>Overwrite</button>
            )}
            {c.force && c.status !== "new" && <button type="button" className="tbtn" onClick={() => upd((s) => updSynced(s, n.id, (x) => forceCopy(x, c.key, false)), "Keep copy")}>Don&apos;t overwrite</button>}
            <button type="button" className="icon-btn danger" aria-label="Remove copy" title="Stop syncing this copy (the document stays)" onClick={() => upd((s) => updSynced(s, n.id, (x) => removeCopy(x, c.key)), "Remove copy")}><X size={14} /></button>
          </span>
        </div>
      ))}
      {addingCopy ? (
        <CopyEditor note={n} onCancel={() => setAddingCopy(false)} onAdd={(spec, replace) => {
          try { const next = addCopy(n, spec, replace); upd((s) => updSynced(s, n.id, () => next), "Add copy"); setAddingCopy(false); return ""; }
          catch (e) { return (e as Error).message; }
        }} />
      ) : <div><button type="button" className="tbtn sn-add-copy" onClick={() => setAddingCopy(true)}><Plus size={13} />Add a copy</button></div>}
    </section>
  );
}

/** One copy: a link to an existing document, or a new one in an app. */
function CopyFields({ v, set, srcApp }: { v: CopyDraft; set: (v: CopyDraft) => void; srcApp?: DocApp }) {
  const detected = v.mode === "link" && v.url ? parseDocUrl(v.url) : null;
  return (
    <div className="sn-copy-fields">
      <select value={v.mode === "link" ? "link" : v.app} aria-label="Copy" onChange={(e) => set(e.target.value === "link" ? { ...v, mode: "link" } : { ...v, mode: "create", app: e.target.value as DocApp })}>
        <option value="link">Existing document…</option>
        {WRITABLE_APPS.filter((a) => a !== srcApp).map((a) => <option key={a} value={a}>New {DOC_APPS[a].label}</option>)}
      </select>
      {v.mode === "link" ? <>
        <input value={v.url} placeholder="Paste a Confluence, Google Docs/Sheets or Slack canvas link" onChange={(e) => set({ ...v, url: e.target.value })} />
        {detected && <AppChip app={detected.app} />}
      </> : <input value={v.title} placeholder="Title (default: the synced doc's title)" onChange={(e) => set({ ...v, title: e.target.value })} />}
    </div>
  );
}
type CopyDraft = { mode: "link" | "create"; url: string; app: DocApp; title: string };
const blankCopy = (app: DocApp = "gdoc"): CopyDraft => ({ mode: "link", url: "", app, title: "" });
const specOf = (d: CopyDraft): CopySpec => (d.mode === "link" ? { url: d.url } : { create: d.app, title: d.title });

function CopyEditor({ note, onAdd, onCancel }: { note: SyncedNote; onAdd: (s: CopySpec, replace: boolean) => string; onCancel: () => void }) {
  const [d, setD] = useState(blankCopy(WRITABLE_APPS.find((a) => a !== note.source.app)));
  const [err, setErr] = useState("");
  return (
    <div className="sn-editor">
      <CopyFields v={d} set={setD} srcApp={note.source.app} />
      {d.mode === "link" && <p className="muted">Its content is replaced by the source&apos;s on the next sync.</p>}
      {err && <p className="sn-err">{err}</p>}
      <div className="sn-actions">
        <button type="button" className="tbtn is-active" onClick={() => setErr(onAdd(specOf(d), true))}>Add copy</button>
        <button type="button" className="tbtn" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function AddNote({ S, upd, done }: { S: State; upd: Upd; done: () => void }) {
  const [source, setSource] = useState("");
  const [title, setTitle] = useState("");
  const [account, setAccount] = useState("");
  const [copies, setCopies] = useState<CopyDraft[]>([blankCopy()]);
  const [replace, setReplace] = useState(true);
  const [err, setErr] = useState("");
  const src = source ? parseDocUrl(source) : null;
  const save = () => {
    try {
      const n = newSyncedNote({ source, title, accountId: account || null, copies: copies.filter((c) => c.mode === "create" || c.url.trim()).map(specOf), replaceExisting: replace });
      upd((s) => ({ ...s, synced: [...(s.synced ?? []), n] }), "Add synced doc");
      toast(`Linked. ${SKILL[DOC_APPS[n.source.app].source]} copies it in the daily sync, or click Sync on it.`);
      done();
    } catch (e) { setErr((e as Error).message); }
  };
  return (
    <section className="card sn-editor sn-new">
      <header><h3>New synced doc</h3></header>
      <label className="sn-field"><span>Source</span>
        <input autoFocus value={source} placeholder="Link to the document you edit: Confluence page, Google Doc/Sheet, Slack canvas or file" onChange={(e) => { setSource(e.target.value); setErr(""); }} />
        {src && <AppChip app={src.app} />}
        {source && (!src || !SYNCABLE_APPS.includes(src.app)) && <span className="sn-err">{src ? `${DOC_APPS[src.app].label} can't be synced yet` : "Not a link the sync can read"}</span>}
      </label>
      <label className="sn-field"><span>Title</span><input value={title} placeholder="Optional (default: the source's title)" onChange={(e) => setTitle(e.target.value)} /></label>
      <label className="sn-field"><span>Account</span>
        <select value={account} onChange={(e) => setAccount(e.target.value)}>
          <option value="">None</option>
          {[...S.accounts].sort((a, b) => a.name.localeCompare(b.name)).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </label>
      <div className="sn-field"><span>Copies</span>
        <div className="sn-copies">
          {copies.map((c, i) => (
            <div key={i} className="sn-copy-line">
              <CopyFields v={c} srcApp={src?.app} set={(v) => setCopies((xs) => xs.map((x, j) => (j === i ? v : x)))} />
              {copies.length > 1 && <button type="button" className="icon-btn" aria-label="Remove" onClick={() => setCopies((xs) => xs.filter((_, j) => j !== i))}><X size={14} /></button>}
            </div>
          ))}
          <div><button type="button" className="tbtn" onClick={() => setCopies((xs) => [...xs, blankCopy()])}><Plus size={13} />Another copy</button></div>
        </div>
      </div>
      <label className="sn-check"><input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
        Replace the content of existing documents linked as copies on the first sync (off: the sync flags them, and you choose Overwrite)</label>
      {err && <p className="sn-err">{err}</p>}
      <div className="sn-actions">
        <button type="button" className="tbtn is-active" disabled={!src || !SYNCABLE_APPS.includes(src.app)} onClick={save}>Link</button>
        <button type="button" className="tbtn" onClick={done}>Cancel</button>
      </div>
    </section>
  );
}

