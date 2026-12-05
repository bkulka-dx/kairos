# Tasks

A personal task manager for account work. It runs locally on your Mac.

- **Tasks:** Today, and a do-order Tasks list you can switch to Day, Week or Month calendar layouts. The hierarchy is Project › Initiative › Task › Subtasks. Tasks can repeat, carry tags, link to accounts and people, and have rich-text notes and comments.
- **Effort and capacity:** every to-do gets an effort size (LOE), and each day shows how booked it is: meetings plus sized to-dos against your workday. See [Effort (LOE)](#effort-loe).
- **Claude mode:** Claude Haiku files new tasks (project, priority, due date, effort, tags) and writes the Today summary, which flags days that are over capacity. Typed tokens such as `p1`, `~m`, `#project`, `@account`, `+tag` and `fri` always win.
- **benbot:** an AI sidebar (⌘J) that can read and change your tasks, from the sibling [`../benbot`](../benbot) package.
- **Accounts and People:** health, tier, ARR, renewals, contacts and notes, plus an Analytics page.
- **Daily sync (06:00):** `/daily-sync` runs `/slack-sync` (CE requests, then the people on them) and `/google-sync`. Each meeting from today through the next 14 days becomes a task due that day, with its time and a Join link. Google Calendar is the source of truth: changed meetings update their task, and deleted, cancelled or declined meetings remove it. New Gmail becomes **ghost tasks** at the top of Today, which you Accept (a real task) or Decline. Run it all on demand with `/daily-sync`, or one part with `/slack-sync` or `/google-sync`.
- **DX (the product our customers run):** benbot and the skills use the allowlisted `dx` CLI as their main evidence: snapshots and team breakdowns, scorecards, the software catalog, read-only Data Studio SQL, and workflows. Data comes per account (org token) or through a staff token (the Staff Tools adapter). `/investigate-ticket` checks DX first, `/daily-sync` turns new DX signals into ghost tasks, and DX changes benbot drafts wait on an approval card before anything runs. See [docs/dx-integration-plan.md](docs/dx-integration-plan.md).
- **Integrations (optional):** a Slack daily digest, a daily CE ticket sync from #customerengineering (Tickets page), and a Staff Tools bookmarklet (task, link, or Ask benbot about the page).

## Docs and synced docs

The **Docs** page (sidebar) has two tabs:
- **Library:** every document you track, each linked to any number of **tasks, tickets, accounts and people** (`lib/docs.ts`).
  - **Notes** are the pages in your 📓 Notes space (meeting, account, person and daily-log kinds), mirrored by `/notes-sync`. Edit them in
    Confluence. The sync links each to its account, people and meeting.
  - **Any other doc** is added by pasting its link: a Confluence page, Google Doc, **Google Slides** deck, **Google Sheet**, Slack canvas
    or file, or a **Slack channel** (`https://<workspace>.slack.com/archives/C…`: its name and latest messages). Tasks reads its title, last-modified time, owner and a one-line summary through the claude.ai connectors (never by fetching
    docs.google.com), plus the Slides outline with speaker notes, or the Sheet's tab names and first rows. It's read again once a day, at the
    end of the notes sync, and on **Refresh**. Settings: `DOCS_READ_MODEL` (default Haiku), `DOCS_READ_MAX`. Code: `lib/docsServer.ts`,
    `../notes/src/server/docmeta.ts`.
  - **Links:** add them from the doc, or from **Linked docs** on a task, ticket, account or person (paste a link or search). A link is two-way.
    Links a sync made (a note's account, people and meeting, and any task a doc mentions by ref, like `T-259`) are marked *auto*. A sync only
    replaces auto links, and when a re-read finds no meeting (or account, or people) the earlier ones stay. Links you add are never removed by a
    sync, and an auto link you remove stays removed.
  - Click a doc to open it: details and links on the left, the doc on the right (rendered content; the Slides outline or the Sheet preview,
    or either one embedded). **Back** or Esc returns to the library. Right-click a doc anywhere for **Ask benbot ›**.
  - Content is cached in `data/doc-content/` (not in `tasks.json`). MCP: `list_docs`, `get_doc`, `add_doc`, `remove_doc`, `link_doc`,
    `unlink_doc`, `refresh_doc`.
- **Synced docs:** documents kept the same across apps. Each has one **source** (a Confluence page, Google Doc, Google Sheet, Slack canvas or
  Slack file) and **copies** in the others: links to existing documents, or new ones the sync creates. The daily sync reads the source and
  writes it into every copy (converted to that app's format, under a "Synced from …" line), then reads each copy back to remember it.
  - Edit the source. A copy edited in its own app since the last sync is a **conflict**: it's left alone until you click **Overwrite**.
  - Copies already up to date are skipped. An empty or unreadable source never blanks its copies.
  - Each source app has its own sync, all inside `/daily-sync`: `/confluence-sync` (also runs `/notes-sync`), `/google-sync` → `/docs-sync`
    and `/sheets-sync`, and `/slack-sync` (canvases and files). **Sync now** on the page, or the `sync_docs` MCP tool, runs them on demand.
  - Limits: Docs tables are copied as tab-separated lines, Sheets copies get one row per line (tables keep their cells), Slack files can be a
    source but not a copy, Google Slides can be neither yet, and inline images aren't copied.
  - The model only makes the calls the app planned; the app builds every write itself from what the reads returned (`../notes/src/server/docsync.ts`).
  - Settings: `DOCS_SYNC=off`, `DOCS_SYNC_MODEL`, `DOCS_SYNC_MAX`, `DOCS_SYNC_PARENT` (parent page for new Confluence copies; default the notes
    root), `DOCS_SYNC_FOLDER` (Drive folder for new Docs and Sheets).
- **Questions** (top of the Docs page, and on Today): when benbot needs something to act on a note (an action item with no owner, an unclear
  date or account), it asks. The question goes on the Confluence page as a highlighted inline comment, and here as a form. Answer either way
  (fill the form, or reply to the comment). The model benbot picked when it asked then applies the answer to that passage, smallest first:
  Haiku → Sonnet → Opus, moving up only when one can't. Past Opus, or when it's your own work, it becomes a ghost task instead. It never
  uses a bigger model. Questions come from the notes sync (at most two per page) or from benbot in chat (`ask_note_question`).
  Settings: `NOTES_QUESTIONS=off`, `NOTES_QUESTIONS_MAX`. Code: `../notes/src/server/questions.ts`, `lib/noteQuestions.ts`.

## Effort (LOE)

Every to-do gets a t-shirt size for how long it takes you, hands-on:

| Size | Time | Planned as |
| --- | --- | --- |
| XS | under 5 min, trivial | 0 (negligible) |
| S | under 30 min | 30m |
| M | under 1 hour | 1h |
| L | under 2 hours | 2h |
| XL | under 4 hours | 4h |
| Epic | under 8 hours | 8h (break it down) |

- **Nothing is bigger than Epic.** Work over 8 hours is several tasks.
- **An Epic must be broken into subtasks:** at least two XL, ideally L and M pieces, each sized. Until then it's flagged ("Break it down" asks benbot to do it).
- **Subtasks roll up.** A task with sized subtasks takes their sum as its size (kept in step on every save), so you size the subtasks, and put the task's own work in a subtask. Each subtask counts on its own day, or the task's when undated. Subtasks adding up to more than 8 hours means it should be split into separate tasks.
- **Meetings** have no size: their calendar time counts.

Set a size in the task panel, from the right-click menu, with the composer's Size picker, or by typing `~m`, `~xl`, `~epic`, `~45m` or `~2h` in quick add. Claude estimates it when it files a task, and ghost tasks arrive with an estimate.

**Capacity when adding work.** Every new task is checked against its day:
- Adding one that puts the day over shows a toast that fixes it in one undoable step: **Make room** (move lower-priority to-dos to the next workdays with room) or **Move to** the nearest workday with room.
- A ghost task whose day would go over shows a **Make room** checkbox with the planned moves, on by default, applied when you Accept it.
- When Claude files a task without a stated date, it picks the earliest workday with room.
- The MCP tools (`create_task`, `quick_add`, `update_task`, `accept_suggestion` with `make_room`) return the day's capacity and the same plan.
- Recurring tasks, meetings, subtasks, P1s and anything as important as the new work are never moved.

**Capacity.** Each day has a workday of 8 hours (Settings › Planning). Booked time is that day's meetings plus its sized to-dos; open work from earlier days is carried into today, and today also counts what you've finished. You can see it in the Today capacity card, in the meter on each day's group header and calendar cell, and through the `get_capacity` MCP tool. Unsized to-dos are listed so you can size them (`size_tasks`, or "Size them" to ask benbot). The math lives in `lib/capacity.ts`.

## Loom

Loom (meeting recordings from Loom AI for Meetings, and async videos) is where call transcripts come from. Tasks reads it through the
claude.ai Atlassian connector, using this machine's Claude Code login. It only reads; it never shares, comments on or edits a recording.
- **MCP tools** (for benbot and Claude Code): `list_loom_recordings` lists recordings by date, or by meeting task (`task: "T-42"` finds that call's
  recording), each matched to its calendar meeting task. `get_loom_recording` reads the AI brief, action items, transcript and comments by Loom
  link, ARI or meeting task ref. `loom_status` shows the site and the last read.
- **How:** `lib/loomServer.ts` has Haiku drive the connector. A hook takes the raw responses before the model sees them, so transcripts aren't
  sent through the model. Parsers and meeting matching are in `lib/loom.ts`. Content is cached in `data/loom/`, and the recordings list in `data/loom.json`.
- **Settings:** `LOOM_SITE` (default `NOTES_SITE`, `hello.atlassian.net`) and `LOOM_MODEL` (default `claude-haiku-5-5`).
- The notes sync still files new meeting recordings into Confluence and proposes ghost tasks from their action items (`NOTES_LOOM=off` to stop).

## AI usage

Analytics › **AI usage** shows every model call the app makes, plus the Claude Code sessions you run in this repo:
- **Where it comes from:** every Agent SDK / API call goes through one wrapper (`trackQuery` / `recordUsage` in `benbot/src/server/usage.ts`),
  which reports the real token counts from the SDK's result message into `data/ai-usage.jsonl`, kept 90 days (pruned at startup).
  Claude Code development sessions are read from Claude Code's own transcripts (`lib/devUsage.ts`; `DEV_USAGE=off` to leave them out).
- **Cost** is tokens × the price table in `lib/aiPricing.ts` (list prices; on a subscription that isn't what you're billed).
- **Filters:** ignore call types, pick models, show failed calls only, app vs development; every table sorts by any column.
- benbot can report it too: the `get_ai_usage` MCP tool.

## benbot code-change mode

benbot can change this app's own code, but only in **code-change mode**: off by default, turned on per chat with the `</>` button in the
sidebar (or by your click on the card benbot shows when you ask it for a code change). While it's on:
- That turn has no Slack, email, Confluence, web or task tools, and runs in its own session.
- File tools are limited to the repo (`..`); secrets, `data/`, `node_modules`, `.git` and build output are off limits, and package.json,
  npm config, `scripts/`, tsconfig and `.claude/` can't be written. Bash runs only an exact allowlist (typecheck, tests, check build, git status/diff).
- Every edit shows a diff with **Apply / Reject**. Before the first one, the code is snapshotted (`git stash list`) and each file is backed up,
  so `revert_last_change` can undo a turn.
- `reload_app` runs the typechecks and tests and only reloads when they pass. In dev the page reloads (hot reload already applied the code);
  under `npm run prod` it builds into `.next-staging`, and `scripts/dev.mjs` swaps it in and restarts. The chat reopens after.
- Every change is logged to the usage log as `benbot-code`. Config: `CODE` in `lib/benbot.ts`; guards: `benbot/src/server/code.ts`.

## Run

```bash
npm install
npm run dev    # stops anything on :3000, then starts the dev server with hot reload
npm run prod   # build and start the production server
npm test       # unit tests (Node's test runner on the TypeScript sources)
npm run typecheck
```

Open http://localhost:3000. The server binds to `127.0.0.1` by default because the app has no login. Set `HOST=0.0.0.0` to allow LAN access.

Claude features use this machine's Claude Code login. Set `ANTHROPIC_API_KEY` to call the API directly instead.

## Data

Everything is stored in `data/tasks.json`, or in the file named by `TASKS_FILE`. Use **Export** and **Import** on the Settings page to back it up or restore it. DX tokens are kept in the macOS Keychain, never in the data file.

## Logs

Console output and errors from both the browser and the server are written to `data/logs/YYYY-MM-DD.jsonl`, one file per day, kept for 14 days. This covers every `console.*` call, uncaught errors, unhandled promise rejections, failed or erroring `fetch` calls, failed script/style loads, render crashes, and server request errors. The console itself is unchanged. The client side is in `instrumentation-client.ts`, and the server side is in `lib/serverLog.ts` (started from `instrumentation.ts`).

```bash
npm run logs                  # last 50 entries
npm run logs -- -f --errors   # follow, errors only
npm run logs -- -s client -q links -n 100   # browser entries mentioning "links"
npm run logs -- --help
```

`GET /api/log?level=warn&src=client&q=…&limit=…` returns the same entries as JSON (local only).

## Configuration (`.env.local`, all optional)

| Variable | Purpose |
| --- | --- |
| `PORT`, `HOST` | Server port (default `3000`) and bind address (default `127.0.0.1`) |
| `TASKS_FILE` | Path to the data file |
| `ANTHROPIC_API_KEY` | Use the Anthropic API instead of the Claude Code login |
| `SLACK_WEBHOOK_URL`, `SLACK_DIGEST_TIME`, `SLACK_DIGEST_SKIP_WEEKENDS` | Daily digest (default time `08:30`) |
| `DAILY_SYNC`, `DAILY_SYNC_TIME` | The daily sync (`/daily-sync`: CE requests and their people from Slack, then Google Calendar meetings). `off` to disable; time defaults to `06:00` |
| `GMAIL_SYNC`, `GMAIL_QUERY`, `GMAIL_MAX` | Email → ghost tasks: `off` to skip, extra Gmail search terms (default skips Promotions, Social, Forums), most proposals per run (default `15`). See `lib/gmail.ts` |
| `LOOM_SITE`, `LOOM_MODEL` | Loom reads: the Atlassian site with your Loom workspace (default `NOTES_SITE`) and the model that drives the connector. See [Loom](#loom) |
| `GCAL_SYNC_DAYS` | Google Calendar window in days (default `14`). Other `GCAL_*` settings are documented in `lib/gcal.ts` |
| `DX_*` | DX integration settings, documented in `docs/dx-integration-plan.md` |
