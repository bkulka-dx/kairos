"use client";
// Client state for a benbot chat: history, the open chat, streaming turns, permission prompts.
import { useCallback, useEffect, useRef, useState } from "react";
import type { AugmentLevel, BenbotInfo, Chat, ChatSummary, ContextItem, Message, Part, PermissionRequest, StreamEvent, TurnRequest } from "../protocol";

export type OutgoingFile = { name: string; mime: string; data: string; preview?: string; size: number };
export type SendOptions = { attachments?: OutgoingFile[]; context?: ContextItem[]; respond?: TurnRequest["respond"] };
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

export function useBenbot({ endpoint = "/api/benbot", storageKey = "benbot", augment }: { endpoint?: string; storageKey?: string; augment?: AugmentLevel } = {}) {
  const [info, setInfo] = useState<BenbotInfo | null>(null);
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [chatId, setChatId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [busy, setBusy] = useState(false);
  const [elsewhere, setElsewhere] = useState(false); // a turn is running that this tab didn't start (e.g. after reload)
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [permissions, setPermissions] = useState<PermissionRequest[]>([]);
  const [model, setModelState] = useState("");
  const [staged, setStaged] = useState<Staged | null>(null);
  const abort = useRef<AbortController | null>(null);
  const chatRef = useRef<string | null>(null);
  chatRef.current = chatId;

  const api = useCallback(async <T,>(path: string, init?: RequestInit): Promise<T> => {
    const r = await fetch(endpoint + path, { cache: "no-store", ...init, headers: { "content-type": "application/json", ...init?.headers } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
    return j as T;
  }, [endpoint]);

  const refreshChats = useCallback(() => api<ChatSummary[]>("/chats").then(setChats).catch(() => {}), [api]);

  const openChat = useCallback(async (id: string | null) => {
    abort.current?.abort();
    setPermissions([]); setError(""); setStatus("");
    setChatId(id);
    try { id ? localStorage.setItem(storageKey + ":chat", id) : localStorage.removeItem(storageKey + ":chat"); } catch {}
    if (!id) { setMessages([]); setTitle(""); setElsewhere(false); return; }
    try {
      const c = await api<Chat & { running?: boolean; pending?: PermissionRequest[] }>("/chats/" + id);
      if (chatRef.current !== id) return;
      setMessages(c.messages); setTitle(c.title); setElsewhere(!!c.running); setPermissions(c.pending ?? []);
    } catch {
      setChatId(null); setMessages([]); setTitle("");
      try { localStorage.removeItem(storageKey + ":chat"); } catch {}
    }
  }, [api, storageKey]);

  useEffect(() => {
    api<BenbotInfo>("/info").then((i) => {
      setInfo(i);
      let m = "";
      try { m = localStorage.getItem(storageKey + ":model") ?? ""; } catch {}
      setModelState(i.models.some((x) => x.id === m) ? m : i.defaultModel);
    }).catch((e) => setError((e as Error).message));
    refreshChats();
    let saved: string | null = null;
    try { saved = localStorage.getItem(storageKey + ":chat"); } catch {}
    if (saved) openChat(saved);
  }, [api, storageKey, refreshChats, openChat]);

  // A turn started before a reload keeps running on the server: poll until it lands.
  useEffect(() => {
    if (!elsewhere || !chatId) return;
    const iv = setInterval(() => { if (!abort.current) openChat(chatId); }, 2000);
    return () => clearInterval(iv);
  }, [elsewhere, chatId, openChat]);

  const setModel = (m: string) => { setModelState(m); try { localStorage.setItem(storageKey + ":model", m); } catch {} };

  const send = useCallback(async (text: string, o: SendOptions = {}) => {
    if (abort.current) return;
    const ac = new AbortController();
    abort.current = ac;
    setBusy(true); setError(""); setStatus("");
    const tempId = "pending-" + Date.now();
    const optimistic: Message = {
      id: tempId, role: "user", ts: Date.now(), parts: text ? [{ type: "text", id: tempId + "t", text }] : [],
      attachments: o.attachments?.map((a, i) => ({ id: tempId + i, name: a.name, mime: a.mime, size: a.size, kind: a.mime.startsWith("image/") ? "image" : a.mime === "application/pdf" ? "pdf" : "text", url: a.preview })),
      context: o.context?.length ? o.context : undefined,
      ...(o.respond && { answers: { partId: o.respond.partId, kind: "" } }),
    };
    setMessages((ms) => [...(o.respond ? ms.map((m) => ({ ...m, parts: m.parts.map((p) => (p.id === o.respond!.partId && p.type === "ui" ? { ...p, response: o.respond!.value } : p)) })) : ms), optimistic]);

    let assistantId = "";
    const queue: StreamEvent[] = [];
    let raf = 0;
    const flush = () => {
      raf = 0;
      const evs = queue.splice(0);
      if (evs.length) setMessages((ms) => evs.reduce((acc, e) => apply(acc, assistantId, e), ms));
    };
    try {
      const body: TurnRequest = {
        chatId: chatRef.current ?? undefined, text, model,
        attachments: o.attachments?.map(({ name, mime, data }) => ({ name, mime, data })), context: o.context, respond: o.respond, augment,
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
            setChatId(e.chatId); chatRef.current = e.chatId; setTitle(e.title);
            try { localStorage.setItem(storageKey + ":chat", e.chatId); } catch {}
            setMessages((ms) => [...ms.filter((m) => m.id !== tempId), e.user, { id: e.assistantId, role: "assistant", ts: Date.now(), parts: [], meta: { model } }]);
          } else if (e.t === "permission") setPermissions((p) => [...p, e.req]);
          else if (e.t === "permission_done") setPermissions((p) => p.filter((x) => x.id !== e.id));
          else if (e.t === "status") setStatus(e.text);
          else if (e.t === "error") setError(e.text);
          else {
            if (e.t !== "delta") setStatus("");
            queue.push(e);
            if (!raf) raf = requestAnimationFrame(flush);
          }
        }
      }
    } catch (e) {
      if (!ac.signal.aborted) setError((e as Error).message || "Couldn't reach benbot");
      setMessages((ms) => ms.filter((m) => m.id !== tempId));
    } finally {
      if (raf) cancelAnimationFrame(raf);
      flush();
      abort.current = null;
      setBusy(false); setStatus(""); setPermissions([]);
      refreshChats();
    }
  }, [endpoint, model, refreshChats, storageKey, augment]);

  /** Put context items (pinned) and/or a draft into the composer. Items with the same id replace earlier staged ones. */
  const stage = useCallback((o: { context?: ContextItem[]; text?: string }) => setStaged((cur) => {
    const add = (o.context ?? []).map((c) => ({ ...c, pinned: true }));
    const keep = (cur?.context ?? []).filter((c) => !add.some((a) => a.id === c.id));
    return { key: (cur?.key ?? 0) + 1, context: [...keep, ...add], text: o.text };
  }), []);

  const stop = useCallback(() => {
    const id = chatRef.current;
    if (id) fetch(endpoint + "/stop", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chatId: id }) }).catch(() => {});
    setTimeout(() => abort.current?.abort(), 1500); // give the server a moment to save the partial answer
  }, [endpoint]);

  const decide = useCallback((id: string, decision: "allow" | "always" | "deny") => {
    setPermissions((p) => p.filter((x) => x.id !== id));
    api("/permission", { method: "POST", body: JSON.stringify({ id, decision }) }).catch((e) => setError((e as Error).message));
  }, [api]);

  const deleteChat = useCallback(async (id: string) => {
    await api("/chats/" + id, { method: "DELETE" }).catch(() => {});
    if (chatRef.current === id) openChat(null);
    refreshChats();
  }, [api, openChat, refreshChats]);

  const renameChat = useCallback(async (id: string, t: string) => {
    await api("/chats/" + id, { method: "PATCH", body: JSON.stringify({ title: t }) }).catch(() => {});
    if (chatRef.current === id) setTitle(t);
    refreshChats();
  }, [api, refreshChats]);

  return {
    info, chats, chatId, title, messages, busy: busy || elsewhere, status, error, permissions, model, staged,
    setModel, send, stop, decide, stage, clearStaged: () => setStaged(null), openChat, newChat: () => openChat(null), deleteChat, renameChat, refreshChats, clearError: () => setError(""),
  };
}

export type Benbot = ReturnType<typeof useBenbot>;
