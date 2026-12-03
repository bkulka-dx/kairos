// Minimal Block Kit builders for modals. Everything is truncated to Slack's limits so a long
// project name or message can't make views.open / response_action fail.

/** Loose Block Kit object types — enough structure to be useful without pinning @slack/types. */
export type PlainText = { type: "plain_text"; text: string; emoji?: boolean };
export type Mrkdwn = { type: "mrkdwn"; text: string };
export type Option = { text: PlainText; value: string };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Block = { type: string; block_id?: string; [k: string]: any };
export type ModalView = {
  type: "modal";
  title: PlainText;
  blocks: Block[];
  submit?: PlainText;
  close?: PlainText;
  callback_id?: string;
  private_metadata?: string;
  clear_on_close?: boolean;
  notify_on_close?: boolean;
  external_id?: string;
};

export const LIMITS = {
  title: 24, button: 24, label: 2000, hint: 2000, placeholder: 150,
  optionText: 75, optionValue: 150, options: 100, sectionText: 3000,
  inputValue: 3000, blocks: 100, privateMetadata: 3000,
} as const;

const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
export const plain = (text: string, max: number = LIMITS.sectionText): PlainText => ({ type: "plain_text", text: cut(text, max), emoji: true });
export const mrkdwn = (text: string, max: number = LIMITS.sectionText): Mrkdwn => ({ type: "mrkdwn", text: cut(text, max) });

/** Static-select option. Text is truncated to 75 chars, value to 150. */
export const option = (text: string, value: string): Option => ({ text: plain(text || " ", LIMITS.optionText), value: value.slice(0, LIMITS.optionValue) });

type InputCommon = { optional?: boolean; hint?: string; placeholder?: string };
const input = (blockId: string, label: string, element: Block, o: InputCommon): Block => ({
  type: "input", block_id: blockId, optional: !!o.optional, label: plain(label, LIMITS.label),
  ...(o.hint ? { hint: plain(o.hint, LIMITS.hint) } : {}),
  element: { action_id: "v", ...element, ...(o.placeholder ? { placeholder: plain(o.placeholder, LIMITS.placeholder) } : {}) },
});

/** Plain text input. `values[blockId]` is the typed string. */
export function textInput(blockId: string, label: string, o: InputCommon & { initial?: string; multiline?: boolean; maxLength?: number } = {}): Block {
  const max = Math.min(o.maxLength ?? LIMITS.inputValue, LIMITS.inputValue);
  return input(blockId, label, {
    type: "plain_text_input", max_length: max,
    ...(o.multiline ? { multiline: true } : {}),
    ...(o.initial ? { initial_value: o.initial.slice(0, max) } : {}),
  }, o);
}

/** Date picker. `values[blockId]` is `YYYY-MM-DD` or null. */
export function datepicker(blockId: string, label: string, o: InputCommon & { initial?: string } = {}): Block {
  return input(blockId, label, { type: "datepicker", ...(o.initial ? { initial_date: o.initial } : {}) }, o);
}

/** Static select (first 100 options). `initial` is an option value. `values[blockId]` is the selected value or null. */
export function select(blockId: string, label: string, options: Option[], o: InputCommon & { initial?: string } = {}): Block {
  const opts = options.slice(0, LIMITS.options), init = o.initial != null ? opts.find((x) => x.value === o.initial) : undefined;
  return input(blockId, label, { type: "static_select", options: opts, ...(init ? { initial_option: init } : {}) }, o);
}

/** Multi static select. `values[blockId]` is a string[]. */
export function multiSelect(blockId: string, label: string, options: Option[], o: InputCommon & { initial?: string[] } = {}): Block {
  const opts = options.slice(0, LIMITS.options), init = opts.filter((x) => o.initial?.includes(x.value));
  return input(blockId, label, { type: "multi_static_select", options: opts, ...(init.length ? { initial_options: init } : {}) }, o);
}

/** Section of mrkdwn text. */
export const section = (text: string): Block => ({ type: "section", text: mrkdwn(text) });
export const context = (text: string): Block => ({ type: "context", elements: [mrkdwn(text)] });
export const divider = (): Block => ({ type: "divider" });

/** A modal view. Title/submit/close are truncated to 24 chars; blocks to 100. */
export function modal(o: { title: string; blocks: Block[]; submit?: string; close?: string; metadata?: string }): ModalView {
  return {
    type: "modal", title: plain(o.title, LIMITS.title), blocks: o.blocks.slice(0, LIMITS.blocks),
    ...(o.submit ? { submit: plain(o.submit, LIMITS.button) } : {}),
    close: plain(o.close ?? "Cancel", LIMITS.button),
    ...(o.metadata != null ? { private_metadata: o.metadata } : {}),
  };
}

/** A submit-less "done" view, e.g. to return from onSubmit. */
export const confirmView = (title: string, text: string): ModalView => modal({ title, blocks: [section(text)], close: "Done" });
