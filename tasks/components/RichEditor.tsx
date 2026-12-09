"use client";
import { Fragment, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { EditorView } from "@tiptap/pm/view";
import { SmartLinkContext } from "benbot/react";
import { smartLink } from "./smartLinks";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { TaskList } from "@tiptap/extension-task-list";
import { TaskItem } from "@tiptap/extension-task-item";
import { Placeholder } from "@tiptap/extension-placeholder";
import { TextStyle, Color } from "@tiptap/extension-text-style";
import { dialog } from "./Feedback";
import { closedShortcode, noteEmojiUse, recentEmoji, searchEmoji, typedShortcode, type Emoji } from "@/lib/emoji";
import { DX_GLOSSARY, type GlossaryTerm } from "@/lib/dxGlossary";
import { mentionDecorations, redecorate, type TagOptions } from "@/lib/mentionDecorations";
import type { Src } from "@/lib/mentions";
import {
  Bold, Italic, Underline, Strikethrough, Code, Heading1, Heading2, List, ListOrdered, ListChecks,
  Quote, SquareCode, Link, Eraser, Undo2, Redo2, Minus, Baseline, ChevronDown, type LucideIcon,
} from "lucide-react";

// Text colours are stored as CSS variables (see --tc-* in globals.css) so they adapt to light/dark mode.
const COLORS = [
  ["Gray", "gray"], ["Red", "red"], ["Orange", "orange"], ["Yellow", "yellow"], ["Green", "green"],
  ["Teal", "teal"], ["Blue", "blue"], ["Purple", "purple"], ["Magenta", "magenta"],
].map(([label, k]) => ({ label, value: `var(--tc-${k})` }));

type Btn = { icon: LucideIcon; label: string; key?: string; compact?: boolean; run: () => void };
type Props = {
  value: string; onChange?: (html: string) => void; onSubmit?: () => void;
  variant?: "full" | "compact" | "view"; placeholder?: string; autoFocus?: boolean;
  /** Slack-style emoji: ":" and two letters opens a picker; a closed shortcode (":tada:") becomes the emoji. */
  emoji?: boolean;
  /** Tag mentions and glossary terms (lib/mentions.ts) for hover cards, live over the rendered text — spread the
   * handlers from components/HoverCards.tsx's useHoverCards() on a wrapping element so they fire; this only adds the
   * `data-hover` spans. `glossary` defaults to the static DX glossary; pass the merged list to add Haiku-learned terms
   * (lib/autoGloss.ts). */
  tag?: { S: Src; glossary?: GlossaryTerm[] };
};

// The emoji picker's state: the ":query" being replaced (from–to), its matches, the highlighted one and where to show it.
type Pick = { from: number; to: number; items: { emoji: Emoji; name: string }[]; index: number; x: number; y: number };

// No emoji inside inline code or code blocks.
const inCode = (v: EditorView) => { const $f = v.state.selection.$from; return !!$f.parent.type.spec.code || $f.marks().some((m) => m.type.spec.code); };
// The text of the current paragraph before the cursor (enough of it to hold a shortcode).
const textBefore = (v: EditorView, pos = v.state.selection.from) => {
  const $p = v.state.doc.resolve(pos);
  return $p.parent.textBetween(Math.max(0, $p.parentOffset - 60), $p.parentOffset, undefined, "\ufffc");
};

export default function RichEditor({ value, onChange, onSubmit, variant = "full", placeholder = "Add notes, checklists, links…", autoFocus, emoji = false, tag }: Props) {
  const cb = useRef(onChange);
  cb.current = onChange;
  const submit = useRef(onSubmit);
  submit.current = onSubmit;
  const view = variant === "view";
  const links = useContext(SmartLinkContext);
  const linksRef = useRef(links);
  linksRef.current = links;

  const tagOpts: TagOptions | null = tag ? { S: tag.S, glossary: tag.glossary ?? DX_GLOSSARY } : null;
  const tagRef = useRef(tagOpts);
  tagRef.current = tagOpts;
  const glossSig = tagOpts ? tagOpts.glossary.map((t) => t.id).join(",") : "";

  const emojiOn = useRef(emoji);
  emojiOn.current = emoji && !view;
  const [pick, setPick] = useState<Pick | null>(null);
  const pickRef = useRef(pick);
  pickRef.current = pick;
  const dismissed = useRef<number | null>(null); // the ":" whose picker Escape closed
  // Re-read the shortcode being typed at the cursor and show (or hide) the picker for it.
  const refreshPick = (v: EditorView) => {
    const sel = v.state.selection;
    const typed = emojiOn.current && sel.empty && v.hasFocus() && !inCode(v) ? typedShortcode(textBefore(v)) : null;
    const from = typed ? sel.from - (textBefore(v).length - typed.at) : -1;
    if (!typed) dismissed.current = null;
    const items = typed && from !== dismissed.current ? searchEmoji(typed.query, 8, recentEmoji()) : [];
    if (!items.length) { if (pickRef.current) setPick(null); return; }
    const c = v.coordsAtPos(from);
    setPick((p) => ({ from, to: sel.from, items, index: p && p.from === from ? Math.min(p.index, items.length - 1) : 0, x: c.left, y: c.bottom }));
  };
  const choose = (v: EditorView, i: number) => {
    const p = pickRef.current, it = p?.items[i];
    if (!p || !it) return;
    v.dispatch(v.state.tr.insertText(`${it.emoji.char} `, p.from, p.to));
    noteEmojiUse(it.emoji.char);
    setPick(null);
    v.focus();
  };

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({ heading: { levels: [1, 2, 3] }, link: false }),
      smartLink(() => linksRef.current),
      TaskList, TaskItem.configure({ nested: true }),
      TextStyle, Color,
      Placeholder.configure({ placeholder }),
      mentionDecorations(() => tagRef.current),
    ],
    content: value,
    editable: !view,
    autofocus: autoFocus ? "end" : false,
    editorProps: {
      attributes: { class: `prose prose-${variant}`, "aria-label": view ? "Comment" : placeholder },
      // ⌘/Ctrl+Enter submits (used by comments).
      handleKeyDown: (v, e) => {
        const p = pickRef.current;
        if (p && !e.metaKey && !e.ctrlKey && !e.altKey) {
          const move = (d: number) => setPick({ ...p, index: (p.index + d + p.items.length) % p.items.length });
          if (e.key === "ArrowDown") { move(1); return true; }
          if (e.key === "ArrowUp") { move(-1); return true; }
          if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey) { choose(v, p.index); return true; }
          if (e.key === "Escape") { e.stopPropagation(); dismissed.current = p.from; setPick(null); return true; }
        }
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && submit.current) { submit.current(); return true; }
        return false;
      },
      // A closing ":" on a known shortcode (":tada:") swaps it for the emoji, as in Slack.
      handleTextInput: (v, from, to, text) => {
        if (!emojiOn.current || text !== ":" || inCode(v)) return false;
        const before = textBefore(v, from);
        const done = closedShortcode(before + ":");
        if (!done) return false;
        v.dispatch(v.state.tr.insertText(done.emoji.char, from - (before.length - done.at), to));
        noteEmojiUse(done.emoji.char);
        return true;
      },
    },
    onUpdate: ({ editor }) => { cb.current?.(editor.isEmpty ? "" : editor.getHTML()); refreshPick(editor.view); },
    onSelectionUpdate: ({ editor }) => refreshPick(editor.view),
    onBlur: () => setPick(null),
  });

  // Re-run the mention/glossary decorations when the tagging data changes without the doc itself changing
  // (a new S, or Haiku learning a new term for this field's text).
  useEffect(() => { if (editor) redecorate(editor.view); }, [editor, tag?.S, glossSig]);

  const active = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      if (!e) return {} as Record<string, boolean>;
      const on = (k: string, a?: Record<string, unknown>) => e.isActive(k, a);
      return {
        bold: on("bold"), italic: on("italic"), underline: on("underline"), strike: on("strike"), code: on("code"),
        h1: on("heading", { level: 1 }), h2: on("heading", { level: 2 }), bulletList: on("bulletList"),
        orderedList: on("orderedList"), taskList: on("taskList"), blockquote: on("blockquote"),
        codeBlock: on("codeBlock"), link: on("link"), undo: e.can().undo(), redo: e.can().redo(),
      } as Record<string, boolean>;
    },
  }) ?? {};

  const color = useEditorState({
    editor,
    selector: ({ editor: e }) => (e?.getAttributes("textStyle").color as string | undefined) ?? "",
  }) ?? "";

  const [colorOpen, setColorOpen] = useState(false);
  const colorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!colorOpen) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !colorRef.current?.contains(e.target as Node)) setColorOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", close); };
  }, [colorOpen]);

  if (view) return <EditorContent editor={editor} />;
  if (!editor) return <div className={`editor editor-loading-${variant}`} />;
  const c = () => editor.chain().focus();

  const setLink = async () => {
    const prev = editor.getAttributes("link").href as string | undefined;
    const url = await dialog.prompt(prev ? "Edit link" : "Add link", { value: prev || "https://", placeholder: "https://…", body: prev ? "Clear the URL to remove the link." : undefined, allowEmpty: true });
    if (url === null) return;
    if (!url || url === "https://") c().extendMarkRange("link").unsetLink().run();
    else c().extendMarkRange("link").setLink({ href: url.trim() }).run();
  };

  const pickColor = (v: string) => {
    if (v) c().setColor(v).run(); else c().unsetColor().run();
    setColorOpen(false);
  };
  const colorPicker = variant === "full" && (
    <div className="editor-group ecolor" ref={colorRef}>
      <button type="button" data-tip="Text color" aria-label="Text color" aria-haspopup="true" aria-expanded={colorOpen}
        className={`ebtn ebtn-color ${color ? "is-active" : ""}`}
        onMouseDown={(e) => e.preventDefault()} onClick={() => setColorOpen((o) => !o)}>
        <Baseline size={15} style={color ? { color } : undefined} /><ChevronDown size={10} />
      </button>
      {colorOpen && (
        <div className="ecolor-pop" role="menu" aria-label="Text color">
          <button type="button" role="menuitem" className={`ecolor-swatch is-default ${!color ? "is-active" : ""}`} data-tip="Default"
            aria-label="Default color" onMouseDown={(e) => e.preventDefault()} onClick={() => pickColor("")}>A</button>
          {COLORS.map((o) => (
            <button key={o.value} type="button" role="menuitem" className={`ecolor-swatch ${color === o.value ? "is-active" : ""}`}
              data-tip={o.label} aria-label={o.label} style={{ color: o.value }}
              onMouseDown={(e) => e.preventDefault()} onClick={() => pickColor(o.value)}>A</button>
          ))}
        </div>
      )}
    </div>
  );

  const groups: Btn[][] = [
    [
      { icon: Bold, label: "Bold (⌘B)", compact: true, key: "bold", run: () => c().toggleBold().run() },
      { icon: Italic, label: "Italic (⌘I)", compact: true, key: "italic", run: () => c().toggleItalic().run() },
      { icon: Underline, label: "Underline (⌘U)", key: "underline", run: () => c().toggleUnderline().run() },
      { icon: Strikethrough, label: "Strikethrough", compact: true, key: "strike", run: () => c().toggleStrike().run() },
      { icon: Code, label: "Inline code", compact: true, key: "code", run: () => c().toggleCode().run() },
      { icon: Link, label: "Link", compact: true, key: "link", run: setLink },
    ],
    [
      { icon: Heading1, label: "Heading", key: "h1", run: () => c().toggleHeading({ level: 1 }).run() },
      { icon: Heading2, label: "Subheading", key: "h2", run: () => c().toggleHeading({ level: 2 }).run() },
      { icon: List, label: "Bulleted list", compact: true, key: "bulletList", run: () => c().toggleBulletList().run() },
      { icon: ListOrdered, label: "Numbered list", compact: true, key: "orderedList", run: () => c().toggleOrderedList().run() },
      { icon: ListChecks, label: "Checklist", compact: true, key: "taskList", run: () => c().toggleTaskList().run() },
      { icon: Quote, label: "Quote", key: "blockquote", run: () => c().toggleBlockquote().run() },
      { icon: SquareCode, label: "Code block", key: "codeBlock", run: () => c().toggleCodeBlock().run() },
      { icon: Minus, label: "Divider", run: () => c().setHorizontalRule().run() },
    ],
    [
      { icon: Eraser, label: "Clear formatting", run: () => c().unsetAllMarks().clearNodes().run() },
      { icon: Undo2, label: "Undo (⌘Z)", run: () => c().undo().run() },
      { icon: Redo2, label: "Redo (⇧⌘Z)", run: () => c().redo().run() },
    ],
  ];

  return (
    <div className={`editor editor-${variant}`}>
      <div className="editor-bar" role="toolbar" aria-label="Formatting">
        {groups.map((all) => all.filter((b) => variant === "full" || b.compact)).filter((g) => g.length).map((g, i) => (
          <Fragment key={i}><div className="editor-group">
            {g.map((b) => {
              const disabled = (b.label.startsWith("Undo") && !active.undo) || (b.label.startsWith("Redo") && !active.redo);
              return (
                <button key={b.label} type="button" data-tip={b.label} aria-label={b.label} disabled={disabled}
                  className={`ebtn ${b.key && active[b.key] ? "is-active" : ""}`}
                  onMouseDown={(e) => e.preventDefault()} onClick={b.run}>
                  <b.icon size={15} />
                </button>
              );
            })}
          </div>{i === 0 && colorPicker}</Fragment>
        ))}
      </div>
      <EditorContent editor={editor} />
      {pick && createPortal(
        <ul className="emoji-pick" role="listbox" aria-label="Emoji" style={{ left: pick.x, top: pick.y + 4 }}>
          {pick.items.map((it, i) => (
            <li key={it.emoji.char} role="option" aria-selected={i === pick.index} className={i === pick.index ? "is-active" : ""}
              onMouseDown={(e) => e.preventDefault()} onMouseEnter={() => setPick({ ...pick, index: i })} onClick={() => choose(editor.view, i)}>
              <span className="emoji-char">{it.emoji.char}</span><span className="emoji-name">:{it.name}:</span>
            </li>
          ))}
        </ul>,
        document.body,
      )}
    </div>
  );
}
