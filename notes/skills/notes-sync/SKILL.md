---
name: notes-sync
description: Sync Ben's notes - file new Loom meeting recordings and anything in the notes inbox folder into Confluence (📓 Notes - Meetings, Accounts, People, Daily Log), mirror new and changed pages into Tasks as notes linked to meeting tasks, accounts and people, and turn open action items (and customer meetings with no notes) into ghost tasks he accepts or declines. Runs in the 06:00 daily sync; use when asked to sync/refresh notes, file Loom recordings, or pull action items out of notes.
model: sonnet
allowed-tools: mcp__tasks__list_note_questions mcp__tasks__sync_notes mcp__tasks__notes_sync_status mcp__tasks__list_docs mcp__tasks__list_suggestions Bash(curl -s *http://127.0.0.1:3000/api/*) Bash(curl -s *http://localhost:3000/api/*)
---

# /notes-sync

Ben's notes live in Confluence; the Tasks app keeps a linked, read-only copy. This skill runs the sync. It runs every day at 06:00
as part of `/daily-sync`. Run it on its own after a meeting to see notes in the app straight away.

The logic lives in the `notes` package (`../notes` next to the Tasks repo: `src/server/inbox.ts`, `src/server/mirror.ts`) and the
Tasks adapter (`lib/notes.ts` in the Tasks repo), so a manual run and the daily run behave identically. Don't redo it by hand with the
Confluence and tasks tools: the app de-duplicates by page, action item, Loom recording and file, and checks everything against what the tools returned.

What a run does:
1. **Inbox.** New notes are written up as Confluence pages (a meeting page, a dated entry on the account page, or today's Daily Log):
   - Ben's new **Loom meeting recordings** (Loom AI for Meetings), from their AI brief, action items and transcript;
   - files in the **inbox folder** (`granola-inbox/` in the Tasks repo by default): a pasted Granola note, a transcript, rough notes, as `.md`/`.txt`.
     Filed files move to `filed/`, non-notes to `skipped/`;
   - messages in a **Slack channel**, if `NOTES_SLACK_CHANNEL` is set (e.g. one Granola's Slack integration posts to).
2. **Mirror.** New or changed pages under 📓 Notes become notes in Tasks with a short summary, linked to the account, people and (for
   meeting pages) that day's meeting task. They show on the task, account and person.
3. **Ghost tasks.** Each open action item Ben owns becomes a ghost task in Today ("From your notes"), and so does each customer meeting
   from yesterday or earlier today that has no notes page ("File notes for …"). Each carries an effort estimate (XS–Epic) for day-capacity
   planning; accepting one whose day would go over offers to make room. **Never accept or decline ghost tasks in this skill.**

4. **Questions.** When a gap blocks acting on a page (an action item with no owner or date, an unclear account or number), benbot asks
   Ben a question about it, at most two per page. Each one goes on the page as a **highlighted inline comment** on the passage, and in Tasks as a
   **ghost form** (Docs page and Today). Ben answers in the form or by replying to the comment. The answer is then applied by the model chosen
   when the question was asked, smallest first: Haiku for a one-place edit, Sonnet to merge it into several places, Opus only for a long or messy
   page. If one can't, the next one up tries. Past Opus, or when acting on it is Ben's own work, it becomes a ghost task. Never a bigger model.
   Applying it edits only that passage, replies on the comment with what changed, and resolves it.

## Steps

1. **Run the sync.** Call `sync_notes` on the `tasks` MCP server (`mcp__tasks__sync_notes`).
   - If that tool isn't available, use HTTP instead:
     `curl -s -X POST http://localhost:3000/api/notes -H 'content-type: application/json' -d '{"action":"sync"}'`
   - If the app isn't running (connection refused), tell the user to start it with `npm run dev` in the Tasks repo, then stop.
   - It takes a minute or two, longer when there's a lot to file.
2. **Report**, short:
   - **Filed:** `inbox.filed` (what became a Confluence page), and `inbox.skipped` with reasons. If `inbox.error`, say so: nothing was filed, and the rest still ran.
   - **Notes:** pages, how many were read, created / updated / removed (`titles`).
   - **Ghost tasks:** new ones (`suggestedTitles`: action items and "File notes for …" reminders). Then call `list_suggestions` and say how many are
     waiting in total, with each one's effort, and any whose `if_accepted` says its day would go over capacity.
   - **Questions:** new ones benbot asked (`questions.asked`), how many were posted, answers picked up from comment replies, answers applied
     and which became tasks. Point Ben to Docs › Questions for any waiting. Never answer them yourself.
   - If nothing changed, say so in one line.

## Arguments

- `status`: don't sync. Call `notes_sync_status` (or `GET /api/notes`) and report when it last ran, its result or error, what's waiting in the inbox, and how many notes are mirrored.
- `dry-run` / `preview`: call `sync_notes` with `dry_run: true` (HTTP: `"dryRun": true`). It skips the inbox (filing writes to Confluence) and reports what the mirror *would* change.

## If it fails

- "connector is needs-auth / didn't connect" or "Couldn't read Confluence": the claude.ai Atlassian connector needs to be connected in claude.ai settings (Settings › Connectors). Loom comes through the same connector.
- "Claude Code isn't logged in": the app's Claude Code login has expired; ask the user to run `claude` and log in.
- "Couldn't list the notes pages": a section search didn't run. Check the section pages still exist (`NOTES_SECTIONS`).
- `rejected` > 0: Claude returned pages Confluence never listed. They were dropped (a safety check), which is fine.
- A file that stays in the inbox run after run: it couldn't be filed (see the run's note). Move it out, or paste it into `/note` instead.
- Settings (`.env.local` in the Tasks repo): `NOTES_SYNC=off`, `NOTES_REMIND=off`, `NOTES_LOOM=off`, `NOTES_INBOX` (folder, or `off`), `NOTES_SLACK_CHANNEL`,
  `NOTES_INBOX_MAX`, `NOTES_SITE`, `NOTES_ROOT`, `NOTES_SECTIONS`, `NOTES_MAX`, `NOTES_TAG`, `NOTES_SYNC_MODEL`. The schedule belongs to `/daily-sync`.
