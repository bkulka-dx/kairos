// Wire + storage types shared by the benbot server and React client.

/** A file the user attached to a message. Stored server-side; `url` serves it back. */
export type Attachment = {
  id: string;
  name: string;
  mime: string;
  size: number;
  kind: "image" | "pdf" | "text";
  url?: string;
};

/** Context the host app attaches to a turn (current page, selected record…). Shown as chips. */
export type ContextItem = {
  id: string;
  label: string;
  /** Short kind label, e.g. "Task", "Project", "Page". */
  kind?: string;
  /** Detail sent to the model (not shown in full). With a server `resolveContext`, the server fills this in from `ref`. */
  detail?: string;
  /** What this item points at, so the server can look it up fresh and size it to the augmentation level. */
  ref?: ContextRef;
  /** Explicitly attached by the user (right-click → Ask, selection): sent first and never trimmed to a label. */
  pinned?: boolean;
};

/** A pointer the server resolves into context: an entity (`type` + `id`), a set of ids, or captured text. */
export type ContextRef = { type: string; id?: string; ids?: string[]; text?: string };

/** How much context benbot adds to each message. Higher levels are more useful and cost more tokens. */
export type AugmentLevel = "low" | "medium" | "high" | "xhigh";

export type ToolStatus = "running" | "awaiting" | "done" | "error" | "denied";

export type Part =
  | { type: "text"; id: string; text: string }
  | { type: "thinking"; id: string; text: string }
  | { type: "tool"; id: string; name: string; input: unknown; status: ToolStatus; output?: string; images?: string[] }
  | { type: "ui"; id: string; kind: string; data: Record<string, unknown>; interactive?: boolean; response?: unknown }
  | { type: "error"; id: string; text: string };

export type TurnMeta = { model?: string; durationMs?: number; costUsd?: number; inputTokens?: number; outputTokens?: number; stopped?: boolean };

export type Message = {
  id: string;
  role: "user" | "assistant";
  ts: number;
  parts: Part[];
  /** user only */
  attachments?: Attachment[];
  context?: ContextItem[];
  /** user only: this message answers an interactive component */
  answers?: { partId: string; kind: string };
  meta?: TurnMeta;
};

export type ChatSummary = { id: string; title: string; created: number; updated: number; model?: string; count: number };
export type Chat = Omit<ChatSummary, "count"> & {
  sessionId?: string; alwaysAllow?: string[]; messages: Message[];
  /** Context already sent in this session (item id → fingerprint), so unchanged items aren't re-sent. Reset on compaction. */
  ctxSent?: Record<string, string>;
};

export type PermissionRequest = { id: string; toolUseId?: string; tool: string; title?: string; description?: string; input: unknown };

/** Newline-delimited JSON events streamed from POST /chat. */
export type StreamEvent =
  | { t: "start"; chatId: string; user: Message; assistantId: string; title: string }
  | { t: "part"; part: Part }
  | { t: "delta"; id: string; text: string }
  | { t: "tool"; id: string; status: ToolStatus; output?: string; images?: string[] }
  | { t: "permission"; req: PermissionRequest }
  | { t: "permission_done"; id: string }
  | { t: "status"; text: string }
  | { t: "done"; meta: TurnMeta }
  | { t: "error"; text: string };

export type ModelOption = { id: string; label: string; hint?: string };

export type BenbotInfo = { name: string; models: ModelOption[]; defaultModel: string; components: string[] };

/** What the client sends to start a turn. */
export type TurnRequest = {
  chatId?: string;
  text: string;
  model?: string;
  attachments?: { name: string; mime: string; data: string /* base64, no prefix */ }[];
  context?: ContextItem[];
  /** Answer to an interactive component (choices/form/app-defined). */
  respond?: { partId: string; value: unknown };
  /** Context augmentation strength. Default "medium". */
  augment?: AugmentLevel;
};
