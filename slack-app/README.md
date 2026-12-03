# slack-app

A small adapter for building Slack **message shortcuts** that run over **Socket Mode**. A user picks the shortcut on a message, a modal opens, and your code handles the submission. You don't need a public URL, and you don't need Bolt.

- `createSlackApp({ appToken, botToken, name?, log? })` gives you `{ start, stop, status, shortcut, web }`.
- `app.shortcut(callbackId, { modal, onSubmit })` opens your modal for the message, then hands `onSubmit` a flat `values` map. `onSubmit` can return a confirmation view, `{ errors }`, or nothing (which closes the modal).
- Block Kit helpers that truncate to Slack's limits: `textInput`, `datepicker`, `select`, `multiSelect`, `option`, `section`, `context`, `divider`, `modal`, `confirmView`.
- `slackToMarkdown` (Slack mrkdwn to Markdown), `markdownQuote`, `firstLine`.
- Every interaction is acked inside Slack's 3s window, including when your handler throws or is slow.

The package ships its TypeScript source directly. There is no build step.

## Install

```json
"dependencies": {
  "slack-app": "file:../slack-app",
  "@slack/socket-mode": "^3.2.0",
  "@slack/web-api": "^8.5.0"
}
```

`@slack/socket-mode` and `@slack/web-api` are peer dependencies. With Next.js you may need `transpilePackages: ["slack-app"]`, and you may want `serverExternalPackages: ["@slack/socket-mode", "@slack/web-api"]`.

## Slack setup

1. Create the app from [`manifest.example.yaml`](./manifest.example.yaml) and fill in the placeholders. Its `callback_id` must match the one you register with `app.shortcut(...)`.
2. Under **Basic Information → App-Level Tokens**, create a token with `connections:write`. That is `SLACK_APP_TOKEN` (`xapp-…`).
3. Under **Install App**, install the app and copy the Bot User OAuth Token. That is `SLACK_BOT_TOKEN` (`xoxb-…`).

Bot scope: `commands`. That covers shortcuts, `views.open` and `chat.getPermalink` for messages the shortcut is invoked on. If you also want to post messages, add `chat:write`.

## Example: "Save as task"

```ts
// lib/slackApp.ts (server only)
import { createSlackApp, modal, textInput, datepicker, select, option, confirmView, markdownQuote, firstLine } from "slack-app";

export const slack = createSlackApp({
  appToken: process.env.SLACK_APP_TOKEN!,
  botToken: process.env.SLACK_BOT_TOKEN!,
  name: "tasks",
});

slack.shortcut("save_as_task", {
  modal: async (ctx) => {
    const projects = await listProjects();
    return modal({
      title: "Save as task", submit: "Save",
      metadata: JSON.stringify({ source: "slack" }),   // round-tripped to onSubmit as ctx.metadata
      blocks: [
        textInput("title", "Task", { initial: firstLine(ctx.markdown) || "Slack message", maxLength: 300 }),
        datepicker("due", "Due", { optional: true }),
        select("pri", "Priority", [1, 2, 3, 4].map((p) => option(`P${p}`, String(p))), { initial: "4" }),
        select("proj", "Project", projects.map((p) => option(p.name, p.id)), { optional: true, placeholder: "Inbox" }),
      ],
    });
  },
  onSubmit: async (values, ctx) => {
    if (!String(values.title ?? "").trim()) return { errors: { title: "Give it a title" } };
    const desc = [markdownQuote(ctx.markdown), ctx.permalink && `[Open in Slack](${ctx.permalink})`].filter(Boolean).join("\n\n");
    const id = await createTask({ title: values.title as string, due: values.due as string | null, pri: Number(values.pri), projId: values.proj as string | null, desc });
    return confirmView("Saved", `✅ Saved. <${process.env.APP_URL}/#t=${id}|Open it>`);
  },
});
```

```ts
// instrumentation.ts (Next.js)
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.SLACK_APP_TOKEN && process.env.SLACK_BOT_TOKEN) {
    const { slack } = await import("./lib/slackApp");
    slack.start();   // never rejects; errors are logged
  }
}
```

`slack.status()` returns `{ connected, started }`, which is useful for a settings or health page. `slack.web` is the shared `WebClient`.

### Handler details

- **`ShortcutContext`** contains:
  - `text` (the raw mrkdwn) and `markdown` (converted)
  - `permalink` (best effort; `""` on failure)
  - `channel` and `ts`
  - `user` (the message author) and `actor` (the person who invoked the shortcut)
  - `team`, `web`, and the raw `body`
- **`SubmitContext`** has the same fields, rebuilt from the modal's `private_metadata`, plus:
  - `metadata`: whatever your modal set as `private_metadata`
  - `view`: the raw submitted view
- **Message text in `onSubmit` may be truncated.** The message text travels inside `private_metadata`, which is capped at 3000 chars. If the text doesn't fit, it is truncated in `onSubmit`. Keep your own metadata small.
- **`values` maps each block_id to one value**, taken from the block's first action, and it is `null` when the field is empty:
  - `selected_option.value`, `selected_date`, `selected_time`, `selected_user`, `selected_channel`, `selected_conversation`, or `value`
  - for multi-selects, a `string[]`
- **`onSubmit` has a deadline.** It must return within `submitTimeoutMs` (default 2500ms). If it takes longer, the modal is acked (closed) and the handler keeps running in the background. Push slow work after the ack, for example by posting a follow-up message with `ctx.web`.
- **What `onSubmit` returns decides what happens to the modal:**
  - a view: `response_action: "update"`
  - `{ errors: { block_id: msg } }`: `response_action: "errors"`
  - nothing: the modal closes

## Hot reload

The Socket Mode connection is opened once per process for each `name`. It is kept in a `globalThis` registry, so calling `start()` again does nothing, and so does a dev hot reload that re-runs your module. Incoming events are not bound to the first module evaluation. They go through a function that every `createSlackApp()` call re-points, so after a hot reload the socket runs your latest `modal` and `onSubmit` code, with no duplicate connections and no restart. One consequence: create each named app in exactly one module. If two modules call `createSlackApp` with the same `name`, whichever was evaluated last handles events.

## Typecheck

`npm run typecheck` needs this package's own `node_modules`. If you haven't installed them, `npm run typecheck:local` resolves `@slack/*` and `@types/node` from `../tasks/node_modules`, using `tsconfig.check.json`.
