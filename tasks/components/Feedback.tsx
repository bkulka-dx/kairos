"use client";
// Toasts and modal dialogs that replace window.alert/confirm/prompt.
// Imperative API (`toast`, `dialog.confirm`, ...) so any component can call it; <Feedback /> renders them.
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { CircleAlert, CircleCheck, Info, X } from "lucide-react";

// ---- toasts ----
export type ToastTone = "info" | "ok" | "bad";
export type Toast = { id: number; text: string; tone: ToastTone; action?: { label: string; run: () => void }; ms: number };
type ToastOpts = { tone?: ToastTone; action?: Toast["action"]; ms?: number; id?: number };

let toasts: Toast[] = [];
let seq = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/** Show a toast; returns its id. Pass `id` to replace an existing toast in place (e.g. "Filing…" → "Filed"). */
export function toast(text: string, o: ToastOpts = {}): number {
  const id = o.id ?? ++seq;
  const t: Toast = { id, text, tone: o.tone ?? "info", action: o.action, ms: o.ms ?? (o.action ? 6000 : 4000) };
  toasts = toasts.some((x) => x.id === id) ? toasts.map((x) => (x.id === id ? t : x)) : [...toasts, t].slice(-4);
  emit();
  return id;
}
export const dismissToast = (id: number) => { toasts = toasts.filter((x) => x.id !== id); emit(); };

// ---- dialogs ----
type DialogReq = {
  id: number; kind: "alert" | "confirm" | "prompt";
  title: string; body?: string; okLabel?: string; cancelLabel?: string; danger?: boolean;
  value?: string; placeholder?: string; allowEmpty?: boolean; multiline?: boolean;
  resolve: (v: unknown) => void;
};
type ConfirmOpts = { body?: string; okLabel?: string; cancelLabel?: string; danger?: boolean };
type PromptOpts = { body?: string; okLabel?: string; value?: string; placeholder?: string; allowEmpty?: boolean; /** A large textarea (⌘↵ submits) instead of a one-line input. */ multiline?: boolean };

let queue: DialogReq[] = [];
const open = <T,>(r: Omit<DialogReq, "resolve" | "id">) => new Promise<T>((resolve) => {
  queue = [...queue, { ...r, id: ++seq, resolve: resolve as (v: unknown) => void }];
  emit();
});
const close = (v: unknown) => {
  const [head, ...rest] = queue;
  queue = rest;
  emit();
  head?.resolve(v);
};

export const dialog = {
  alert: (title: string, body?: string) => open<void>({ kind: "alert", title, body, okLabel: "OK" }),
  confirm: (title: string, o: ConfirmOpts = {}) => open<boolean>({ kind: "confirm", ...o, title }),
  /** Resolves to the trimmed text, or null if cancelled (or empty, unless `allowEmpty`). */
  prompt: (title: string, o: PromptOpts = {}) => open<string | null>({ kind: "prompt", ...o, title }),
  isOpen: () => queue.length > 0,
};

const ICON = { info: Info, ok: CircleCheck, bad: CircleAlert };

function ToastItem({ t }: { t: Toast }) {
  const [hover, setHover] = useState(false);
  useEffect(() => {
    if (hover) return;
    const tm = setTimeout(() => dismissToast(t.id), t.ms);
    return () => clearTimeout(tm);
  }, [t, hover]);
  const Icon = ICON[t.tone];
  return (
    <div className={`toast tone-${t.tone}`} role={t.tone === "bad" ? "alert" : "status"}
      onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <Icon size={15} className="toast-icon" />
      <span className="toast-text">{t.text}</span>
      {t.action && <button type="button" className="toast-action" onClick={() => { t.action!.run(); dismissToast(t.id); }}>{t.action.label}</button>}
      <button type="button" className="toast-x" aria-label="Dismiss" onClick={() => dismissToast(t.id)}><X size={13} /></button>
    </div>
  );
}

function Dialog({ d }: { d: DialogReq }) {
  const [v, setV] = useState(d.value ?? "");
  const input = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const ok = useRef<HTMLButtonElement>(null);
  const cancel = () => close(d.kind === "confirm" ? false : d.kind === "prompt" ? null : undefined);
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (d.kind === "prompt" && !d.allowEmpty && !v.trim()) return;
    close(d.kind === "confirm" ? true : d.kind === "prompt" ? (d.allowEmpty ? v.trim() : v.trim() || null) : undefined);
  };
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    if (d.kind === "prompt") { input.current?.focus(); input.current?.select(); } else ok.current?.focus();
    return () => prev?.focus?.();
  }, [d]);
  useEffect(() => {
    // Capture phase so the app's own Escape / ⌘Z handlers don't also fire while a dialog is up.
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancel(); }
    };
    document.addEventListener("keydown", key, true);
    return () => document.removeEventListener("keydown", key, true);
  });
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
      <div className="modal-scrim" onMouseDown={cancel} />
      <form className={`modal-card ${d.multiline ? "is-wide" : ""}`} onSubmit={submit}>
        <h3 id="modal-title">{d.title}</h3>
        {d.body && <p className="modal-body">{d.body}</p>}
        {d.kind === "prompt" && d.multiline && (
          <textarea ref={input} className="text-input modal-input modal-textarea" value={v} placeholder={d.placeholder}
            onChange={(e) => setV(e.target.value)} aria-label={d.title} spellCheck={false}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); } }} />
        )}
        {d.kind === "prompt" && !d.multiline && (
          <input ref={input} className="text-input modal-input" value={v} placeholder={d.placeholder}
            onChange={(e) => setV(e.target.value)} aria-label={d.title} autoComplete="off" />
        )}
        <div className="modal-actions">
          {d.kind !== "alert" && <button type="button" className="tbtn" onClick={cancel}>{d.cancelLabel ?? "Cancel"}</button>}
          <button ref={ok} className={`btn-primary ${d.danger ? "is-danger" : ""}`} disabled={d.kind === "prompt" && !d.allowEmpty && !v.trim()}>
            {d.okLabel ?? (d.kind === "prompt" ? "Save" : "OK")}
          </button>
        </div>
      </form>
    </div>
  );
}

const snap = () => ({ toasts, dlg: queue[0] });
let last = snap();
const getSnap = () => { const s = snap(); if (s.toasts !== last.toasts || s.dlg !== last.dlg) last = s; return last; };
const serverSnap = { toasts: [] as Toast[], dlg: undefined as DialogReq | undefined };

export default function Feedback() {
  const { toasts: ts, dlg } = useSyncExternalStore(subscribe, getSnap, () => serverSnap);
  return (
    <>
      <div className="toasts" aria-live="polite">{ts.map((t) => <ToastItem key={t.id} t={t} />)}</div>
      {dlg && <Dialog key={dlg.id} d={dlg} />}
    </>
  );
}
