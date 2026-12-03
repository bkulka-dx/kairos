import { WebClient } from "@slack/web-api";
import type { SocketModeClient } from "@slack/socket-mode";
import { LIMITS, type ModalView } from "./blocks";
import { slackToMarkdown } from "./markdown";

export type Logger = Pick<Console, "log" | "warn" | "error">;

export type SlackAppOptions = {
  /** App-level token (xapp-…) with `connections:write`. */
  appToken: string;
  /** Bot User OAuth token (xoxb-…). */
  botToken: string;
  /** Registry key; one Socket Mode connection per name per process. Default "default". */
  name?: string;
  /** Defaults to console, prefixed with `[slack:<name>]`. */
  log?: Logger;
  /** onSubmit must answer within Slack's 3s window; after this many ms the modal is acked (closed) anyway. Default 2500. */
  submitTimeoutMs?: number;
};

/** What a message shortcut knows about the message it was invoked on. */
export type ShortcutContext = {
  callbackId: string;
  /** Raw Slack mrkdwn of the message. May be truncated in onSubmit to fit private_metadata (3000 chars). */
  text: string;
  /** `text` converted to Markdown. */
  markdown: string;
  /** Best-effort permalink to the message ("" if chat.getPermalink failed). */
  permalink: string;
  channel: string;
  ts: string;
  /** Author of the message (user id), if any. */
  user?: string;
  /** User who invoked the shortcut / submitted the modal. */
  actor?: string;
  team?: string;
  web: WebClient;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
};

export type SubmitContext = ShortcutContext & {
  /** Whatever the modal set as `private_metadata`, round-tripped. */
  metadata?: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  view: any;
};

/** block_id → selected_option.value | selected_date | value | selected_options values (etc.). */
export type SubmitValues = Record<string, string | string[] | null>;

/** Return a view to replace the modal (e.g. confirmView), `{ errors }` to flag fields, or nothing to close it. */
export type SubmitResult = ModalView | { errors: Record<string, string> } | void | undefined;

export type ShortcutHandlers = {
  modal: (ctx: ShortcutContext) => ModalView | Promise<ModalView>;
  onSubmit: (values: SubmitValues, ctx: SubmitContext) => SubmitResult | Promise<SubmitResult>;
};

export type SlackApp = {
  /** Connect Socket Mode. Safe to call repeatedly / across hot reloads: connects once per process per name.
   *  Never rejects; failures are logged and leave status().started false so a later start() can retry. */
  start(): Promise<void>;
  stop(): Promise<void>;
  status(): { connected: boolean; started: boolean };
  /** Register (or replace) a message shortcut by its manifest callback_id. Chainable. */
  shortcut(callbackId: string, handlers: ShortcutHandlers): SlackApp;
  web: WebClient;
};

type Ack = (response?: object) => Promise<void>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Dispatch = (body: any, ack: Ack) => Promise<void>;
type Entry = {
  started: boolean; connected: boolean; web: WebClient;
  socket?: SocketModeClient; ready?: Promise<void>;
  /** Re-pointed by every createSlackApp() call, so the long-lived socket always runs the latest code. */
  dispatch: Dispatch;
};

// The socket is started once per process, but events are routed through `entry.dispatch`, which every evaluation
// of the calling module re-points — so after a dev hot reload the latest handlers run, with no duplicate connections.
const g = globalThis as unknown as { __slackApps?: Map<string, Entry> };
const registry = (g.__slackApps ??= new Map<string, Entry>());

/** Envelope stored in the modal's private_metadata. */
type Envelope = { $sa: 1; t: string; p: string; c: string; s: string; u?: string; m?: string };

function pack(env: Envelope): string {
  let s = JSON.stringify(env);
  while (s.length > LIMITS.privateMetadata && env.t) {
    env.t = env.t.slice(0, Math.max(0, env.t.length - (s.length - LIMITS.privateMetadata) - 16));
    s = JSON.stringify(env);
  }
  return s;
}

function unpack(raw: string | undefined): Envelope | null {
  try { const e = JSON.parse(raw || ""); return e && e.$sa === 1 ? e : null; } catch { return null; }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function readValues(state: any): SubmitValues {
  const out: SubmitValues = {};
  for (const [blockId, actions] of Object.entries(state?.values ?? {})) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const a = Object.values(actions as Record<string, any>)[0];
    if (!a) { out[blockId] = null; continue; }
    if (Array.isArray(a.selected_options)) { out[blockId] = a.selected_options.map((o: { value: string }) => o.value); continue; }
    const multi = a.selected_users ?? a.selected_channels ?? a.selected_conversations;
    if (Array.isArray(multi)) { out[blockId] = multi; continue; }
    out[blockId] = a.selected_option?.value ?? a.selected_date ?? a.selected_time ?? a.selected_date_time?.toString()
      ?? a.selected_user ?? a.selected_channel ?? a.selected_conversation ?? a.value ?? null;
  }
  return out;
}

const once = (ack: Ack): Ack => { let done = false; return async (r) => { if (done) return; done = true; await ack(r); }; };

export function createSlackApp(opts: SlackAppOptions): SlackApp {
  const name = opts.name ?? "default";
  const base = opts.log ?? console;
  const tag = `[slack:${name}]`;
  const log: Logger = { log: (...a) => base.log(tag, ...a), warn: (...a) => base.warn(tag, ...a), error: (...a) => base.error(tag, ...a) };
  const submitTimeout = opts.submitTimeoutMs ?? 2500;

  let entry = registry.get(name);
  if (!entry) registry.set(name, (entry = { started: false, connected: false, web: new WebClient(opts.botToken), dispatch: async (_b, ack) => { await ack(); } }));
  const e = entry;
  const shortcuts = new Map<string, ShortcutHandlers>();

  e.dispatch = async (body, rawAck) => {
    const ack = once(rawAck);
    try {
      if (body.type === "message_action" && shortcuts.has(body.callback_id)) {
        await ack();
        const h = shortcuts.get(body.callback_id)!;
        const channel: string = body.channel?.id ?? "", ts: string = body.message?.ts ?? body.message_ts ?? "";
        const text: string = body.message?.text ?? "";
        let permalink = "";
        try { permalink = (await e.web.chat.getPermalink({ channel, message_ts: ts })).permalink ?? ""; } catch { /* best effort */ }
        const ctx: ShortcutContext = {
          callbackId: body.callback_id, text, markdown: slackToMarkdown(text), permalink, channel, ts,
          user: body.message?.user, actor: body.user?.id, team: body.team?.id, web: e.web, body,
        };
        const view = await h.modal(ctx);
        const env: Envelope = { $sa: 1, t: text, p: permalink, c: channel, s: ts, u: ctx.user, m: view.private_metadata };
        await e.web.views.open({
          trigger_id: body.trigger_id,
          view: { ...view, callback_id: body.callback_id, private_metadata: pack(env) } as unknown as Parameters<WebClient["views"]["open"]>[0]["view"],
        });
        return;
      }
      if (body.type === "view_submission" && shortcuts.has(body.view?.callback_id)) {
        const h = shortcuts.get(body.view.callback_id)!;
        const env = unpack(body.view.private_metadata);
        const text = env?.t ?? "";
        const ctx: SubmitContext = {
          callbackId: body.view.callback_id, text, markdown: slackToMarkdown(text), permalink: env?.p ?? "",
          channel: env?.c ?? "", ts: env?.s ?? "", user: env?.u, actor: body.user?.id, team: body.team?.id,
          metadata: env ? env.m : body.view.private_metadata, web: e.web, body, view: body.view,
        };
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timedOut = new Promise<"timeout">((r) => { timer = setTimeout(() => r("timeout"), submitTimeout); });
        const run = Promise.resolve(h.onSubmit(readValues(body.view.state), ctx));
        const res = await Promise.race([run, timedOut]).finally(() => clearTimeout(timer));
        if (res === "timeout") {
          log.warn(`onSubmit for "${ctx.callbackId}" took longer than ${submitTimeout}ms; closing the modal`);
          await ack();
          run.catch((err) => log.error("onSubmit failed after timeout:", err));
          return;
        }
        if (res && "errors" in res) await ack({ response_action: "errors", errors: res.errors });
        else if (res && "type" in res) await ack({ response_action: "update", view: res });
        else await ack();
        return;
      }
      await ack();
    } catch (err) {
      log.error("interaction failed:", err);
      await ack().catch(() => {});
    }
  };

  const app: SlackApp = {
    web: e.web,
    status: () => ({ connected: e.connected, started: e.started }),
    shortcut(callbackId, handlers) { shortcuts.set(callbackId, handlers); return app; },
    start() {
      if (e.started) return e.ready ?? Promise.resolve();
      e.started = true;
      e.ready = (async () => {
        const { SocketModeClient } = await import("@slack/socket-mode");
        const sm = new SocketModeClient({ appToken: opts.appToken });
        e.socket = sm;
        sm.on("connected", () => { e.connected = true; log.log("Socket Mode connected"); });
        sm.on("disconnected", () => { e.connected = false; });
        sm.on("interactive", ({ body, ack }: { body: unknown; ack: Ack }) => e.dispatch(body, ack));
        await sm.start();
      })().catch((err) => {
        e.started = false; e.socket = undefined; e.ready = undefined;
        log.error("Socket Mode failed to start:", err?.message ?? err);
      });
      return e.ready;
    },
    async stop() {
      const sm = e.socket;
      e.started = false; e.connected = false; e.socket = undefined; e.ready = undefined;
      if (sm) await sm.disconnect().catch((err: unknown) => log.error("disconnect failed:", err));
    },
  };
  return app;
}
