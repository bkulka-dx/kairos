"use client";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import type { ContextItem, Message, Part, PermissionRequest } from "../protocol";
import { builtinRenderers, FileCard, UnknownCard, type RendererProps, type Renderers } from "../ui/cards";
import { renderMarkdown } from "./markdown";
import { Favicon, SmartLinkProvider, useSmartLinks, type SmartLinkContextValue } from "../ui/SmartLink";
import { toolService, type LinkTitleSource } from "../links";
import { filesToOutgoing, useBenbot, type Benbot, type OutgoingFile } from "./useBenbot";
import {
  BenbotIcon, IAlert, IArrowUp, IBook, IBrain, ICheck, IChevronDown, IChevronRight, IClip, ICode, ICopy, IFile, IGlobe, IHistory, ILink, IMax, IMin,
  IPencil, IPlus, IRetry, ISearch, IShield, ISquare, ITool, ITrash, IX,
} from "./icons";

export type ToolLabel = {
  label: string; detail?: string; icon?: ReactNode; kind?: "context" | "action";
  /** Favicon key (see BenbotPanel `favicon`): shown instead of `icon` when the host can serve it. */
  favicon?: string;
};
export type ToolLabeler = (name: string, input: Record<string, unknown>) => ToolLabel | null | undefined;

export type BenbotPanelProps = {
  bot: Benbot;
  /** Header name. Default: the server's name. */
  title?: string;
  onClose?: () => void;
  /** What the user is looking at in the host app; sent with each message (the user can drop items per message). */
  context?: ContextItem[];
  /** Renderers for app-defined components (merged over the built-ins). */
  renderers?: Renderers;
  /** Friendlier labels for app tools. */
  toolLabels?: ToolLabeler;
  suggestions?: string[];
  /** Host-defined skills offered as "/" commands (e.g. tasks/.claude/skills, allowed server-side). Typing "/name " takes
   * the rest of the message as that skill's argument; see TurnRequest.skill. */
  skills?: SkillCommand[];
  placeholder?: string;
  greeting?: ReactNode;
  className?: string;
  /** Width in px (resizable by dragging the left edge; persisted). */
  defaultWidth?: number;
  storageKey?: string;
  /** Fetched titles for bare links in chat and cards (the host's title service). Without it, names come from the URL. */
  linkTitles?: LinkTitleSource;
  /** Open an app item the model linked inline as [name](ref:<type>/<id>). */
  onOpenRef?: (ref: { type: string; id: string }) => void;
  /** Favicon URL for a service key ("slack", "gdoc", "host:example.com", or your own keys from toolLabels). */
  favicon?: (key: string) => string | undefined;
  /** Open an external link chip (any click) outside the app, e.g. in the user's browser. Default: a new tab. */
  openExternal?: (url: string) => void;
  /** Avatar for a ref: chip (e.g. person → photo or initials); shown in place of the type icon. */
  refAvatar?: SmartLinkContextValue["refAvatar"];
  /** Transforms a text part's rendered HTML before it's shown (e.g. the host's own mention/glossary tagging). Re-run
   * whenever its identity changes, so a host backed by async data (an `useSyncExternalStore`-based callback) can
   * refresh already-shown messages once that data arrives. Never applied to streaming text. */
  postMarkdown?: (html: string) => string;
};

export type BenbotSidebarProps = Omit<BenbotPanelProps, "bot"> & { endpoint?: string };
export type SkillCommand = { name: string; description: string };

/** The sidebar with its own chat state. Use <BenbotPanel bot={useBenbot()}> to drive it yourself. */
export function BenbotSidebar({ endpoint, storageKey = "benbot", ...rest }: BenbotSidebarProps) {
  const bot = useBenbot({ endpoint, storageKey });
  return <BenbotPanel bot={bot} storageKey={storageKey} {...rest} />;
}

const MIN_W = 320, MAX_W = 820;

export function BenbotPanel({ bot, title, onClose, context = [], renderers, toolLabels, suggestions, skills = [], placeholder, greeting, className = "", defaultWidth = 420, storageKey = "benbot", linkTitles, onOpenRef, favicon, openExternal, refAvatar, postMarkdown }: BenbotPanelProps) {
  const links = useMemo<SmartLinkContextValue>(() => ({ titles: linkTitles, openRef: onOpenRef, favicon, openExternal, refAvatar }), [linkTitles, onOpenRef, favicon, openExternal, refAvatar]);
  const [view, setView] = useState<"chat" | "history">("chat");
  const [width, setWidth] = useState(defaultWidth);
  const [wide, setWide] = useState(false);
  const [dropping, setDropping] = useState(false);
  const composerRef = useRef<ComposerHandle>(null);
  const allRenderers = useMemo(() => ({ ...builtinRenderers, code_mode: CodeModeCard, ...renderers }), [renderers]);
  const name = title ?? bot.info?.name ?? "benbot";

  useEffect(() => {
    try { const w = Number(localStorage.getItem(storageKey + ":width")); if (w >= MIN_W && w <= MAX_W) setWidth(w); } catch {}
  }, [storageKey]);

  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const x0 = e.clientX, w0 = width;
    const move = (ev: PointerEvent) => setWidth(Math.max(MIN_W, Math.min(MAX_W, w0 + (x0 - ev.clientX))));
    const up = () => {
      document.removeEventListener("pointermove", move); document.removeEventListener("pointerup", up);
      document.body.style.cursor = ""; document.body.style.userSelect = "";
      setWidth((w) => { try { localStorage.setItem(storageKey + ":width", String(w)); } catch {} return w; });
    };
    document.body.style.cursor = "col-resize"; document.body.style.userSelect = "none";
    document.addEventListener("pointermove", move); document.addEventListener("pointerup", up);
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault(); setDropping(false);
    if (e.dataTransfer.files.length) composerRef.current?.addFiles(e.dataTransfer.files);
  };

  return (
    <aside className={`bb-root ${className}`} style={{ width: wide ? Math.min(MAX_W, Math.max(width, 720)) : width }} aria-label={name}
      onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDropping(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropping(false); }} onDrop={onDrop}>
      <div className="bb-resize" onPointerDown={startResize} onDoubleClick={() => setWidth(defaultWidth)} role="separator" aria-orientation="vertical" aria-label="Resize" />
      <header className="bb-head">
        <BenbotIcon size={26} />
        <button type="button" className="bb-head-title" onClick={() => setView(view === "history" ? "chat" : "history")} title="Chat history">
          <span className="bb-name">{name}</span>
          {bot.title && view === "chat" && <span className="bb-chat-title">{bot.title}</span>}
          {view === "history" && <span className="bb-chat-title">History</span>}
        </button>
        <Btn label={view === "history" ? "Back to chat" : bot.others.length ? `History · ${bot.others.length} other chat${bot.others.length > 1 ? "s" : ""} answering` : "History"} active={view === "history"}
          onClick={() => { setView(view === "history" ? "chat" : "history"); bot.refreshChats(); }}>
          <IHistory />
          {(bot.others.length > 0 || bot.unread.length > 0) && <span className={`bb-badge ${bot.others.length ? "is-busy" : ""}`}>{bot.others.length || bot.unread.length}</span>}
        </Btn>
        <Btn label="New chat" onClick={() => { bot.newChat(); setView("chat"); composerRef.current?.focus(); }}><IPlus /></Btn>
        <Btn label={wide ? "Narrower" : "Wider"} onClick={() => setWide(!wide)} className="bb-hide-narrow">{wide ? <IMin /> : <IMax />}</Btn>
        {onClose && <Btn label="Close" onClick={onClose}><IX /></Btn>}
      </header>

      {view === "chat" && <OtherChats bot={bot} />}

      <SmartLinkProvider value={links}>
      {view === "history"
        ? <History bot={bot} onOpen={(id) => { bot.openChat(id); setView("chat"); }} />
        : <Thread bot={bot} name={name} renderers={allRenderers} toolLabels={toolLabels} suggestions={suggestions} greeting={greeting}
          onSuggest={(s) => bot.send(s, { context })} context={context} postMarkdown={postMarkdown} />}
      </SmartLinkProvider>

      {bot.permissions.map((p) => p.code
        ? <ApprovalCard key={p.id} req={p} decide={bot.decide} />
        : <Permission key={p.id} req={p} toolLabels={toolLabels} decide={bot.decide} />)}
      <Composer ref={composerRef} bot={bot} context={context} skills={skills} placeholder={placeholder ?? `Ask ${name}…`} onCommand={(c) => {
        if (c === "new" || c === "clear") { bot.newChat(); setView("chat"); return true; }
        if (c === "history") { setView("history"); bot.refreshChats(); return true; }
        return false;
      }} />
      {dropping && <div className="bb-drop"><IClip size={22} />Drop files to attach</div>}
    </aside>
  );
}

function Btn({ label, onClick, children, active, className = "", disabled }: { label: string; onClick: () => void; children: ReactNode; active?: boolean; className?: string; disabled?: boolean }) {
  return <button type="button" className={`bb-icon-btn ${active ? "is-active" : ""} ${className}`} title={label} aria-label={label} onClick={onClick} disabled={disabled}>{children}</button>;
}

/** Chips for the other chats answering (or just answered) while this one is shown: one click switches, nothing stops. */
function OtherChats({ bot }: { bot: Benbot }) {
  // Chats with a tab show their state there.
  const tabbed = (id: string) => bot.tabs.some((t) => t.key === id);
  const others = bot.others.filter((c) => !tabbed(c.id));
  const done = bot.chats.filter((c) => c.unread && !c.running && c.id !== bot.chatId && !tabbed(c.id));
  if (!others.length && !done.length) return null;
  return (
    <div className="bb-others" role="list" aria-label="Other chats">
      {others.map((c) => (
        <button key={c.id} type="button" role="listitem" className={`bb-other ${c.waiting ? "is-waiting" : ""}`} onClick={() => bot.openChat(c.id)}
          title={c.waiting ? `${c.title} — needs your approval` : `${c.title} — answering`}>
          {c.waiting ? <IAlert size={12} /> : <span className="bb-spin" />}<span>{c.title}</span>
        </button>
      ))}
      {done.map((c) => (
        <button key={c.id} type="button" role="listitem" className="bb-other is-done" onClick={() => bot.openChat(c.id)} title={`${c.title} — new reply`}>
          <span className="bb-unread" /><span>{c.title}</span>
        </button>
      ))}
    </div>
  );
}

// ---------------- thread ----------------

function Thread({ bot, name, renderers, toolLabels, suggestions, greeting, onSuggest, context, postMarkdown }: {
  bot: Benbot; name: string; renderers: Renderers; toolLabels?: ToolLabeler; suggestions?: string[]; greeting?: ReactNode; onSuggest: (s: string) => void; context: ContextItem[];
  postMarkdown?: (html: string) => string;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [away, setAway] = useState(false);
  const msgs = bot.messages;
  const lastAssistant = [...msgs].reverse().find((m) => m.role === "assistant")?.id;

  const onScroll = () => {
    const el = scroller.current!;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    stick.current = near; setAway(!near);
  };
  useLayoutEffect(() => { if (stick.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight; }, [msgs, bot.permissions, bot.status]);
  useEffect(() => { stick.current = true; }, [bot.chatId]);
  const toBottom = () => { stick.current = true; scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" }); };

  const respondFor = (m: Message, p: Part) => (p.type === "ui" && p.interactive && p.response === undefined && m.id === lastAssistant && !bot.busy)
    ? (value: unknown, summary: string) => {
      // The "turn on code-change mode" card: the user's click is what turns it on (the model can only ask).
      if (p.kind === "code_mode") {
        const on = !!(value as { enable?: boolean })?.enable;
        if (on) bot.setCodeMode(true);
        return bot.send(summary, { respond: { partId: p.id, value }, context, codeMode: on });
      }
      return bot.send(summary, { respond: { partId: p.id, value }, context });
    } : undefined;

  const retry = () => {
    const lastUser = [...msgs].reverse().find((m) => m.role === "user");
    const t = lastUser?.parts.find((p) => p.type === "text");
    if (t?.type === "text") bot.send(t.text, { context });
  };

  return (
    <div className="bb-thread" ref={scroller} onScroll={onScroll}>
      {!msgs.length && (
        <div className="bb-empty">
          <BenbotIcon size={72} variant="tile" />
          <div className="bb-hello">{greeting ?? <>Hey, I&apos;m {name}.<br /><span className="bb-meta">Ask me anything, or have me do something in the app.</span></>}</div>
          {!!suggestions?.length && <div className="bb-suggest">{suggestions.map((s) => <button key={s} type="button" className="bb-chip" onClick={() => onSuggest(s)}>{s}</button>)}</div>}
        </div>
      )}
      {msgs.map((m) => m.role === "user"
        ? <UserMsg key={m.id} m={m} />
        : <AssistantMsg key={m.id} m={m} renderers={renderers} toolLabels={toolLabels} respondFor={respondFor}
          streaming={bot.busy && m.id === lastAssistant} canRetry={!bot.busy && m.id === lastAssistant} retry={retry} models={bot.info?.models} postMarkdown={postMarkdown} />)}
      {bot.status && <div className="bb-status"><span className="bb-dots"><i /><i /><i /></span>{bot.status}</div>}
      {bot.error && (
        <div className="bb-error" role="alert"><IAlert size={14} /><span>{bot.error}</span>
          <button type="button" className="bb-btn" onClick={() => { bot.clearError(); retry(); }}>Retry</button>
          <button type="button" className="bb-icon-btn" aria-label="Dismiss" onClick={bot.clearError}><IX size={14} /></button>
        </div>
      )}
      {away && <button type="button" className="bb-jump" onClick={toBottom} aria-label="Jump to latest"><IChevronDown size={16} /></button>}
    </div>
  );
}

function CopyBtn({ text, label = "Copy" }: { text: () => string; label?: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button type="button" className="bb-icon-btn sm" title={ok ? "Copied" : label} aria-label={label}
      onClick={() => { navigator.clipboard.writeText(text()).then(() => { setOk(true); setTimeout(() => setOk(false), 1200); }); }}>
      {ok ? <ICheck size={14} /> : <ICopy size={14} />}
    </button>
  );
}

const UserMsg = memo(function UserMsg({ m }: { m: Message }) {
  const text = m.parts.map((p) => (p.type === "text" ? p.text : "")).join("\n");
  return (
    <div className="bb-msg bb-user">
      {!!m.context?.length && <div className="bb-ctx-chips">{m.context.map((c) => <span key={c.id} className="bb-ctx-chip sm" title={c.detail}>{c.kind && <b>{c.kind}</b>}{c.label}</span>)}</div>}
      {!!m.attachments?.length && (
        <div className="bb-atts">{m.attachments.map((a) => a.kind === "image" && a.url
          ? <a key={a.id} href={a.url} target="_blank" rel="noopener noreferrer" className="bb-att-img"><img src={a.url} alt={a.name} /></a>
          : <a key={a.id} href={a.url} target="_blank" rel="noopener noreferrer" className="bb-att-file"><IFile size={14} /><span>{a.name}</span></a>)}</div>
      )}
      {text && <div className={`bb-bubble ${m.answers ? "is-answer" : ""}`}>{m.answers && <ICheck size={12} strokeWidth={3} className="bb-answer-ic" />}{text}</div>}
      {text && <div className="bb-msg-actions"><CopyBtn text={() => text} /></div>}
    </div>
  );
});

const AssistantMsg = memo(function AssistantMsg({ m, renderers, toolLabels, respondFor, streaming, canRetry, retry, models, postMarkdown }: {
  m: Message; renderers: Renderers; toolLabels?: ToolLabeler; respondFor: (m: Message, p: Part) => ((v: unknown, s: string) => void) | undefined;
  streaming: boolean; canRetry: boolean; retry: () => void; models?: { id: string; label: string }[]; postMarkdown?: (html: string) => string;
}) {
  // Group runs of tool calls so busy turns stay readable.
  const groups: (Part | Part[])[] = [];
  for (const p of m.parts) {
    const last = groups[groups.length - 1];
    if (p.type === "tool" && !isFileRead(p)) { if (Array.isArray(last)) last.push(p); else groups.push([p]); }
    else groups.push(p);
  }
  const text = m.parts.map((p) => (p.type === "text" ? p.text : "")).filter(Boolean).join("\n\n");
  const empty = !m.parts.some((p) => p.type !== "thinking" || p.text);
  const meta = m.meta;
  const model = models?.find((x) => x.id === meta?.model)?.label ?? meta?.model;
  return (
    <div className="bb-msg bb-assistant">
      {groups.map((g, i) => Array.isArray(g)
        ? <ToolGroup key={g[0].id} tools={g as Extract<Part, { type: "tool" }>[]} toolLabels={toolLabels} live={streaming && i === groups.length - 1} />
        : <PartView key={g.id} p={g} m={m} renderers={renderers} respond={respondFor(m, g)} streaming={streaming && i === groups.length - 1} postMarkdown={postMarkdown} />)}
      {streaming && (empty || isToolTail(m)) && <div className="bb-thinking-dots" aria-label="Working"><BenbotIcon size={18} className="bb-bob" /><span className="bb-dots"><i /><i /><i /></span></div>}
      {!streaming && (
        <div className="bb-msg-actions bb-foot">
          {text && <CopyBtn text={() => text} />}
          {canRetry && <button type="button" className="bb-icon-btn sm" title="Retry" aria-label="Retry" onClick={retry}><IRetry size={14} /></button>}
          {meta && (model || meta.durationMs) && <span className="bb-meta bb-turn-meta" title={meta.costUsd !== undefined ? `≈ $${meta.costUsd.toFixed(4)} · ${meta.inputTokens ?? 0} in / ${meta.outputTokens ?? 0} out tokens` : undefined}>
            {[model, meta.durationMs ? `${(meta.durationMs / 1000).toFixed(1)}s` : "", meta.stopped ? "stopped" : ""].filter(Boolean).join(" · ")}
          </span>}
        </div>
      )}
    </div>
  );
});
const isToolTail = (m: Message) => { const l = m.parts[m.parts.length - 1]; return l?.type === "tool" && l.status !== "running" && l.status !== "awaiting"; };

function PartView({ p, m, renderers, respond, streaming, postMarkdown }: { p: Part; m: Message; renderers: Renderers; respond?: (v: unknown, s: string) => void; streaming: boolean; postMarkdown?: (html: string) => string }) {
  if (p.type === "text") return <Markdown text={p.text} streaming={streaming} postMarkdown={postMarkdown} />;
  if (p.type === "thinking") return <Thinking text={p.text} live={streaming} />;
  if (p.type === "error") return <div className="bb-error inline"><IAlert size={14} /><span>{p.text}</span></div>;
  if (p.type === "tool") return <ReadCard p={p} />;
  if (p.type === "ui") {
    const R = renderers[p.kind];
    return <div className="bb-ui" data-kind={p.kind}>{R ? <R data={p.data} id={p.id} response={p.response} respond={respond} /> : <UnknownCard kind={p.kind} data={p.data} />}</div>;
  }
  void m;
  return null;
}

const Markdown = memo(function Markdown({ text, streaming, postMarkdown }: { text: string; streaming?: boolean; postMarkdown?: (html: string) => string }) {
  const html = useMemo(() => { const base = renderMarkdown(text); return postMarkdown ? postMarkdown(base) : base; }, [text, postMarkdown]);
  const root = useRef<HTMLDivElement>(null);
  useSmartLinks(root, streaming ? "" : html); // fill in fetched titles once the text settles
  return (
    <div ref={root} className={`bb-md ${streaming ? "is-streaming" : ""}`} dangerouslySetInnerHTML={{ __html: html }}
      onClick={(e) => {
        const b = (e.target as HTMLElement).closest("[data-bb-copy]");
        if (!b) return;
        const code = b.closest(".bb-code")?.querySelector("code")?.textContent ?? "";
        navigator.clipboard.writeText(code).then(() => { b.textContent = "Copied"; setTimeout(() => (b.textContent = "Copy"), 1200); });
      }} />
  );
});

function Thinking({ text, live }: { text: string; live: boolean }) {
  const [open, setOpen] = useState(false);
  if (!text.trim() && !live) return null;
  return (
    <div className={`bb-think ${open ? "is-open" : ""}`}>
      <button type="button" className="bb-think-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <IBrain size={13} /><span className={live ? "bb-shimmer" : ""}>{live ? "Thinking…" : "Thought process"}</span><IChevronRight size={12} className="bb-chev" />
      </button>
      {open && <div className="bb-think-body">{text}</div>}
    </div>
  );
}

// ---------------- tools ----------------

const isFileRead = (p: Part) => p.type === "tool" && p.name === "Read";
const human = (s: string) => { const t = s.replace(/^mcp__.+?__/, "").replace(/[_-]+/g, " ").trim(); return t.charAt(0).toUpperCase() + t.slice(1); };
const host = (u: unknown) => { try { return new URL(String(u)).hostname.replace(/^www\./, ""); } catch { return String(u ?? ""); } };
const first = (o: Record<string, unknown>) => {
  for (const k of ["title", "name", "query", "text", "task", "id", "project", "account"]) if (typeof o[k] === "string" && o[k]) return String(o[k]);
  return "";
};

const VERBS: [RegExp, string][] = [
  [/^search/, "Searched"], [/^(read|view|open)/, "Read"], [/^list/, "Listed"], [/^(get|fetch|lookup|find)/, "Looked up"],
  [/^download/, "Downloaded"], [/^(send|post)/, "Sent"], [/^reply/, "Replied"], [/^forward/, "Forwarded"], [/^schedule/, "Scheduled"],
  [/^create/, "Created"], [/^(update|edit)/, "Updated"], [/^add/, "Added"], [/^(delete|trash|remove)/, "Deleted"], [/^share/, "Shared"],
  [/^(label|unlabel|mark|unmark|apply)/, "Labeled"], [/^respond/, "Responded"], [/^suggest/, "Suggested"], [/^copy/, "Copied"],
  [/^transition/, "Moved"], [/^execute/, "Ran"],
];
const READ_VERB = /^(Searched|Read|Listed|Looked up|Downloaded)$/;
const detailOf = (i: Record<string, unknown>) => {
  for (const k of ["keywords", "query", "natural_language_query", "q", "jql", "cql", "title", "name", "subject", "url", "issueIdOrKey", "file_id", "fileId", "documentId", "canvas_id", "channel_id", "id"]) {
    const v = i[k];
    if (Array.isArray(v) && v.length) return v.join(" ");
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return first(i);
};

/** A connector tool as an action: "Searched Slack", "Read Slack file", "Created Calendar event". */
function connectorAction(name: string, i: Record<string, unknown>): ToolLabel | null {
  const svc = toolService(name);
  if (!svc) return null;
  const words = name.replace(/^mcp__.+?__/, "").replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase()
    .replace(new RegExp(`^${svc.service}_|^slack_`), "").split(/[_-]+/).filter(Boolean);
  const verbHit = VERBS.find(([re]) => re.test(words[0] ?? ""));
  const verb = verbHit?.[1] ?? human(words[0] ?? "Used");
  const noise = new Set(["public", "and", "private", "jira", "confluence", "using", "content", "user", "my", svc.service, svc.serviceName.toLowerCase()]);
  const obj = words.slice(1).filter((w) => !noise.has(w)).join(" ");
  const label = verb === "Searched" ? `Searched ${svc.serviceName}${obj && !/^(threads?|messages?|events?|files?|issues?)$/.test(obj) ? ` ${obj}` : ""}`
    : `${verb} ${svc.serviceName}${obj ? ` ${obj}` : ""}`;
  return { label, detail: detailOf(i), favicon: svc.favicon, kind: READ_VERB.test(verb) ? "context" : "action" };
}

export function describeTool(name: string, input: unknown, labels?: ToolLabeler): Required<Pick<ToolLabel, "label">> & ToolLabel {
  const i = (input ?? {}) as Record<string, unknown>;
  const custom = labels?.(name, i);
  if (custom) return custom;
  switch (name) {
    case "Read": return { label: "Read", detail: String(i.file_path ?? "").split("/").pop(), icon: <IFile size={13} />, kind: "context" };
    case "Glob": return { label: "Found files", detail: String(i.pattern ?? ""), icon: <ISearch size={13} />, kind: "context" };
    case "Grep": return { label: "Searched files", detail: String(i.pattern ?? ""), icon: <ISearch size={13} />, kind: "context" };
    case "WebSearch": return { label: "Searched the web", detail: String(i.query ?? ""), icon: <IGlobe size={13} />, kind: "context" };
    case "WebFetch": return { label: "Read", detail: host(i.url), icon: <ILink size={13} />, kind: "context", ...(host(i.url) && { favicon: `host:${host(i.url)}` }) };
    case "Bash": return { label: "Ran", detail: String(i.command ?? "").slice(0, 80), icon: <ITool size={13} /> };
  }
  const conn = connectorAction(name, i);
  if (conn) return { ...conn, icon: conn.kind === "context" ? <IBook size={13} /> : <ITool size={13} /> } as ToolLabel;
  const short = name.replace(/^mcp__.+?__/, "");
  const ctx = /^(get|list|search|read|find|preview|fetch|lookup|query)/i.test(short);
  return { label: human(name), detail: first(i), icon: ctx ? <IBook size={13} /> : <ITool size={13} />, kind: ctx ? "context" : "action" };
}

/** The chip's icon: the service favicon when there is one, else the glyph. */
const ToolIcon = ({ d }: { d: ToolLabel }) => (
  <span className="bb-tool-ic"><Favicon k={d.favicon} fallback={d.icon ?? <ITool size={13} />} /></span>
);

function ToolGroup({ tools, toolLabels, live }: { tools: Extract<Part, { type: "tool" }>[]; toolLabels?: ToolLabeler; live: boolean }) {
  const [open, setOpen] = useState(false);
  const busy = tools.some((t) => t.status === "running" || t.status === "awaiting");
  if (tools.length < 3 || busy || live) return <div className="bb-tools">{tools.map((t) => <ToolRow key={t.id} p={t} labels={toolLabels} />)}</div>;
  const ds = tools.map((t) => describeTool(t.name, t.input, toolLabels));
  const ctx = ds.filter((d) => d.kind === "context").length;
  const failed = tools.filter((t) => t.status === "error" || t.status === "denied").length;
  const favs = [...new Set(ds.map((d) => d.favicon).filter(Boolean))].slice(0, 4) as string[];
  return (
    <div className={`bb-tools bb-tool-group ${open ? "is-open" : ""}`}>
      <button type="button" className="bb-tool" onClick={() => setOpen(!open)} aria-expanded={open}>
        {favs.length
          ? <span className="bb-tool-stack">{favs.map((k) => <span key={k} className="bb-tool-ic"><Favicon k={k} fallback={<ITool size={12} />} /></span>)}</span>
          : <span className="bb-tool-ic"><ITool size={13} /></span>}
        <span className="bb-tool-label">Used {tools.length} tools</span>
        <span className="bb-tool-detail">{[ctx && `${ctx} lookup${ctx > 1 ? "s" : ""}`, tools.length - ctx && `${tools.length - ctx} action${tools.length - ctx > 1 ? "s" : ""}`, failed && `${failed} failed`].filter(Boolean).join(" · ")}</span>
        <IChevronRight size={12} className="bb-chev" />
      </button>
      {open && <div className="bb-tool-kids">{tools.map((t) => <ToolRow key={t.id} p={t} labels={toolLabels} />)}</div>}
    </div>
  );
}

function ToolRow({ p, labels }: { p: Extract<Part, { type: "tool" }>; labels?: ToolLabeler }) {
  const [open, setOpen] = useState(false);
  const d = describeTool(p.name, p.input, labels);
  const input = useMemo(() => JSON.stringify(p.input, null, 2), [p.input]);
  return (
    <div className={`bb-tool-wrap ${open ? "is-open" : ""} st-${p.status}`}>
      <button type="button" className={`bb-tool ${d.kind === "context" ? "is-ctx" : "is-action"}`} onClick={() => setOpen(!open)} aria-expanded={open}
        title={[d.label, d.detail].filter(Boolean).join(" · ")}>
        <ToolIcon d={d} />
        <span className="bb-tool-label">{d.label}</span>
        {d.detail && <span className="bb-tool-detail">{d.detail}</span>}
        <StatusIcon s={p.status} />
        <IChevronRight size={12} className="bb-chev" />
      </button>
      {open && (
        <div className="bb-tool-body">
          <div className="bb-tool-sec">Input</div><pre className="bb-pre">{input}</pre>
          {p.output !== undefined && <><div className="bb-tool-sec">{p.status === "error" ? "Error" : "Result"}</div><pre className="bb-pre">{p.output || "(empty)"}</pre></>}
          {p.images?.map((src, i) => <img key={i} src={src} alt="" className="bb-tool-img" />)}
        </div>
      )}
    </div>
  );
}

function StatusIcon({ s }: { s: string }) {
  if (s === "running") return <span className="bb-spin" aria-label="Running" />;
  if (s === "awaiting") return <span className="bb-tool-st warn"><IShield size={12} />Needs OK</span>;
  if (s === "error") return <span className="bb-tool-st bad"><IAlert size={12} /></span>;
  if (s === "denied") return <span className="bb-tool-st">Skipped</span>;
  return null;
}

/** Built-in Read calls render as file cards. */
function ReadCard({ p }: { p: Extract<Part, { type: "tool" }> }) {
  const i = (p.input ?? {}) as { file_path?: string; offset?: number; limit?: number };
  const off = i.offset ?? 1;
  const lines = i.limit ? `${off}-${off + i.limit - 1}` : i.offset ? `${off}+` : undefined;
  const snippet = p.output?.replace(/^\s*\d+[→\t]/gm, "");
  return <FileCard path={i.file_path ?? "file"} lines={lines} snippet={snippet} action={p.status === "running" ? "Reading" : "Read"} note={p.status === "error" ? p.output : undefined} />;
}

// ---------------- permissions ----------------

function Permission({ req, toolLabels, decide }: { req: PermissionRequest; toolLabels?: ToolLabeler; decide: Benbot["decide"] }) {
  const d = describeTool(req.tool, req.input, toolLabels);
  const fields = Object.entries((req.input ?? {}) as Record<string, unknown>).filter(([, v]) => v !== undefined && v !== null && v !== "").slice(0, 6);
  return (
    <div className="bb-perm" role="alertdialog" aria-label="Permission needed">
      <div className="bb-perm-head"><IShield size={16} /><span>{req.title ?? <>Allow <b>{d.label}</b>{d.detail ? <> · {d.detail}</> : null}?</>}</span></div>
      {req.description && <div className="bb-meta">{req.description}</div>}
      {!!fields.length && <dl className="bb-perm-fields">{fields.map(([k, v]) => <div key={k}><dt>{k.replace(/_/g, " ")}</dt><dd>{typeof v === "string" ? v : JSON.stringify(v)}</dd></div>)}</dl>}
      <div className="bb-actions">
        <button type="button" className="bb-btn" onClick={() => decide(req.id, "deny")}>Deny</button>
        <span className="bb-grow" />
        <button type="button" className="bb-btn" onClick={() => decide(req.id, "always")} title="Don't ask again for this tool in this chat">Always allow</button>
        <button type="button" className="bb-btn primary" autoFocus onClick={() => decide(req.id, "allow")}>Allow</button>
      </div>
    </div>
  );
}

// ---------------- code-change mode ----------------

/**
 * ask_approval: an Edit/Write in code-change mode, as the diff the server computed from the real tool input.
 * Apply / Reject only (no "always allow": every change is reviewed).
 */
function ApprovalCard({ req, decide }: { req: PermissionRequest; decide: Benbot["decide"] }) {
  const c = req.code!;
  const lines = c.diff.split("\n");
  return (
    <div className="bb-perm bb-approval" role="alertdialog" aria-label="Approve code change">
      <div className="bb-perm-head"><ICode size={16} /><span>{c.created ? "Create" : "Change"} <b>{c.file}</b>?</span>
        <span className="bb-grow" /><span className="bb-diffstat"><b className="add">+{c.added}</b> <b className="del">−{c.removed}</b></span></div>
      <pre className="bb-diff" aria-label="Diff">{lines.slice(2).map((l, i) => (
        <span key={i} className={l.startsWith("@@") ? "hunk" : l[0] === "+" ? "add" : l[0] === "-" ? "del" : ""}>{l || " "}{"\n"}</span>
      ))}</pre>
      <div className="bb-actions">
        <button type="button" className="bb-btn" onClick={() => decide(req.id, "deny")}>Reject</button>
        <span className="bb-grow" />
        <button type="button" className="bb-btn primary" autoFocus onClick={() => decide(req.id, "allow")}>Apply</button>
      </div>
    </div>
  );
}

/** ask_code_mode: the model asks to turn on code-change mode for the user's request; only the user's click does. */
function CodeModeCard({ data, response, respond }: RendererProps<{ summary?: string }, { enable: boolean }>) {
  const locked = !!response || !respond;
  return (
    <div className={`bb-card bb-codemode ${locked ? "is-locked" : ""}`}>
      <div className="bb-card-title"><ICode size={15} /><span>Turn on code-change mode?</span></div>
      <div className="bb-codemode-body">
        {data.summary && <p><b>To do:</b> {data.summary}</p>}
        <p className="bb-meta">benbot will read and edit this app&apos;s code. You approve each change as a diff, the app is checked and reloaded after,
          and Slack, email, notes and task tools are off while it&apos;s on.</p>
        {response ? <p className="bb-meta">{response.enable ? "Turned on." : "Left off."}</p> : (
          <div className="bb-actions">
            <button type="button" className="bb-btn" disabled={locked} onClick={() => respond?.({ enable: false }, "Not now")}>Not now</button>
            <span className="bb-grow" />
            <button type="button" className="bb-btn primary" disabled={locked} onClick={() => respond?.({ enable: true }, "Turn on code-change mode")}>Turn on code-change mode</button>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------- composer ----------------

type ComposerHandle = { focus: () => void; addFiles: (f: FileList | File[]) => void };
const COMMANDS = [{ c: "new", d: "Start a new chat" }, { c: "clear", d: "Start a new chat" }, { c: "history", d: "Browse past chats" }];

function Composer({ ref, bot, context, skills, placeholder, onCommand }: {
  ref: React.Ref<ComposerHandle>; bot: Benbot; context: ContextItem[]; skills: SkillCommand[]; placeholder: string; onCommand: (c: string) => boolean;
}) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<OutgoingFile[]>([]);
  const [dropped, setDropped] = useState<string[]>([]); // context ids the user removed
  const ta = useRef<HTMLTextAreaElement>(null);
  const fileIn = useRef<HTMLInputElement>(null);
  // Staged items (right-click → Ask, selections) come first and replace an ambient item with the same id.
  const staged = bot.staged?.context ?? [];
  const ctx = [...staged, ...context.filter((c) => !staged.some((s) => s.id === c.id))].filter((c) => !dropped.includes(c.id));

  const addFiles = useCallback(async (list: FileList | File[]) => {
    const arr = [...list].filter((f) => f.size <= 8 * 1024 * 1024).slice(0, 8);
    if (arr.length < [...list].length) alert("Some files were skipped (8 MB max each, 8 at a time).");
    const out = await filesToOutgoing(arr);
    setFiles((f) => [...f, ...out].slice(0, 8));
  }, []);
  useEffect(() => {
    if (typeof ref === "function") ref({ focus: () => ta.current?.focus(), addFiles });
    else if (ref) (ref as React.RefObject<ComposerHandle>).current = { focus: () => ta.current?.focus(), addFiles };
  }, [ref, addFiles]);
  useEffect(() => { setDropped([]); }, [bot.chatId]);
  // Each tab keeps its own unsent draft and files. A draft tab renamed by the server keeps its draft (same tab, new key).
  const drafts = useRef(new Map<string, { text: string; files: OutgoingFile[] }>());
  const cur = useRef({ key: bot.tabKey, text, files });
  useEffect(() => {
    const prev = cur.current;
    if (prev.key !== bot.tabKey) {
      const renamed = prev.key.startsWith("new:") && !bot.tabs.some((t) => t.key === prev.key) && !drafts.current.has(bot.tabKey);
      if (!renamed) {
        drafts.current.set(prev.key, { text: prev.text, files: prev.files });
        const d = drafts.current.get(bot.tabKey);
        drafts.current.delete(bot.tabKey);
        setText(d?.text ?? ""); setFiles(d?.files ?? []);
      }
    }
    for (const k of drafts.current.keys()) if (!bot.tabs.some((t) => t.key === k)) drafts.current.delete(k);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bot.tabKey]);
  cur.current = { key: bot.tabKey, text, files };
  // A new stage: take its draft (if any), un-drop its items, and focus.
  const stagedKey = bot.staged?.key;
  useEffect(() => {
    if (!bot.staged) return;
    const ids = bot.staged.context.map((c) => c.id);
    setDropped((d) => d.filter((x) => !ids.includes(x)));
    if (bot.staged.text !== undefined) setText(bot.staged.text);
    requestAnimationFrame(() => { const el = ta.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stagedKey]);
  useLayoutEffect(() => {
    const el = ta.current; if (!el) return;
    el.style.height = "auto"; el.style.height = Math.min(el.scrollHeight, 220) + "px";
  }, [text]);

  const allCommands = useMemo(
    () => [...COMMANDS, ...skills.map((s) => ({ c: s.name, d: s.description, skill: true as const }))],
    [skills],
  );
  const cmd = /^\/(\w*)$/.exec(text.trim())?.[1];
  const cmdMatches = cmd !== undefined ? allCommands.filter((x) => x.c.startsWith(cmd)) : [];

  const submit = () => {
    const t = text.trim();
    const m = /^\/(\w+)(?:\s+([\s\S]*))?$/.exec(t);
    const skill = m && skills.find((s) => s.name === m[1]);
    if (!bot.busy && skill) {
      bot.send(m[2]?.trim() ?? "", { attachments: files, context: ctx, skill: skill.name });
      setText(""); setFiles([]); bot.clearStaged();
      return;
    }
    if (!bot.busy && m && !m[2] && onCommand(m[1])) { setText(""); return; }
    if (!t && !files.length) return;
    (bot.busy ? bot.steer : bot.send)(t, { attachments: files, context: ctx });
    setText(""); setFiles([]); bot.clearStaged();
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (cmdMatches.length === 1 && cmd !== cmdMatches[0].c) { setText("/" + cmdMatches[0].c); return; }
      submit();
    } else if (e.key === "Escape" && bot.busy) { e.preventDefault(); bot.stop(); }
    else if (e.key === "ArrowUp" && !text) {
      const last = [...bot.messages].reverse().find((m) => m.role === "user" && !m.answers)?.parts.find((p) => p.type === "text");
      if (last?.type === "text") { e.preventDefault(); setText(last.text); }
    }
  };
  const onPaste = (e: ClipboardEvent) => {
    const fs = [...e.clipboardData.files];
    if (fs.length) { e.preventDefault(); addFiles(fs); }
  };

  return (
    <div className="bb-composer-wrap">
      {!!cmdMatches.length && (
        <div className="bb-cmds" role="listbox">{cmdMatches.map((x) => (
          <button key={x.c} type="button" role="option" aria-selected={false} className="bb-cmd" onMouseDown={(e) => {
            e.preventDefault();
            if ("skill" in x) { setText("/" + x.c + " "); requestAnimationFrame(() => ta.current?.focus()); }
            else { setText(""); onCommand(x.c); }
          }}>
            <b>/{x.c}</b><span className="bb-meta">{x.d}</span>
          </button>
        ))}</div>
      )}
      {bot.codeMode && (
        <div className="bb-code-banner" role="status"><ICode size={13} /><span><b>Code-change mode</b> · benbot can edit this app&apos;s code (you approve each diff). Slack, email, notes and task tools are off.</span>
          <button type="button" className="bb-icon-btn sm" aria-label="Turn off code-change mode" onClick={() => bot.setCodeMode(false)}><IX size={12} /></button></div>
      )}
      <form className={`bb-composer ${bot.busy ? "is-busy" : ""} ${bot.codeMode ? "is-code" : ""}`} onSubmit={(e) => { e.preventDefault(); submit(); }} onClick={(e) => { if (e.target === e.currentTarget) ta.current?.focus(); }}>
        {!!ctx.length && (
          <div className="bb-ctx-chips">{ctx.map((c) => (
            <span key={c.id} className={`bb-ctx-chip ${c.pinned ? "is-pinned" : ""}`} title={`${c.label}\n\n${c.pinned ? "You attached this." : "What you're looking at."} Sent with your message.`}>
              {c.kind && <b>{c.kind}</b>}<span className="bb-ctx-label">{c.label}</span>
              <button type="button" aria-label={`Don't include ${c.label}`} onClick={() => setDropped((d) => [...d, c.id])}><IX size={11} /></button>
            </span>
          ))}</div>
        )}
        {!!files.length && (
          <div className="bb-atts">{files.map((f, i) => (
            <span key={i} className={f.preview ? "bb-att-img" : "bb-att-file"}>
              {f.preview ? <img src={f.preview} alt={f.name} /> : <><IFile size={14} /><span>{f.name}</span></>}
              <button type="button" className="bb-att-x" aria-label={`Remove ${f.name}`} onClick={() => setFiles((x) => x.filter((_, j) => j !== i))}><IX size={11} /></button>
            </span>
          ))}</div>
        )}
        <textarea ref={ta} value={text} rows={1} placeholder={placeholder} aria-label="Message"
          onChange={(e) => setText(e.target.value)} onKeyDown={onKey} onPaste={onPaste} />
        <div className="bb-composer-bar">
          <Btn label="Attach files" onClick={() => fileIn.current?.click()}><IClip /></Btn>
          {bot.info?.code && (
            <Btn label={bot.codeMode ? "Code-change mode is on (click to turn off)" : "Code-change mode: let benbot edit this app's code"}
              active={bot.codeMode} className={bot.codeMode ? "bb-code-on" : ""} onClick={() => bot.setCodeMode(!bot.codeMode)}><ICode /></Btn>
          )}
          <label className="bb-model">
            <span className="sr-only">Permissions</span>
            <select value={bot.permMode} onChange={(e) => bot.setPermMode(e.target.value as "bypass" | "ask")} aria-label="Permissions" title="Bypass runs tools without asking. Ask shows an approval card for risky ones.">
              <option value="bypass">Bypass</option>
              <option value="ask">Ask first</option>
            </select>
            <IChevronDown size={12} />
          </label>
          <input ref={fileIn} type="file" multiple hidden accept="image/png,image/jpeg,image/gif,image/webp,application/pdf,text/*,.md,.json,.csv,.ts,.tsx,.js,.py,.yaml,.yml"
            onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} />
          {bot.info && bot.info.models.length > 1 && (
            <label className="bb-model">
              <span className="sr-only">Model</span>
              <select value={bot.model} onChange={(e) => bot.setModel(e.target.value)} aria-label="Model">
                {bot.info.models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
              </select>
              <IChevronDown size={12} />
            </label>
          )}
          <span className="bb-grow" />
          {bot.busy && (text.trim() || files.length)
            ? <button className="bb-send" title="Steer: stop and send (Enter)" aria-label="Steer"><IArrowUp size={16} strokeWidth={2.5} /></button>
            : bot.busy
            ? <button type="button" className="bb-send is-stop" onClick={() => bot.stop()} title="Stop (Esc)" aria-label="Stop"><ISquare size={12} /></button>
            : <button className="bb-send" disabled={!text.trim() && !files.length} title="Send (Enter)" aria-label="Send"><IArrowUp size={16} strokeWidth={2.5} /></button>}
        </div>
      </form>
      <div className="bb-hint">Enter to send · Shift+Enter for a new line · <b>/</b> for commands</div>
    </div>
  );
}

// ---------------- history ----------------

const ago = (t: number) => {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d ago`;
  return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

function History({ bot, onOpen }: { bot: Benbot; onOpen: (id: string) => void }) {
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const list = bot.chats.filter((c) => c.title.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="bb-history">
      <div className="bb-search"><ISearch size={14} /><input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search chats" aria-label="Search chats" /></div>
      {!list.length && <div className="bb-meta bb-pad">{bot.chats.length ? "No chats match." : "No chats yet."}</div>}
      <ul>
        {list.map((c) => (
          <li key={c.id} className={c.id === bot.chatId ? "is-current" : ""}>
            {editing === c.id ? (
              <form className="bb-rename" onSubmit={(e) => { e.preventDefault(); const t = new FormData(e.currentTarget).get("t") as string; if (t.trim()) bot.renameChat(c.id, t.trim()); setEditing(null); }}>
                <input name="t" defaultValue={c.title} autoFocus onBlur={(e) => e.currentTarget.form?.requestSubmit()} onKeyDown={(e) => { if (e.key === "Escape") setEditing(null); }} />
              </form>
            ) : (
              <button type="button" className="bb-hist-item" onClick={() => onOpen(c.id)}>
                <span className="bb-hist-title">
                  {c.running ? <span className="bb-spin" aria-label="Answering" /> : c.unread && <span className="bb-unread" aria-label="New reply" />}
                  <span className="bb-hist-text">{c.title}</span>
                </span>
                <span className="bb-meta">{c.waiting ? <b className="bb-hist-wait">Needs your approval</b> : c.running ? "Answering…" : `${ago(c.updated)} · ${Math.ceil(c.count / 2)} message${c.count > 2 ? "s" : ""}`}</span>
              </button>
            )}
            <span className="bb-hist-actions">
              <Btn label="Rename" onClick={() => setEditing(c.id)}><IPencil size={14} /></Btn>
              {confirm === c.id
                ? <button type="button" className="bb-btn danger sm" onClick={() => { bot.deleteChat(c.id); setConfirm(null); }} onBlur={() => setConfirm(null)} autoFocus>Delete</button>
                : <Btn label="Delete" onClick={() => setConfirm(c.id)} className="danger"><ITrash size={14} /></Btn>}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
