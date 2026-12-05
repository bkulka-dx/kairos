---
name: google-sync
description: Sync Google into Tasks — Calendar meetings become tasks (Google Calendar is the source of truth: changes update them, deletions remove them), new Gmail becomes ghost tasks that wait for the user to accept or decline, and synced docs whose source is a Google Doc (/docs-sync) or Sheet (/sheets-sync) are pushed to their copies. Use when asked to sync/import calendar meetings, Google Calendar, Gmail, email, Google Docs or Sheets notes, or "my meetings".
model: sonnet
allowed-tools: Skill mcp__tasks__sync_google_calendar mcp__tasks__google_sync_status mcp__tasks__sync_gmail mcp__tasks__gmail_sync_status mcp__tasks__list_suggestions Bash(curl -s *http://127.0.0.1:3000/api/*) Bash(curl -s *http://localhost:3000/api/*)
---

# /google-sync

Syncs Ben's Google Calendar meetings and Gmail into the Tasks app, and his synced docs from Google Docs and Sheets out to their copies. It runs every day at 06:00 as part of `/daily-sync`;
run it on its own to sync just Google and report what changed.

The sync logic lives in the app ([lib/gcal.ts](../../../lib/gcal.ts)), so a manual run and the daily run behave identically. Don't re-implement
it by hand with the Google Calendar and tasks tools: the app de-duplicates by event id, and only it knows which tasks are calendar-owned.

How it reconciles (window: today through `GCAL_SYNC_DAYS`, default 14 days):
- New meeting → a task tagged `meeting`, due that day, P3, linked to People and an Account whose emails or website match the guests.
- Changed meeting → the task's title, due date, description and meeting time are rewritten from the calendar.
  Priority, project, tags, people, account, comments, subtasks and done state are yours and are kept.
- Deleted, cancelled or declined meeting (or one moved out of the window) → the task is deleted.
- Meetings before today are never touched. All-day events, out-of-office, focus time and events with no other guests are skipped.
- If the calendar can't be read completely, the run fails and nothing changes.

How email works ([lib/gmail.ts](../../../lib/gmail.ts)): the app has Sonnet read new inbox email since the last run (read-only), and propose a
**ghost task** for each thread that needs Ben to act. Ghost tasks show at the top of Today and Tasks, and wait for him to **Accept** (it becomes
a real task) or **Decline** (remembered, so the thread isn't proposed again). Each one carries Sonnet's effort estimate (XS–Epic), and if
accepting it would put its day over capacity, its card offers to make room (move lower-priority work, or schedule it on a day with room).
**Never accept or decline ghost tasks in this skill.** That's Ben's call, and the accept/decline tools aren't available here on purpose.

## Steps

1. **Run the sync.** Call `sync_google_calendar` on the `tasks` MCP server (`mcp__tasks__sync_google_calendar`).
   - If that tool isn't available (the app is running older code, or the MCP server isn't connected), use HTTP instead:
     `curl -s -X POST http://localhost:3000/api/gcal -H 'content-type: application/json' -d '{"action":"sync"}'`
   - If the app isn't running (connection refused), tell the user to start it with `npm run dev` in this repo, then stop.
   - It takes up to a minute.
2. **Read email.** Call `sync_gmail` (`mcp__tasks__sync_gmail`). Run it even if step 1 failed: one doesn't block the other.
   - HTTP fallback: `curl -s -X POST http://localhost:3000/api/gmail -H 'content-type: application/json' -d '{"action":"sync"}'`
   - It takes a minute or two.
3. **Google Docs.** Invoke the `docs-sync` skill with the Skill tool (no arguments) and follow it: synced docs whose source is a Google Doc
   are pushed to their copies. Run it even if the steps above failed.
4. **Google Sheets.** Invoke the `sheets-sync` skill with the Skill tool (no arguments) and follow it, the same way for Google Sheet sources.
5. **Report**, short:
   - **Calendar:** the window, meetings found, and how many tasks were created, updated and removed, with titles
     (`createdTitles`, `updatedTitles`, `removedTitles`). If nothing changed, say so in one line.
   - **Email:** threads read, and the new ghost tasks (`titles`). Then call `list_suggestions` and say how many are waiting in total,
     listing each pending one as title, effort, from, and why, plus its `if_accepted` line when accepting it would overfill its day.
     Point Ben to Today to accept or decline them.
   - **Docs / Sheets:** as `/docs-sync` and `/sheets-sync` report them (copies updated, conflicts, errors). One line each when nothing changed.

## Arguments

- `status`: don't sync. Call `google_sync_status` (or `GET /api/gcal`) and report when it last ran, its result or error, and the schedule.
- `dry-run` / `preview`: call `sync_google_calendar` and `sync_gmail` with `dry_run: true` (HTTP: `"dryRun": true`) and report what *would* change. Nothing is written.
- `calendar` / `email` / `docs` / `sheets`: run only that step.

## If it fails

- "connector is needs-auth / didn't connect": the claude.ai Google Calendar connector needs to be connected in claude.ai settings (Settings › Connectors).
- "Claude Code isn't logged in": the app's Claude Code login has expired; ask the user to run `claude` and log in.
- "only partly read": a page of events was skipped. Nothing was changed; run it again.
- "Couldn't read Gmail": the claude.ai Gmail connector needs to be connected in claude.ai settings. Nothing was proposed.
- `rejected` > 0 on the email result: Claude proposed threads Gmail never returned. They were dropped (a safety check), which is fine.
- Settings (all in `.env.local`): `GCAL_SYNC_DAYS`, `GCAL_CALENDAR`, `GCAL_INCLUDE_SOLO`, `GCAL_TAG`, `GCAL_PRIORITY`, `GCAL_PROJECT`,
  `GCAL_SYNC_MODEL`; for email `GMAIL_SYNC=off`, `GMAIL_QUERY`, `GMAIL_LOOKBACK_DAYS`, `GMAIL_MAX`, `GMAIL_TAG`, `GMAIL_SYNC_MODEL`. The schedule belongs to `/daily-sync` (`DAILY_SYNC`, `DAILY_SYNC_TIME`).
