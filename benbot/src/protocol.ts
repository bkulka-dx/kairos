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

export type ChatSummary = {
  id: string; title: string; created: number; updated: number; model?: string; count: number;
  /** In GET /chats: a turn is running right now (several chats can answer at once), and whether it's waiting on an approval. */
  running?: boolean; waiting?: boolean;
};
export type Chat = Omit<ChatSummary, "count" | "running" | "waiting"> & {
  sessionId?: string; alwaysAllow?: string[]; messages: Message[];
  /** Context already sent in this session (item id → fingerprint), so unchanged items aren't re-sent. Reset on compaction. */
  ctxSent?: Record<string, string>;
  /**
   * Code-change mode runs in its own Claude Code session, so nothing read from Slack, email or notes earlier in the chat is
   * in its context.
   */
  codeSessionId?: string;
  /** The working directory that code session ran in (its stage); a session only resumes in the same one. */
  codeCwd?: string;
};

export type PermissionRequest = {
  id: string; toolUseId?: string; tool: string; title?: string; description?: string; input: unknown;
  /** Code-change mode: an Edit/Write to approve, shown as a diff (the ask_approval card, with Apply / Reject only). */
  code?: { file: string; diff: string; added: number; removed: number; created: boolean };
};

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
  /** The app will reload once this turn ends: "client" reloads the page, "restart" waits for the server to come back first. */
  | { t: "reload"; mode: "client" | "restart" }
  | { t: "error"; text: string };

export type ModelOption = { id: string; label: string; hint?: string };

export type BenbotInfo = {
  name: string; models: ModelOption[]; defaultModel: string; components: string[];
  /** Code-change mode is available (the app configured it). */
  code?: boolean;
  /** Changes every time the server process starts (the client waits for a new one after a restart). */
  boot?: string;
};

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
  /**
   * Code-change mode for this turn: set only by the sidebar's toggle or the user's click on the "turn on code-change mode"
   * card, never by the model. The turn gets file and code tools and none of the app's other tools.
   */
  codeMode?: boolean;
  /** Run this turn with an app-defined skill (BenbotConfig.skills resolves the name to its instructions). Set by app UI, e.g. a menu action. */
  skill?: string;
  /** "bypass" (default) runs tools without asking; "ask" shows an approval card for risky ones. Code-change diffs always ask. */
  permissions?: "bypass" | "ask";
};
