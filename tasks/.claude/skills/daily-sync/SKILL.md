---
name: daily-sync
description: The daily calibration of Tasks — runs /slack-sync (CE requests from #ce-postsales-recap, the people on them, and synced docs from Slack canvases/files), then /google-sync (Google Calendar meetings → tasks, new Gmail → ghost tasks awaiting approval, and synced docs from Google Docs and Sheets), then /confluence-sync (Confluence notes → linked notes and ghost tasks, and synced docs from Confluence pages), and reports all three. Runs automatically every day at 06:00; use when asked for the daily sync, to calibrate/refresh everything, or to sync Slack, Calendar and notes together.
model: sonnet
allowed-tools: Skill mcp__tasks__note_questions_status mcp__tasks__docs_sync_status mcp__tasks__daily_sync_status mcp__tasks__ce_import_status mcp__tasks__google_sync_status mcp__tasks__gmail_sync_status mcp__tasks__notes_sync_status mcp__tasks__list_suggestions mcp__tasks__get_capacity mcp__tasks__sync_dx mcp__tasks__dx_status
---

# /daily-sync

The daily calibration: bring Tasks in line with Slack, Google Calendar, Gmail and Confluence notes in one go.

The app runs this skill by itself every day at 06:00 (`DAILY_SYNC_TIME`; see [lib/daily.ts](../../../lib/daily.ts)), headless,
with only the tools its sub-skills list in `allowed-tools`. Nobody is there to answer questions, so never stop to ask: do every step,
and put anything that needs a human in the report.

## Steps

1. **Slack.** Invoke the `slack-sync` skill with the Skill tool (no arguments) and follow it completely: the ticket sync, the people sync, then the files sync.
   If its ticket sync fails, it skips the people sync; note the error and **carry on to step 2**. One failing source must not block the other.
2. **Google.** Invoke the `google-sync` skill with the Skill tool (no arguments) and follow it: calendar, email, then `/docs-sync` and `/sheets-sync`. Note any error.
3. **Confluence.** Invoke the `confluence-sync` skill with the Skill tool (no arguments) and follow it: `/notes-sync`, then synced docs from
   Confluence pages. Run it after Google, so meeting notes can link to today's meeting tasks. Note any error; it doesn't block the report.
4. **DX.** Call `sync_dx` (`refresh: true`). It refreshes DX for accounts with open tickets or tasks (through each one's org
   token or the staff token) and proposes a **ghost task** for each new bad signal, such as a DXI drop, low participation, a driver
   drop or no recent snapshot. It never creates real tasks, and each signal is proposed only once per snapshot. Note any errors.
   An account that can't be reached goes in "Needs you".
5. **Capacity.** Call `get_capacity` (`days: 5`). It shows each day's booked time (meetings plus sized to-dos; overdue work carried into today)
   against the workday, unsized to-dos and Epics that still need breaking down. Don't move anything: this run is headless, so it's for the report.
6. **Report**, short and scannable, in this shape:

   **Daily sync · <date>**
   - **Slack:** CE requests found / new / updated / closed / reopened. Name each new ticket (title, account, one-line ask). Then people added or updated and tasks that gained people. Or the error.
   - **Calendar:** meetings over <window>; tasks created / updated / removed, with titles. Or the error.
   - **Email:** new ghost tasks (title · effort · from · why). Or the error.
   - **Notes:** notes new / changed / removed, with titles, and new ghost tasks from action items (title · effort · note). Then how many ghost tasks
     (email and notes) are waiting in total for Ben to accept or decline in Today, and which would put their day over capacity
     (`list_suggestions` shows `if_accepted`; the app offers to make room when he accepts). Or the error.
   - **DX:** accounts checked, then new DX ghost tasks (title), or "no new DX signals". Errors per account.
   - **Questions:** benbot's questions on notes waiting for Ben (Docs › Questions), and answers applied or turned into tasks. One line.
   - **Synced docs:** from all three syncs (Slack files, Docs, Sheets, Confluence): copies updated, then any **conflicts** (a copy edited in its own
     app, left alone for Ben to resolve on the Docs page (Synced docs tab)) and errors. One line if nothing changed.
   - **Capacity:** today's booked time vs the workday (over by / free), then any of the next four days that are over. Count of unsized
     to-dos today, and Epics that need breaking down. One line if every day fits.
   - **Needs you:** anything that failed or needs a person (a connector to reconnect, a login, an ambiguous match). Leave it out if there's nothing.

   If nothing changed anywhere, say so in one line per source.

## Arguments

- `status`: don't sync. Call `daily_sync_status`, `ce_import_status`, `google_sync_status`, `gmail_sync_status`, `notes_sync_status`, `docs_sync_status` and `dx_status`, and report the schedule, when each last ran, and its result or error.

## Notes

- Never accept or decline ghost tasks here. They exist for Ben to decide on, and the tools to do it aren't available to this skill.
- Each sub-skill holds its own logic and failure advice; don't re-implement them here.
- To turn the 06:00 run off, set `DAILY_SYNC=off` in `.env.local`; `DAILY_SYNC_TIME` moves it. Restart the app after changing either.
  `/slack-sync`, `/google-sync`, `/confluence-sync` and their parts (`/notes-sync`, `/docs-sync`, `/sheets-sync`) still work on their own.
