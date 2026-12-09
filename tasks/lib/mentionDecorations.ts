// A tiptap Extension that highlights mentions and glossary terms (lib/mentions.ts) directly over an editor's rendered
// text, for fields that are edited or viewed in place — task descriptions, comments — rather than rendered from a
// markdown string (see components/Analyses.tsx, lib/dxGlossary.ts for that path, which runs tagMentions() on HTML
// instead). Decorations are visual only: they're never part of the document, so they can't affect what's saved, and
// they update live as `opts()` changes (new text, new Haiku-learned terms) without recreating the editor.
import { Extension } from "@tiptap/react";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import type { Node as PMNode } from "@tiptap/pm/model";
import { buildIndex, findMentions, type Src } from "./mentions";
import type { GlossaryTerm } from "./dxGlossary";

export type TagOptions = { S: Src; glossary: GlossaryTerm[] };
const key = new PluginKey<DecorationSet>("mentionDecorations");

/** Each text node's content and starting document position, skipping anything marked `code` (same as lib/mentions.ts's
 * SKIP for `<code>`/`<pre>`), so a match in the concatenated plain text can be mapped back to a document position. */
function textRuns(doc: PMNode) {
  const runs: { at: number; text: string }[] = [];
  doc.descendants((node, pos) => {
    if (node.isText && node.text && !node.marks.some((m) => m.type.name === "code")) runs.push({ at: pos, text: node.text });
  });
  return runs;
}

function decorate(doc: PMNode, opts: TagOptions | null): DecorationSet {
  if (!opts) return DecorationSet.empty;
  const runs = textRuns(doc);
  if (!runs.length) return DecorationSet.empty;
  const text = runs.map((r) => r.text).join("");
  const hits = findMentions(text, buildIndex(opts.S, opts.glossary));
  if (!hits.length) return DecorationSet.empty;
  const posAt = (off: number) => {
    let i = 0, acc = 0;
    while (i < runs.length - 1 && acc + runs[i].text.length <= off) acc += runs[i++].text.length;
    return runs[i].at + (off - acc);
  };
  return DecorationSet.create(doc, hits.map((h) =>
    Decoration.inline(posAt(h.start), posAt(h.end), { class: `mention mention-${h.kind}`, "data-hover": `${h.kind}:${h.id}` })));
}

/** `opts()` is read fresh on every (re)decoration, so the caller can back it with a ref that tracks live props. */
export function mentionDecorations(opts: () => TagOptions | null) {
  return Extension.create({
    name: "mentionDecorations",
    addProseMirrorPlugins() {
      return [new Plugin({
        key,
        state: {
          init: (_, state) => decorate(state.doc, opts()),
          apply: (tr, old) => (tr.docChanged || tr.getMeta(key) ? decorate(tr.doc, opts()) : old),
        },
        props: { decorations: (state) => key.getState(state) },
      })];
    },
  });
}

/** Call after `opts()`'s result changes (new S, new glossary) without a doc change, so decorations pick it up. */
export function redecorate(view: EditorView) {
  view.dispatch(view.state.tr.setMeta(key, true));
}
