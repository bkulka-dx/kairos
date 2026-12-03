// Smart links in the description editor (tiptap): links render as chips (service icon/favicon + name). A bare pasted URL
// shows its fetched title (or a name derived from the URL), and turns back into the raw URL while the cursor is in it,
// so it stays editable. The document is untouched: Markdown and MCP clients still see a normal [text](url) link.
// A click opens a link (Option/Alt-click puts the cursor in it to edit, as does the toolbar's link button). ref: links open app items.
import { mergeAttributes } from "@tiptap/core";
import Link from "@tiptap/extension-link";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { describeLink, parseRef } from "benbot";
import type { SmartLinkContextValue } from "benbot/react";

const key = new PluginKey("smartLinks");
const REFRESH = "smart-links-refresh";

type Range = { from: number; to: number; href: string; text: string };

/** Contiguous runs of text carrying the same link mark. */
function linkRanges(state: EditorState): Range[] {
  const type = state.schema.marks.link;
  const out: Range[] = [];
  if (!type) return out;
  state.doc.descendants((node, pos) => {
    if (!node.isText) return;
    const m = node.marks.find((x) => x.type === type);
    if (!m) return;
    const href = String(m.attrs.href ?? "");
    const last = out[out.length - 1];
    if (last && last.to === pos && last.href === href) { last.to += node.nodeSize; last.text += node.text ?? ""; }
    else out.push({ from: pos, to: pos + node.nodeSize, href, text: node.text ?? "" });
  });
  return out;
}

function decorations(state: EditorState, ctx: SmartLinkContextValue, focused: boolean): DecorationSet {
  const link = state.schema.marks.link;
  const { from: selFrom, to: selTo } = state.selection;
  const decos: Decoration[] = [];
  const wanted: string[] = [];
  for (const r of linkRanges(state)) {
    const s = describeLink(r.href, r.text);
    if (!s) continue;
    const mark = link.create({ href: r.href });
    const src = s.favicon ? ctx.favicon?.(s.favicon) : undefined;
    if (src) {
      decos.push(Decoration.widget(r.from, () => {
        const img = document.createElement("img");
        Object.assign(img, { src, alt: "", width: 14, height: 14, className: "bb-sl-fav", draggable: false });
        img.setAttribute("contenteditable", "false");
        img.addEventListener("error", () => img.remove(), { once: true }); // the glyph shows instead
        return img;
      }, { side: -1, marks: [mark], key: `fav:${src}`, ignoreSelection: true }));
    }
    // Cursor in or touching the link (and the editor focused; an unfocused editor still has a selection at the start).
    const editing = focused && selFrom <= r.to && selTo >= r.from;
    if (!s.bare || editing) continue;
    const t = s.ref ? undefined : ctx.titles?.get(s.url);
    if (!s.ref && t === undefined) wanted.push(s.url);
    const label = t || s.label;
    if (label === r.text) continue;
    decos.push(Decoration.inline(r.from, r.to, { class: "sl-hide" }));
    decos.push(Decoration.widget(r.to, () => {
      const span = document.createElement("span");
      span.className = "sl-label";
      span.textContent = label;
      return span;
    }, { side: -1, marks: [mark], key: `label:${r.from}:${label}` }));
  }
  if (wanted.length) queueMicrotask(() => ctx.titles?.request(wanted));
  return DecorationSet.create(state.doc, decos);
}

/** The href of the link chip under the pointer, if any. */
function linkAt(view: EditorView, event: Event): string | null {
  const a = (event.target as HTMLElement | null)?.closest?.("a[href]");
  return a && view.dom.contains(a) ? a.getAttribute("href") : null;
}
/** Option/Alt- or Shift-click is for editing / selecting; any other primary click on a link follows it. */
const follows = (e: MouseEvent) => e.button === 0 && !e.altKey && !e.shiftKey;

function open(href: string, ctx: SmartLinkContextValue) {
  const ref = parseRef(href);
  if (ref) { ctx.openRef?.(ref); return; }
  const s = describeLink(href);
  if (!s || !/^https?:/i.test(s.url)) return;
  if (ctx.openExternal) ctx.openExternal(s.url); // the user's browser (Chrome, via /api/open)
  else window.open(s.url, "_blank", "noopener,noreferrer");
}

/** The Link mark, rendered as smart chips. `ctx` is read at render time (titles, favicons, ref opening). */
export function smartLink(ctx: () => SmartLinkContextValue) {
  return Link.extend({
    renderHTML({ HTMLAttributes }) {
      const s = describeLink(String(HTMLAttributes.href ?? ""));
      // data-tip, not title: the app's tooltips move a title into data-tip on hover, and any attribute change on
      // editor-owned DOM makes ProseMirror redraw the chip, which re-adds the title, under the pointer, in a loop that
      // swallowed every click on a link (see tipOf in interact.tsx).
      const extra = s ? { class: "bb-sl", "data-service": s.service, "data-icon": s.icon, "data-tip": `${s.ref ? `Open ${s.serviceName.toLowerCase()}` : s.url} · click to open, ⌥-click to edit` } : {};
      return ["a", mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, extra), 0];
    },
    addProseMirrorPlugins() {
      let current: EditorView | undefined;
      const refresh = (view: EditorView) => { if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(REFRESH, true)); };
      const plugin = new Plugin({
        key,
        view: (view: EditorView) => {
          current = view;
          const unsub = ctx().titles?.subscribe(() => refresh(view));
          return { destroy: () => { unsub?.(); current = undefined; } };
        },
        props: {
          decorations: (state) => decorations(state, ctx(), !!current?.hasFocus()),
          handleDOMEvents: {
            focus: (view) => { setTimeout(() => refresh(view)); return false; },
            blur: (view) => { setTimeout(() => refresh(view)); return false; },
            // Keep the caret out of the link on press: otherwise a bare URL's chip turns back into the raw URL under the
            // pointer before the click lands. Returning true skips ProseMirror's own mousedown (selection) handling.
            mousedown: (view, event) => {
              if (!follows(event) || !linkAt(view, event)) return false;
              event.preventDefault();
              return true;
            },
            click: (view, event) => {
              if (!follows(event)) return false;
              const href = linkAt(view, event);
              if (!href) return false;
              event.preventDefault();
              open(href, ctx());
              return true;
            },
          },
        },
      });
      return [...(this.parent?.() ?? []), plugin];
    },
  }).configure({
    openOnClick: false, autolink: true, defaultProtocol: "https",
    isAllowedUri: (url, c) => /^ref:[a-z][a-z_-]*\/[A-Za-z0-9_.:-]+$/.test(url) || c.defaultValidate(url),
  });
}
