# Tasks

A personal task manager for account work. It runs locally on your Mac.

- **Tasks:** Today, and a do-order Tasks list you can switch to Day, Week or Month calendar layouts. The hierarchy is Project › Initiative › Task › Subtasks. Tasks can repeat, carry tags, link to accounts and people, and have rich-text notes and comments.
- **Effort and capacity:** every to-do gets an effort size (LOE), and each day shows how booked it is: meetings plus sized to-dos against your workday. See [Effort (LOE)](#effort-loe).
- **Claude mode:** Claude Haiku files new tasks (project, priority, due date, effort, tags) and writes the Today summary, which flags days that are over capacity. Typed tokens such as `p1`, `~m`, `#project`, `@account`, `+tag` and `fri` always win.
- **benbot:** an AI sidebar (⌘J) that can read and change your tasks, from the sibling [`../benbot`](../benbot) package.
- **Accounts and People:** health, tier, ARR, renewals, contacts and notes, plus an Analytics page.
- **Daily sync (06:00):** `/daily-sync` runs `/slack-sync` (CE requests, then the people on them) and `/google-sync`. Each meeting from today through the next 14 days becomes a task due that day, with its time and a Join link. Google Calendar is the source of truth: changed meetings update their task, and deleted, cancelled or declined meetings remove it. New Gmail becomes **ghost tasks** at the top of Today, which you Accept (a real task) or Decline. Run it all on demand with `/daily-sync`, or one part with `/slack-sync` or `/google-sync`.
- **Integrations (optional):** a Slack daily digest, a daily CE ticket sync from #customerengineering (Tickets page), DX CLI data per account, and a Staff Tools bookmarklet. See [docs/dx-integration-plan.md](docs/dx-integration-plan.md).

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

## Run

```bash
npm install
npm run dev    # stops anything on :3000, then starts the dev server with hot reload
npm run prod   # build and start the production server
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
| `GCAL_SYNC_DAYS` | Google Calendar window in days (default `14`). Other `GCAL_*` settings are documented in `lib/gcal.ts` |
| `DX_*` | DX integration settings, documented in `docs/dx-integration-plan.md` |
