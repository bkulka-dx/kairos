"use client";
// Client state for benbot: history, the open chat, streaming turns, permission prompts.
// Several chats can answer at once. Each chat has its own session (messages, stream, status, approvals, code mode); the
// panel shows one of them, and switching chats never stops the others. A chat started in the panel lives under a draft
// key ("new:1") until the server names it. Turns that keep running server-side after a reload are polled until they land.
// Chats open in tabs: `tabs` is the ordered list of open session keys (the host renders them), the shown one is `tabKey`.
// Opening a chat from history focuses its tab or opens a new one; the open tabs are remembered across reloads.
import { useCallback, useEffect, useRef, useState } from "react";
import type { AugmentLevel, BenbotInfo, Chat, ChatSummary, ContextItem, Message, Part, PermissionRequest, StreamEvent, TurnRequest } from "../protocol";

export type OutgoingFile = { name: string; mime: string; data: string; preview?: string; size: number };
export type SendOptions = { attachments?: OutgoingFile[]; context?: ContextItem[]; respond?: TurnRequest["respond"]; codeMode?: boolean; skill?: string };
/** Context and/or a draft the host app puts into the composer (e.g. right-click → Ask). `key` changes on every stage. */
export type Staged = { key: number; context: ContextItem[]; text?: string };

const readFile = (f: File) => new Promise<OutgoingFile>((res, rej) => {
  const r = new FileReader();
  r.onload = () => {
    const url = String(r.result);
    res({ name: f.name || "pasted", mime: f.type || guessMime(f.name), data: url.slice(url.indexOf(",") + 1), preview: f.type.startsWith("image/") ? url : undefined, size: f.size });
  };
  r.onerror = () => rej(r.error);
  r.readAsDataURL(f);
});
const guessMime = (n: string) => /\.pdf$/i.test(n) ? "application/pdf" : /\.(png|jpe?g|gif|webp)$/i.test(n) ? `image/${n.split(".").pop()!.toLowerCase().replace("jpg", "jpeg")}` : "text/plain";
export const filesToOutgoing = (files: FileList | File[]) => Promise.all([...files].map(readFile));

function apply(msgs: Message[], assistantId: string, e: StreamEvent): Message[] {
  const i = msgs.findIndex((m) => m.id === assistantId);
  if (i < 0) return msgs;
  const m = msgs[i];
  let parts = m.parts;
  const upd = (id: string, fn: (p: Part) => Part) => { parts = parts.map((p) => (p.id === id ? fn(p) : p)); };
  if (e.t === "part") parts = parts.some((p) => p.id === e.part.id) ? parts : [...parts, e.part];
  else if (e.t === "delta") upd(e.id, (p) => (p.type === "text" || p.type === "thinking" ? { ...p, text: p.text + e.text } : p));
  else if (e.t === "tool") upd(e.id, (p) => (p.type === "tool" ? { ...p, status: e.status, ...(e.output !== undefined && { output: e.output }), ...(e.images && { images: e.images }) } : p));
  else if (e.t === "done") return msgs.map((x, j) => (j === i ? { ...m, meta: e.meta } : x));
  else return msgs;
  const out = msgs.slice();
  out[i] = { ...m, parts };
  return out;
}

type Session = {
  id: string | null; title: string; messages: Message[];
  busy: boolean; // a turn this tab is streaming
  elsewhere: boolean; // a turn is running that this tab isn't streaming (e.g. started before a reload)
  status: string; error: string; permissions: PermissionRequest[]; codeMode: boolean;
};
const blank = (id: string | null, codeMode = false): Session => ({ id, title: "", messages: [], busy: false, elsewhere: false, status: "", error: "", permissions: [], codeMode });
const isDraft = (k: string) => k.startsWith("new:");

export function useBenbot({ endpoint = "/api/benbot", storageKey = "benbot", augment }: { endpoint?: string; storageKey?: string; augment?: AugmentLevel } = {}) {
  const [info, setInfo] = useState<BenbotInfo | null>(null);
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [sessions, setSessions] = useState<Record<string, Session>>({ "new:0": blank(null) });
  const [viewKey, setViewKey] = useState("new:0");
  const [tabs, setTabsState] = useState<string[]>(["new:0"]);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const [unread, setUnread] = useState<string[]>([]); // chats that finished answering while you were looking at another
  const [model, setModelState] = useState("");
  const [staged, setStaged] = useState<Staged | null>(null);
  const sessRef = useRef(sessions);
  sessRef.current = sessions;
  const viewRef = useRef(viewKey);
  viewRef.current = viewKey;
  const draftSeq = useRef(0);
  const aborts = useRef(new Map<string, AbortController>()); // session key → its live stream

  /** Update the open tabs (synchronously visible through tabsRef) and remember the named ones. */
  const setTabs = useCallback((fn: (t: string[]) => string[]) => {
    const n = fn(tabsRef.current);
    if (n === tabsRef.current) return;
    tabsRef.current = n; setTabsState(n);
    try { localStorage.setItem(storageKey + ":tabs", JSON.stringify(n.filter((k) => !isDraft(k)))); } catch {}
  }, [storageKey]);

  /**
   * Update one session (creating it if a just-opened chat hasn't rendered yet, e.g. newChat() then send()). Functional,
   * so it composes with re-keying a draft once the server names its chat.
   */
  const patch = useCallback((key: string, fn: (s: Session) => Partial<Session>) => setSessions((all) => {
    const cur = all[key] ?? blank(isDraft(key) ? null : key);
    return { ...all, [key]: { ...cur, ...fn(cur) } };
  }), []);

  // Code-change mode: off by default, per chat, set only by the user (toggle or the ask_code_mode card). The chats that
  // have it on are kept for the tab's session so it survives the reload benbot triggers after a change.
  const codeIds = useCallback((): string[] => {
    try { const v = sessionStorage.getItem(storageKey + ":code"); if (!v) return []; return v.startsWith("[") ? JSON.parse(v) : [v]; } catch { return []; }
  }, [storageKey]);
  const setCodeId = useCallback((id: string, on: boolean) => {
    try { const ids = codeIds().filter((x) => x !== id); sessionStorage.setItem(storageKey + ":code", JSON.stringify(on ? [...ids, id] : ids)); } catch {}
  }, [codeIds, storageKey]);

  // Permissions: "bypass" (default) runs tools without asking; "ask" shows approval cards. Remembered per browser.
  const [permMode, setPermModeState] = useState<"bypass" | "ask">("bypass");
  const permRef = useRef<"bypass" | "ask">("bypass");
  permRef.current = permMode;
  useEffect(() => {
    try { if (localStorage.getItem(storageKey + ":perm") === "ask") setPermModeState("ask"); } catch {}
  }, [storageKey]);
  const setPermMode = useCallback((m: "bypass" | "ask") => {
    setPermModeState(m); permRef.current = m;
    try { localStorage.setItem(storageKey + ":perm", m); } catch {}
  }, [storageKey]);

  const api = useCallback(async <T,>(path: string, init?: RequestInit): Promise<T> => {
    const r = await fetch(endpoint + path, { cache: "no-store", ...init, headers: { "content-type": "application/json", ...init?.headers } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
    return j as T;
  }, [endpoint]);

  const refreshChats = useCallback(() => api<ChatSummary[]>("/chats").then(setChats).catch(() => {}), [api]);

  /** (Re)load a chat from the server into its session, unless this tab is streaming it (the stream is fresher). */
  const load = useCallback(async (id: string) => {
    if (aborts.current.has(id)) return true;
    try {
      const c = await api<Chat & { running?: boolean; pending?: PermissionRequest[] }>("/chats/" + id);
      if (aborts.current.has(id)) return true;
      setSessions((all) => ({ ...all, [id]: { ...(all[id] ?? blank(id, codeIds().includes(id))), id, messages: c.messages, title: c.title, elsewhere: !!c.running, permissions: c.pending ?? [] } }));
      return true;
    } catch { return false; }
  }, [api, codeIds]);

  const isEmptyDraft = (k: string) => { const s = sessRef.current[k]; return isDraft(k) && !s?.busy && !s?.messages.length; };

  /** Show `k`, opening a tab for it if it has none: an empty new-chat tab is reused, otherwise it goes right of the shown tab. */
  const showTab = useCallback((k: string) => {
    setTabs((t) => {
      if (t.includes(k)) return t;
      const cur = viewRef.current;
      const i = t.indexOf(cur);
      if (i >= 0 && cur !== k && isEmptyDraft(cur)) return t.map((x) => (x === cur ? k : x));
      return i < 0 ? [...t, k] : [...t.slice(0, i + 1), k, ...t.slice(i + 1)];
    });
    viewRef.current = k; // so a send() right after (e.g. newChat then send) goes to this chat
    setViewKey(k);
    setUnread((u) => u.filter((x) => x !== k));
  }, [setTabs]); // eslint-disable-line react-hooks/exhaustive-deps

  const openChat = useCallback(async (id: string | null) => {
    // A draft key (a new chat still answering, not named yet) just switches to it.
    if (id && isDraft(id)) {
      if (!sessRef.current[id]) return;
      showTab(id);
      try { localStorage.removeItem(storageKey + ":chat"); } catch {}
      return;
    }
    let key = id;
    if (!key) {
      // Reuse an empty new-chat tab if there is one, so "New chat" twice doesn't pile them up.
      key = tabsRef.current.find(isEmptyDraft) ?? "new:" + ++draftSeq.current;
    }
    const k = key;
    showTab(k);
    // Drop sessions nobody needs any more: idle, not in a tab, and reloadable from the server (or empty drafts).
    setSessions((all) => {
      const next: Record<string, Session> = {};
      for (const [kk, s] of Object.entries(all)) if (kk === k || tabsRef.current.includes(kk) || s.busy || s.elsewhere || s.permissions.length || (isDraft(kk) && s.messages.length)) next[kk] = s;
      if (!next[k]) next[k] = id ? blank(id, codeIds().includes(id)) : blank(null);
      else next[k] = { ...next[k], error: "" };
      return next;
    });
    try { id ? localStorage.setItem(storageKey + ":chat", id) : localStorage.removeItem(storageKey + ":chat"); } catch {}
    if (id && !(await load(id))) {
      // Gone (deleted elsewhere): drop its tab.
      setSessions((all) => { const n = { ...all }; delete n[id]; return n; });
      if (viewRef.current === id) { try { localStorage.removeItem(storageKey + ":chat"); } catch {} await closeTabRef.current(id); }
      else setTabs((t) => t.filter((x) => x !== id));
    }
  }, [load, codeIds, storageKey, showTab, setTabs]);

  /** Close a chat's tab (a turn it's running keeps going server-side). The last tab closing leaves one empty new chat. */
  const closeTab = useCallback(async (key: string) => {
    const t = tabsRef.current;
    const i = t.indexOf(key);
    if (i < 0) return;
    const rest = t.filter((x) => x !== key);
    if (!rest.length) {
      const k = "new:" + ++draftSeq.current;
      setTabs(() => [k]);
      setSessions((all) => { const n = { ...all, [k]: blank(null) }; if (!all[key]?.busy) delete n[key]; return n; });
      viewRef.current = k; setViewKey(k);
      try { localStorage.removeItem(storageKey + ":chat"); } catch {}
      return;
    }
    setTabs(() => rest);
    if (viewRef.current === key) await openChat(rest[Math.min(i, rest.length - 1)]);
  }, [openChat, setTabs, storageKey]);
  const closeTabRef = useRef(closeTab);
  closeTabRef.current = closeTab;

  useEffect(() => {
    api<BenbotInfo>("/info").then((i) => {
      setInfo(i);
      let m = "";
      try { m = localStorage.getItem(storageKey + ":model") ?? ""; } catch {}
      setModelState(i.models.some((x) => x.id === m) ? m : i.defaultModel);
    }).catch((e) => patch(viewRef.current, () => ({ error: (e as Error).message })));
    refreshChats();
    let saved: string | null = null, open: string[] = [];
    try {
      saved = localStorage.getItem(storageKey + ":chat");
      const v = JSON.parse(localStorage.getItem(storageKey + ":tabs") ?? "[]");
      if (Array.isArray(v)) open = v.filter((x): x is string => typeof x === "string" && !isDraft(x));
    } catch {}
    if (saved && !open.includes(saved)) open.push(saved);
    if (!open.length) return;
    // Reopen the tabs, showing the last-shown chat; the others load in the background.
    setTabs(() => open);
    const shown = saved ?? open[open.length - 1];
    setSessions((all) => { const n = { ...all }; delete n["new:0"]; return n; });
    void openChat(shown);
    for (const id of open) if (id !== shown) void load(id).then((ok) => { if (!ok) setTabs((t) => t.filter((x) => x !== id)); });
  }, [api, storageKey, refreshChats, openChat, patch, load, setTabs]);

  // Turns running server-side that this tab isn't streaming (started before a reload, or in another tab): poll the list,
  // and the shown chat, until they land. Chats that finish out of sight are marked unread.
  const remote = chats.filter((c) => c.running && !aborts.current.has(c.id)).map((c) => c.id);
  const view = sessions[viewKey] ?? blank(null);
  const pollView = view.elsewhere && view.id ? view.id : null;
  const prevRemote = useRef<string[]>([]);
  useEffect(() => {
    const done = prevRemote.current.filter((id) => !remote.includes(id) && id !== viewRef.current);
    if (done.length) setUnread((u) => [...new Set([...u, ...done])]);
    prevRemote.current = remote;
  }, [remote.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!remote.length && !pollView) return;
    const iv = setInterval(() => { refreshChats(); if (pollView) void load(pollView); }, 2000);
    return () => clearInterval(iv);
  }, [remote.length, pollView, refreshChats, load]);

  const setModel = (m: string) => { setModelState(m); try { localStorage.setItem(storageKey + ":model", m); } catch {} };
  const setCodeMode = useCallback((on: boolean) => {
    const k = viewRef.current;
    patch(k, () => ({ codeMode: on }));
    if (!isDraft(k)) setCodeId(k, on);
  }, [patch, setCodeId]);

  /** benbot changed the app's code: reload the page, after waiting for a restarted server to come back. */
  const reloadApp = useCallback(async (key: string, mode: "client" | "restart", boot?: string) => {
    if (mode === "restart") {
      patch(key, () => ({ busy: true, status: "Restarting the app…" }));
      const end = Date.now() + 5 * 60_000;
      await new Promise((r) => setTimeout(r, 1500));
      while (Date.now() < end) {
        const i = await fetch(endpoint + "/info", { cache: "no-store" }).then((r) => (r.ok ? r.json() as Promise<BenbotInfo> : null)).catch(() => null);
        if (i && (!boot || i.boot !== boot)) break;
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
    location.reload(); // the open chat reopens from localStorage; turns still running in other chats carry on server-side
  }, [endpoint, patch]);

  const send = useCallback(async (text: string, o: SendOptions = {}) => {
    let key = viewRef.current;
    const s0 = sessRef.current[key];
    if (aborts.current.has(key) || s0?.busy) return;
    const ac = new AbortController();
    aborts.current.set(key, ac);
    const tempId = "pending-" + Date.now();
    const optimistic: Message = {
      id: tempId, role: "user", ts: Date.now(), parts: text ? [{ type: "text", id: tempId + "t", text }] : [],
      attachments: o.attachments?.map((a, i) => ({ id: tempId + i, name: a.name, mime: a.mime, size: a.size, kind: a.mime.startsWith("image/") ? "image" : a.mime === "application/pdf" ? "pdf" : "text", url: a.preview })),
      context: o.context?.length ? o.context : undefined,
      ...(o.respond && { answers: { partId: o.respond.partId, kind: "" } }),
    };
    patch(key, (s) => ({
      busy: true, error: "", status: "",
      messages: [...(o.respond ? s.messages.map((m) => ({ ...m, parts: m.parts.map((p) => (p.id === o.respond!.partId && p.type === "ui" ? { ...p, response: o.respond!.value } : p)) })) : s.messages), optimistic],
    }));

    let assistantId = "";
    let reload: "client" | "restart" | null = null;
    const code = o.codeMode ?? !!s0?.codeMode;
    const queue: StreamEvent[] = [];
    let raf = 0;
    const flush = () => {
      raf = 0;
      const evs = queue.splice(0);
      if (evs.length) patch(key, (s) => ({ messages: evs.reduce((acc, e) => apply(acc, assistantId, e), s.messages) }));
    };
    try {
      const body: TurnRequest = {
        chatId: s0?.id ?? (isDraft(key) ? undefined : key), text, model,
        attachments: o.attachments?.map(({ name, mime, data }) => ({ name, mime, data })), context: o.context, respond: o.respond, augment,
        ...(code && { codeMode: true }),
        ...(o.skill && !code && { skill: o.skill }),
        permissions: permRef.current,
      };
      const r = await fetch(endpoint + "/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: ac.signal });
      if (!r.ok || !r.body) throw new Error((await r.json().catch(() => ({}))).error || `Request failed (${r.status})`);
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          const e = JSON.parse(line) as StreamEvent;
          if (e.t === "start") {
            assistantId = e.assistantId;
            const from = key, to = e.chatId;
            if (from !== to) {
              // The server named a new chat: move the draft session (and its stream) to the chat's id.
              aborts.current.delete(from); aborts.current.set(to, ac);
              setSessions((all) => { const n = { ...all, [to]: { ...all[from], id: to } }; delete n[from]; return n; });
              setTabs((t) => (t.includes(from) ? t.map((x) => (x === from ? to : x)) : t));
              if (viewRef.current === from) {
                viewRef.current = to; setViewKey(to);
                try { localStorage.setItem(storageKey + ":chat", to); } catch {}
              }
              key = to;
              refreshChats(); // so it's listed (and counted as answering) right away
            }
            if (code) setCodeId(to, true);
            patch(key, (s) => ({ title: e.title, messages: [...s.messages.filter((m) => m.id !== tempId), e.user, { id: e.assistantId, role: "assistant", ts: Date.now(), parts: [], meta: { model } }] }));
          } else if (e.t === "permission") patch(key, (s) => ({ permissions: [...s.permissions, e.req] }));
          else if (e.t === "permission_done") patch(key, (s) => ({ permissions: s.permissions.filter((x) => x.id !== e.id) }));
          else if (e.t === "status") patch(key, () => ({ status: e.text }));
          else if (e.t === "error") patch(key, () => ({ error: e.text }));
          else if (e.t === "reload") reload = e.mode;
          else {
            if (e.t !== "delta") patch(key, (s) => (s.status ? { status: "" } : {}));
            queue.push(e);
            if (!raf) raf = requestAnimationFrame(flush);
          }
        }
      }
    } catch (e) {
      const err = ac.signal.aborted ? "" : (e as Error).message || "Couldn't reach benbot";
      patch(key, (s) => ({ messages: s.messages.filter((m) => m.id !== tempId), ...(err && { error: err }) }));
    } finally {
      if (raf) cancelAnimationFrame(raf);
      flush();
      aborts.current.delete(key);
      patch(key, () => ({ busy: false, elsewhere: false, status: "", permissions: [] }));
      if (viewRef.current !== key && !ac.signal.aborted) setUnread((u) => (u.includes(key) ? u : [...u, key]));
      refreshChats();
      if (reload) void reloadApp(key, reload, info?.boot);
    }
  }, [endpoint, model, refreshChats, storageKey, augment, info?.boot, patch, setCodeId, reloadApp, setTabs]);

  /** Put context items (pinned) and/or a draft into the composer. Items with the same id replace earlier staged ones; `replace` drops all earlier ones. */
  const stage = useCallback((o: { context?: ContextItem[]; text?: string; replace?: boolean }) => setStaged((cur) => {
    const add = (o.context ?? []).map((c) => ({ ...c, pinned: true }));
    const keep = o.replace ? [] : (cur?.context ?? []).filter((c) => !add.some((a) => a.id === c.id));
    return { key: (cur?.key ?? 0) + 1, context: [...keep, ...add], text: o.text };
  }), []);

  /** Stop the shown chat's turn (or `id`'s). The other chats keep going. */
  const stop = useCallback((id?: string) => {
    const key = id ?? viewRef.current;
    const chatId = sessRef.current[key]?.id;
    if (chatId) fetch(endpoint + "/stop", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chatId }) }).catch(() => {});
    setTimeout(() => aborts.current.get(chatId ?? key)?.abort(), 1500); // give the server a moment to save the partial answer
  }, [endpoint]);

  /** Steer a running turn: stop it (the partial answer is kept), wait for it to land, then send the new message. */
  const steer = useCallback(async (text: string, o: SendOptions = {}) => {
    const key = viewRef.current;
    stop(key);
    const id = sessRef.current[key]?.id;
    const end = Date.now() + 15_000;
    while (Date.now() < end) {
      await new Promise((r) => setTimeout(r, 150));
      if (aborts.current.has(id ?? key)) continue;
      const c = id ? await api<{ running?: boolean }>("/chats/" + id).catch(() => null) : null;
      if (!c?.running) break;
    }
    if (viewRef.current !== (id ?? key)) return;
    patch(viewRef.current, () => ({ elsewhere: false }));
    await send(text, o);
  }, [stop, api, send, patch]);

  const decide = useCallback((id: string, decision: "allow" | "always" | "deny") => {
    setSessions((all) => {
      const n = { ...all };
      for (const [k, s] of Object.entries(all)) if (s.permissions.some((p) => p.id === id)) n[k] = { ...s, permissions: s.permissions.filter((p) => p.id !== id) };
      return n;
    });
    api("/permission", { method: "POST", body: JSON.stringify({ id, decision }) }).catch((e) => patch(viewRef.current, () => ({ error: (e as Error).message })));
  }, [api, patch]);

  const deleteChat = useCallback(async (id: string) => {
    await api("/chats/" + id, { method: "DELETE" }).catch(() => {});
    aborts.current.get(id)?.abort();
    setUnread((u) => u.filter((x) => x !== id));
    await closeTab(id);
    setSessions((all) => { const n = { ...all }; delete n[id]; return n; });
    refreshChats();
  }, [api, closeTab, refreshChats]);

  const renameChat = useCallback(async (id: string, t: string) => {
    await api("/chats/" + id, { method: "PATCH", body: JSON.stringify({ title: t }) }).catch(() => {});
    patch(id, () => ({ title: t }));
    refreshChats();
  }, [api, refreshChats, patch]);

  // The history list, with live state from this tab's streams folded in (they're fresher than the last /chats).
  const live = (id: string) => sessions[id];
  const chatList = chats.map((c) => {
    const s = live(c.id);
    const running = !!(s?.busy || s?.elsewhere || c.running);
    return { ...c, running, waiting: !!(s?.permissions.length || (running && c.waiting)), unread: unread.includes(c.id) };
  });
  // A brand-new chat that's answering but not in /chats yet.
  const drafts = Object.entries(sessions).filter(([k, s]) => isDraft(k) && s.busy).map(([k, s]) => ({ id: k, title: s.messages[0]?.parts.find((p) => p.type === "text")?.text.slice(0, 60) || "New chat", running: true, waiting: false }));
  /** Chats answering right now, other than the shown one. */
  const others = [...chatList.filter((c) => c.running), ...drafts].filter((c) => c.id !== viewKey);
  /** The open tabs, in order, with what each needs shown (title, answering, waiting on approval, new reply). */
  const tabList = tabs.map((k) => {
    const s = sessions[k];
    const c = isDraft(k) ? undefined : chatList.find((x) => x.id === k);
    const title = s?.title || c?.title || s?.messages[0]?.parts.find((p) => p.type === "text")?.text.slice(0, 60) || "New chat";
    const running = !!(s?.busy || s?.elsewhere || c?.running);
    return { key: k, id: isDraft(k) ? null : k, title, running, waiting: !!(s?.permissions.length || c?.waiting), unread: unread.includes(k) };
  });

  return {
    info, chats: chatList, chatId: view.id, title: view.title, messages: view.messages, busy: view.busy || view.elsewhere,
    status: view.status, error: view.error, permissions: view.permissions, model, staged, codeMode: view.codeMode, permMode,
    /** Other chats still answering, and chats that finished while you were elsewhere. */
    others, unread,
    /** Open chat tabs and the shown one's key. `openChat(key)` shows a tab; `closeTab(key)` closes it. */
    tabs: tabList, tabKey: viewKey, closeTab,
    setModel, setPermMode, setCodeMode, send, steer, stop, decide, stage, clearStaged: () => setStaged(null), openChat, newChat: () => openChat(null), deleteChat, renameChat, refreshChats,
    clearError: () => patch(viewRef.current, () => ({ error: "" })),
  };
}

export type Benbot = ReturnType<typeof useBenbot>;
