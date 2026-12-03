"use client";
/**
 * App-wide interaction layer:
 *  - Tooltips: one delegated engine for every `[data-tip]`, leftover `[title]` (e.g. inside benbot), and icon-only
 *    controls that only carry an `aria-label`. A trailing "(⌘B)" / "(Esc)" in the label renders as a key chip.
 *  - Context menus: components call `useContextMenu()(e, items)` from `onContextMenu`. Any other interactive element
 *    gets a generic menu (activate, copy label/link). Text fields and ⇧+right-click keep the native menu. Selected text
 *    and `[data-bb]` elements get Copy / Ask benbot when benbot is available (see ./ask.tsx), else the native menu.
 *  - Pointer glow: elements with `.glow` get `--mx/--my` so CSS can draw a spotlight that follows the cursor.
 */
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronRight, Copy, ExternalLink, Link2, MousePointerClick, ToggleLeft } from "lucide-react";
import { askItems, ctxItem, fromDataBb, useAsk, type Ask } from "./ask";

export type MenuItem =
  | "sep"
  | { heading: string }
  | {
      label: string; icon?: ReactNode; kbd?: string; danger?: boolean; disabled?: boolean; checked?: boolean;
      onSelect?: () => void; items?: MenuItem[];
    };
type Action = Exclude<MenuItem, "sep" | { heading: string }>;
type Open = (e: ReactMouseEvent | MouseEvent, items: MenuItem[]) => void;

const Ctx = createContext<Open>(() => {});
/** Returns `open(event, items)`; call it from `onContextMenu`. It prevents the native menu and stops propagation. */
export const useContextMenu = () => useContext(Ctx);
const ShowCtx = createContext<Open>(() => {});
/** Returns `open(button, items)`: the same menu as a dropdown under a button (e.g. "More options"), even with text selected. */
export function useDropdown() {
  const show = useContext(ShowCtx);
  return (el: Element, items: MenuItem[]) => {
    const r = el.getBoundingClientRect();
    show(new MouseEvent("contextmenu", { clientX: r.left, clientY: r.bottom + 4 }), items);
  };
}

export const copy = (text: string) => { navigator.clipboard?.writeText(text).catch(() => {}); };
const isAction = (m: MenuItem): m is Action => typeof m === "object" && "label" in m;
/** Right-clicks that should keep the browser menu: text fields (paste, spellcheck) and selected text (copy). */
const wantsNative = (e: MouseEvent | ReactMouseEvent) =>
  e.shiftKey
  || (e.target instanceof Element && !!e.target.closest("input:not([type=checkbox]):not([type=date]), textarea, [contenteditable=true], .ctx-menu"))
  || !!String(window.getSelection() ?? "").trim();

// ---------------------------------------------------------------- tooltips

const INTERACTIVE = "button, a[href], [role=button], [role=tab], [role=radio], [role=switch], [role=checkbox], summary, select, label.tbtn, input[type=checkbox], input[type=date]";
const TIP_SEL = "[data-tip], [title], button[aria-label], a[aria-label], [role=button][aria-label], [role=tab][aria-label]";
const SHOW_DELAY = 450, WARM_DELAY = 60, WARM_MS = 500;

/** Resolve the tip text for an element, moving a native `title` into `data-tip` so the browser bubble never shows. */
function tipOf(el: HTMLElement): string | null {
  if (el.hasAttribute("title")) {
    const t = el.getAttribute("title")!;
    // Never edit DOM a rich-text editor owns: ProseMirror redraws on any attribute change, which re-adds the title and
    // fires pointerover again, a loop that keeps replacing the element under the pointer (and swallows clicks).
    if (el.closest(".ProseMirror")) return t.trim() || null;
    el.removeAttribute("title");
    if (t && !el.hasAttribute("data-tip")) el.setAttribute("data-tip", t);
  }
  const t = el.getAttribute("data-tip");
  if (t !== null) return t.trim() || null;
  // aria-label fallback only for icon-only controls; a visible label already says it.
  const aria = el.getAttribute("aria-label");
  return aria && !el.textContent?.trim() ? aria : null;
}
function splitKbd(text: string, explicit?: string | null): [string, string[]] {
  if (explicit) return [text, explicit.split(/\s+/)];
  const m = text.match(/^(.*?)\s*\(((?:[⌘⇧⌥⌃]+\s?\S+)|Esc|Enter|[A-Za-z0-9↵])\)$/);
  return m ? [m[1], [m[2].replace(/\s/g, "")]] : [text, []];
}

type Tip = { text: string; kbd: string[]; x: number; y: number; place: "top" | "bottom"; key: number };

function useTooltips() {
  const [tip, setTip] = useState<Tip | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const anchor = useRef<HTMLElement | null>(null);
  const lastHide = useRef(0);
  const seq = useRef(0);

  useEffect(() => {
    const hide = () => {
      clearTimeout(timer.current);
      if (anchor.current) lastHide.current = Date.now();
      anchor.current = null;
      setTip(null);
    };
    const show = (el: HTMLElement, immediate = false) => {
      const text = tipOf(el);
      if (!text) return;
      clearTimeout(timer.current);
      anchor.current = el;
      const warm = Date.now() - lastHide.current < WARM_MS;
      timer.current = setTimeout(() => {
        if (anchor.current !== el || !el.isConnected) return;
        const r = el.getBoundingClientRect();
        const place = r.top < 44 ? "bottom" : "top";
        const [label, kbd] = splitKbd(text, el.getAttribute("data-tip-kbd"));
        setTip({ text: label, kbd, x: r.left + r.width / 2, y: place === "top" ? r.top : r.bottom, place, key: ++seq.current });
      }, immediate || warm ? WARM_DELAY : SHOW_DELAY);
    };
    const target = (e: Event) => (e.target instanceof Element ? e.target.closest<HTMLElement>(TIP_SEL) : null);

    const over = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const el = target(e);
      if (el === anchor.current) return;
      if (!el || el.closest(".ctx-menu")) return hide();
      if (anchor.current) lastHide.current = Date.now();
      show(el);
    };
    const out = (e: PointerEvent) => {
      if (!anchor.current) return;
      const to = e.relatedTarget instanceof Node ? e.relatedTarget : null;
      if (!to || !anchor.current.contains(to)) hide();
    };
    const focus = (e: FocusEvent) => {
      const el = target(e);
      if (el && el.matches(":focus-visible")) show(el, true);
    };
    document.addEventListener("pointerover", over);
    document.addEventListener("pointerout", out);
    document.addEventListener("pointerdown", hide, true);
    document.addEventListener("keydown", hide, true);
    document.addEventListener("wheel", hide, { passive: true });
    document.addEventListener("scroll", hide, true);
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", hide);
    window.addEventListener("blur", hide);
    return () => {
      clearTimeout(timer.current);
      document.removeEventListener("pointerover", over);
      document.removeEventListener("pointerout", out);
      document.removeEventListener("pointerdown", hide, true);
      document.removeEventListener("keydown", hide, true);
      document.removeEventListener("wheel", hide);
      document.removeEventListener("scroll", hide, true);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", hide);
      window.removeEventListener("blur", hide);
    };
  }, []);
  return tip;
}

function TipBubble({ tip }: { tip: Tip }) {
  const ref = useRef<HTMLDivElement>(null);
  const [dx, setDx] = useState(0);
  // Keep the bubble on screen; the arrow stays pointed at the anchor.
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    const pad = 8, half = r.width / 2;
    setDx(Math.min(0, window.innerWidth - pad - (tip.x + half)) + Math.max(0, pad - (tip.x - half)));
  }, [tip]);
  return (
    <div ref={ref} role="tooltip" className={`tip-bubble is-${tip.place}`}
      style={{ left: tip.x, top: tip.y, "--dx": `${dx}px` } as CSSProperties}>
      <span>{tip.text}</span>
      {tip.kbd.map((k) => <kbd key={k}>{k}</kbd>)}
    </div>
  );
}

// ---------------------------------------------------------------- context menus

type MenuState = { x: number; y: number; items: MenuItem[]; key: number };

function Panel({ items, x, y, onDone, depth = 0, onBack, startFirst = false, parentWidth = 0 }: {
  items: MenuItem[]; x: number; y: number; onDone: () => void; depth?: number; onBack?: () => void; startFirst?: boolean; parentWidth?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const actions = items.map((m, i) => (isAction(m) && !m.disabled ? i : -1)).filter((i) => i >= 0);
  const [pos, setPos] = useState({ x, y, ox: "left", oy: "top" });
  const [active, setActive] = useState(startFirst ? actions[0] ?? -1 : -1);
  const [sub, setSub] = useState<{ i: number; x: number; y: number; kb: boolean } | null>(null);
  const subTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(subTimer.current), []);

  useLayoutEffect(() => {
    const el = ref.current!, r = el.getBoundingClientRect();
    const pad = 6, W = window.innerWidth, H = window.innerHeight;
    // Root menus flip left of the cursor; submenus flip to the left side of their parent panel.
    const flipX = x + r.width > W - pad;
    const nx = flipX ? x - r.width - (depth ? parentWidth - 8 : 0) : x;
    const ny = y + r.height > H - pad ? Math.max(pad, depth ? H - pad - r.height : y - r.height) : y;
    setPos({ x: Math.max(pad, nx), y: ny, ox: flipX ? "right" : "left", oy: ny < y ? "bottom" : "top" });
    el.focus({ preventScroll: true });
  }, [x, y, depth, parentWidth]);

  const openSub = (i: number, kb = false) => {
    const row = ref.current?.querySelector<HTMLElement>(`[data-idx="${i}"]`);
    if (!row) return;
    const r = row.getBoundingClientRect(), pr = ref.current!.getBoundingClientRect();
    setSub({ i, x: pr.right - 4, y: r.top - 5, kb });
  };
  const run = (m: Action, i: number) => {
    if (m.disabled) return;
    if (m.items) return openSub(i, true);
    onDone();
    m.onSelect?.();
  };
  const step = (d: 1 | -1) => {
    if (!actions.length) return;
    const at = actions.indexOf(active);
    setActive(at < 0 ? (d > 0 ? actions[0] : actions.at(-1)!) : actions[(at + d + actions.length) % actions.length]);
  };
  const onKey = (e: KeyboardEvent) => {
    const k = e.key, cur = active >= 0 ? (items[active] as Action) : null;
    if (k === "ArrowDown" || (k === "Tab" && !e.shiftKey)) { e.preventDefault(); step(1); }
    else if (k === "ArrowUp" || (k === "Tab" && e.shiftKey)) { e.preventDefault(); step(-1); }
    else if (k === "Home") { e.preventDefault(); setActive(actions[0] ?? -1); }
    else if (k === "End") { e.preventDefault(); setActive(actions.at(-1) ?? -1); }
    else if ((k === "Enter" || k === " ") && cur) { e.preventDefault(); run(cur, active); }
    else if (k === "ArrowRight" && cur?.items) { e.preventDefault(); openSub(active, true); }
    else if (onBack && (k === "ArrowLeft" || k === "Escape")) { e.preventDefault(); onBack(); }
    else if (k === "Escape") { e.preventDefault(); onDone(); }
    else if (k.length === 1 && /\S/.test(k)) {
      const hit = actions.find((i) => (items[i] as Action).label.toLowerCase().startsWith(k.toLowerCase()));
      if (hit !== undefined) setActive(hit);
    }
  };
  let n = 0;

  return (
    <>
      <div ref={ref} className="ctx-menu" role="menu" tabIndex={-1} onKeyDown={(e) => { e.stopPropagation(); if (!sub) onKey(e.nativeEvent); }}
        style={{ left: pos.x, top: pos.y, transformOrigin: `${pos.oy} ${pos.ox}` } as CSSProperties}
        onContextMenu={(e) => e.preventDefault()}>
        {items.map((m, i) => {
          if (m === "sep") return <div key={i} className="ctx-sep" role="separator" />;
          if (!isAction(m)) return <div key={i} className="ctx-heading" style={{ "--i": n++ } as CSSProperties}>{m.heading}</div>;
          const on = active === i || sub?.i === i;
          return (
            <button key={i} type="button" data-idx={i} role={m.checked !== undefined ? "menuitemcheckbox" : "menuitem"} aria-checked={m.checked}
              aria-haspopup={m.items ? "menu" : undefined} aria-expanded={m.items ? sub?.i === i : undefined} disabled={m.disabled} tabIndex={-1}
              className={`ctx-item ${m.danger ? "is-danger" : ""} ${on ? "is-active" : ""}`} style={{ "--i": n++ } as CSSProperties}
              onPointerEnter={() => {
                setActive(i);
                clearTimeout(subTimer.current);
                if (m.items) subTimer.current = setTimeout(() => openSub(i), 120);
                else if (sub) subTimer.current = setTimeout(() => { setSub(null); ref.current?.focus({ preventScroll: true }); }, 160);
              }}
              onClick={() => run(m, i)}>
              <span className="ctx-icon">{m.checked ? <Check size={14} strokeWidth={2.5} /> : m.icon}</span>
              <span className="ctx-label">{m.label}</span>
              {m.kbd && <kbd>{m.kbd}</kbd>}
              {m.items && <ChevronRight size={14} className="ctx-chev" />}
            </button>
          );
        })}
      </div>
      {sub && isAction(items[sub.i]) && (
        <Panel key={sub.i} items={(items[sub.i] as Action).items!} x={sub.x} y={sub.y} depth={depth + 1} startFirst={sub.kb}
          parentWidth={ref.current?.getBoundingClientRect().width ?? 0}
          onDone={onDone} onBack={() => { const i = sub.i; setSub(null); setActive(i); ref.current?.focus({ preventScroll: true }); }} />
      )}
    </>
  );
}

/** Generic menu for an interactive element that doesn't provide its own. */
function genericItems(el: HTMLElement, ask: Ask | null): MenuItem[] | null {
  const label = (el.getAttribute("data-tip") || el.getAttribute("aria-label") || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60);
  const href = el instanceof HTMLAnchorElement ? el.href : null;
  const toggle = el.matches("[aria-pressed], [role=switch], [role=checkbox], input[type=checkbox], label:has(input[type=checkbox])");
  const disabled = (el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true";
  if (el.matches("select, input[type=date]")) return null; // native pickers own their own UI
  const items: MenuItem[] = [];
  if (label) items.push({ heading: label });
  if (href) {
    items.push({ label: "Open link", icon: <ExternalLink size={14} />, onSelect: () => window.open(href, el.getAttribute("target") || "_self") });
    items.push({ label: "Copy link", icon: <Link2 size={14} />, onSelect: () => copy(href) });
  } else {
    const box = el.matches("input[type=checkbox]") ? el : el.querySelector<HTMLInputElement>("input[type=checkbox]");
    items.push({
      label: toggle ? "Toggle" : "Activate", icon: toggle ? <ToggleLeft size={14} /> : <MousePointerClick size={14} />, kbd: toggle ? "Space" : "↵", disabled,
      onSelect: () => (box ?? el).click(),
    });
  }
  if (label) items.push({ label: "Copy label", icon: <Copy size={14} />, onSelect: () => copy(label) });
  const bb = el.closest("[data-bb]");
  const item = bb && fromDataBb(bb);
  if (item) items.push("sep", ...askItems(ask, item));
  return items;
}

/** Right-click on selected text (outside fields): Copy, plus Ask benbot about it. */
function selectionItems(text: string, ask: Ask | null, from?: string): MenuItem[] {
  return [
    { heading: "Selection" },
    { label: "Copy", icon: <Copy size={14} />, kbd: "⌘C", onSelect: () => copy(text) },
    "sep", ...askItems(ask, ctxItem.text("selection", text.slice(0, 20_000), from)),
  ];
}

// ---------------------------------------------------------------- provider

export function InteractionLayer({ children }: { children: ReactNode }) {
  const tip = useTooltips();
  const [menu, setMenu] = useState<MenuState | null>(null);
  const seq = useRef(0);
  const restore = useRef<HTMLElement | null>(null);

  const close = useCallback(() => {
    setMenu(null);
    const el = restore.current;
    restore.current = null;
    if (el?.isConnected) el.focus({ preventScroll: true });
  }, []);
  const ask = useAsk();
  const show: Open = useCallback((e, items) => {
    e.preventDefault();
    e.stopPropagation();
    const list = items.filter((m, i, a) => m !== "sep" || (i > 0 && i < a.length - 1 && a[i - 1] !== "sep"));
    if (!list.length) return;
    restore.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Keyboard (Shift+F10 / Menu key) fires with no pointer coordinates: anchor to the element.
    let { clientX: x, clientY: y } = e;
    if (!x && !y && e.target instanceof Element) { const r = e.target.getBoundingClientRect(); x = r.left + 12; y = r.bottom - 4; }
    setMenu({ x, y, items: list, key: ++seq.current });
  }, []);
  const open: Open = useCallback((e, items) => {
    if (wantsNative(e)) return; // ⇧+right-click, text fields and selections keep the native menu
    show(e, items);
  }, [show]);

  // Fallback menu for interactive elements without their own; runs after React's handlers.
  useEffect(() => {
    const onCtx = (e: MouseEvent) => {
      if (e.defaultPrevented || !(e.target instanceof Element)) return;
      if (e.target.closest(".ProseMirror")) return;
      // Selected text: a component's own menu stood aside (wantsNative), so offer Copy + Ask here.
      const ws = window.getSelection();
      const sel = String(ws ?? "").trim();
      const onSel = !!ws?.rangeCount && ws.getRangeAt(0).intersectsNode(e.target);
      if (ask && sel && onSel && !e.shiftKey && !e.target.closest("input, textarea, [contenteditable=true], .ctx-menu, .bb-root")) {
        const bb = e.target.closest("[data-bb]");
        show(e, selectionItems(sel, ask, (bb && fromDataBb(bb)?.label) || undefined));
        return;
      }
      if (wantsNative(e)) return;
      const el = e.target.closest<HTMLElement>(INTERACTIVE);
      const bb = e.target.closest("[data-bb]");
      if (!el && bb) {
        const item = fromDataBb(bb);
        if (item && ask) show(e, [{ heading: item.label }, ...askItems(ask, item)]);
        return;
      }
      if (!el) return;
      const items = genericItems(el, ask);
      if (items) open(e, items);
    };
    document.addEventListener("contextmenu", onCtx);
    return () => document.removeEventListener("contextmenu", onCtx);
  }, [open, show, ask]);

  // Close on outside press, scroll, resize, or window blur.
  useEffect(() => {
    if (!menu) return;
    const down = (e: PointerEvent) => { if (!(e.target instanceof Element && e.target.closest(".ctx-menu"))) close(); };
    const away = () => close();
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("scroll", away, true);
    window.addEventListener("resize", away);
    window.addEventListener("blur", away);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("scroll", away, true);
      window.removeEventListener("resize", away);
      window.removeEventListener("blur", away);
    };
  }, [menu, close]);

  // Pointer spotlight for `.glow` surfaces.
  useEffect(() => {
    let raf = 0, last: PointerEvent | null = null;
    const move = (e: PointerEvent) => {
      last = e;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const el = last?.target instanceof Element ? last.target.closest<HTMLElement>(".glow") : null;
        if (!el || !last) return;
        const r = el.getBoundingClientRect();
        el.style.setProperty("--mx", `${last.clientX - r.left}px`);
        el.style.setProperty("--my", `${last.clientY - r.top}px`);
      });
    };
    document.addEventListener("pointermove", move, { passive: true });
    return () => { cancelAnimationFrame(raf); document.removeEventListener("pointermove", move); };
  }, []);

  return (
    <Ctx.Provider value={open}><ShowCtx.Provider value={show}>
      {children}
      {typeof document !== "undefined" && createPortal(
        <>
          {tip && !menu && <TipBubble key={tip.key} tip={tip} />}
          {menu && <Panel key={menu.key} items={menu.items} x={menu.x} y={menu.y} onDone={close} />}
        </>,
        document.body,
      )}
    </ShowCtx.Provider></Ctx.Provider>
  );
}
