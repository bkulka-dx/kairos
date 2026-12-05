---
name: slack-sync
description: Sync every CE ticket in the org from #customerengineering and #ce-postsales-recap into Tasks (details, status unassigned/assigned/waiting/done, who claimed it; a task for each of my open tickets; finished ones closed), then sync the people on my tickets (requesters, AE/CSMs) into People and link them to the tasks, then read Slack canvases and files that are the source of synced docs and push them to their copies. Use when asked to sync/import CE tickets, Slack tickets, the postsales recap, the people on them, or Slack canvases/files.
model: sonnet
allowed-tools: mcp__tasks__sync_docs mcp__tasks__docs_sync_status mcp__tasks__list_synced_docs mcp__tasks__import_ce_tickets mcp__tasks__ce_import_status mcp__tasks__list_tickets mcp__tasks__get_ticket mcp__tasks__list_people mcp__tasks__get_person mcp__tasks__create_person mcp__tasks__update_person mcp__tasks__update_task mcp__tasks__list_tasks mcp__tasks__size_tasks mcp__tasks__update_ticket mcp__tasks__dx_account_summary mcp__claude_ai_Slack__slack_read_user_profile mcp__claude_ai_Atlassian_Rovo_v2__getPeopleInfo Bash(curl -s -o /dev/null -w * https://secure.gravatar.com/avatar/*) Bash(curl -s *http://127.0.0.1:3000/api/*) Bash(curl -s *http://localhost:3000/api/*)
---

# /slack-sync

Three steps: **ticket sync** (every CE request in the org → tickets; mine also → tasks), **people sync** (the people on *my* tickets → People,
linked to the tasks), then **files sync** (Slack canvases and files that are the source of synced docs → their copies). The tickets are browsable on the app's **Tickets** page (Open Tickets, My Tickets, filters, sorting).
Everything is written through the Tasks app (the `tasks` MCP server at http://127.0.0.1:3000/api/mcp), never by editing `data/` files.

Both steps run every day at 06:00 as part of `/daily-sync` (the app runs that skill headless). Run this on its own to sync just Slack.

## 1. Ticket sync

1. Call `import_ce_tickets` (`mcp__tasks__import_ce_tickets`). The app has Sonnet read, through the Slack connector:
   - #ce-postsales-recap (C087DCX4XL7): every CE's thread in the latest hourly run, which says who holds each open ticket
     (Ben is `:benkulka:`), plus full details and a thread digest for Ben's own tickets;
   - #customerengineering (C06J93STT2M): the DX Hub request cards posted since the last sync (a week on the first run), with their reactions:
     `:ticket:` only = unassigned, a CE's emoji = claimed, `:pending:`/`:hourglass:` = waiting, `:white_check_mark:` = done.

   It then upserts every ticket (key `slack:<channel>/<ts>`), closes ones that are checked off or have left every recap, makes a task for each
   of Ben's open tickets (tagged `ce-request`, due today, P2, sized with Sonnet's effort estimate for the ask; once per ticket), and prunes old
   closed tickets nobody needs. The logic is in [lib/tickets.ts](../../../lib/tickets.ts). Don't redo it by hand. About a minute on a normal day;
   several minutes on the first run.
   - If the tool isn't in your tool list, run `/mcp` to reconnect, or call it over HTTP:
     `curl -s -X POST http://127.0.0.1:3000/api/tickets -H 'content-type: application/json' -d '{"action":"import"}'`
   - Connection refused means the app isn't running: tell the user to run `npm run dev` in this repo, and stop.
2. Note the counts (open, mine, created, closed, reopened, tasks) and the `note`, if any, for the report.
   If the import failed, report the error (see "If it fails"), skip the people sync and stop.
3. **Effort.** Every task gets an effort size (LOE) for day-capacity planning: XS under 5 min, S under 30 min, M under 1 h, L under 2 h,
   XL under 4 h, Epic under 8 h. Call `list_tasks` with `tags: ["ce-request"]` and `effort: ["none"]`; for each open one, estimate Ben's remaining
   hands-on time from its ticket (`get_ticket`: the ask, the digest, what's left) and set them all in one `size_tasks` call. Most CE requests are
   M to XL; when unsure, pick the larger. Don't break Epics down here (Ben decides how); list them in the report instead.
4. **DX context.** For each of Ben's tickets that are **new in this run** and have an account, call `dx_account_summary` (cached; don't
   refresh) and add one line to the ticket's notes with `update_ticket` `append_notes`, so the ticket starts with DX context. For example:
   `**DX** (as of 2026-12-04): DXI 71 (−3 vs previous) · participation 82% · ⚠️ Deep Work down 6 pts · [Staff Tools](<staff_url>)`.
   If the account isn't reachable in DX, write `**DX**: not connected` instead. Aggregates only: never survey comments. Skip tickets
   whose notes already have a `**DX**` line. A DX error must not stop the sync; note it for the report.

## 2. People sync

Goal: everyone named on one of **my** open CE tickets (requester and AE/CSM) is a Person in Tasks with their Slack id, and is linked to that
ticket's tasks. Org-wide tickets don't get people synced: there are too many, and nothing links to them.

1. `list_tickets` with `view: "mine"`, `source: "ce-request"`, `limit: 200`. Each ticket has `requester` / `owner` names, and usually
   `requester_slack` / `owner_slack` (`{ workspace, id }`), plus `tasks` (linked task ids).
2. Collect the distinct people. Skip Ben himself (his Slack id is U0CL47668NM in the `dx` workspace). If a name has no Slack ref, match it by
   name only against `list_people`, and don't create anyone from a bare name.
3. `list_people` once and check who already exists, by Slack id first, then email, then exact name.
4. For each person not already in People with that Slack id, call `slack_read_user_profile` with their Slack id to get their email and title.
   Then `create_person` with:
   - `name` (their Slack display or real name), `email`, `role` (their Slack title, if any), `company: "DX"` when the email is @getdx.com
   - `slack: [{ workspace, id }]` exactly as on the ticket
   - `tags: ["ce-request"]`
   - no `account`: requesters and AE/CSMs are colleagues, not customer contacts.

   `create_person` is safe to re-run: a matching Slack id or email updates that person instead (tags, projects and Slack ids merge).
   If it fails with `"<name>" already exists`, that's a person with the same name but no Slack id or email on file. Call
   `update_person` with `person: <name>`, plus `slack`, `email`, `add_tags: ["ce-request"]` (and `role` only if it was empty).
5. **Profile photo.** The Slack connector doesn't return avatars, so after upserting each person (new or updated), and only if their
   Person has no `avatar` yet (never replace one that's set):
   1. `getPeopleInfo` (`mcp__claude_ai_Atlassian_Rovo_v2__getPeopleInfo`) with `cloudId: "hello.atlassian.net"` and `name: <their name>`.
      If the name is ambiguous, retry with the matching candidate's exact `email`. Don't guess between candidates.
   2. Accept the match only if `facets.identity.data.extendedProfile.department` starts with `DX_`, or the job title otherwise clearly matches
      their role (e.g. an AE/CSM on DX accounts). If not, leave the avatar empty.
   3. Look at `facets.identity.data.picture`:
      - An `avatar-management` URL (`…avatar-management--avatars…`, not under `/initials/`): an uploaded photo. Set it with `update_person` `avatar`.
      - A `secure.gravatar.com` URL: replace its `d=` parameter (it usually carries an initials fallback) with `d=404`, i.e.
        `https://secure.gravatar.com/avatar/<hash>?d=404`, and check it with
        `curl -s -o /dev/null -w "%{http_code}" "<that url>"`. Only on `200`, set that `?d=404` URL as the avatar.
      - Anything else (including `/initials/` images): leave the avatar empty so the app shows initials.
6. Link people to tasks. For each ticket, call `update_task` on each linked task that isn't completed, with `add_people` set to the ticket's
   requester and owner Slack ids. Slack ids resolve to people. Skip people already on the task.
7. Don't remove anyone or unlink anything: people stay when a ticket closes.

## 3. Files sync (canvases and files)

Synced docs (the app's **Docs** page, Synced docs tab) can have a Slack **canvas** or **file** (a text snippet, post or Markdown file) as their source. Run this
step even if the ticket or people sync failed: it doesn't depend on them.

1. Call `sync_docs` with `source: "slack"` (`mcp__tasks__sync_docs`). The app reads each source with `slack_read_canvas` / `slack_read_file`
   and pushes it to its copies (Confluence pages, Google Docs/Sheets, other canvases), creating new ones where asked. The logic is in
   `../notes/src/server/docsync.ts`; don't redo it by hand. Binary files (images, PDFs) can't be a source.
   - HTTP fallback: `curl -s -X POST http://127.0.0.1:3000/api/notes -H 'content-type: application/json' -d '{"action":"docs","source":"slack","wait":true}'`
2. Read `results.slack`: copies written or created (`titles.wrote`), conflicts (`titles.conflicts`: a copy was edited in its own app since the last
   sync, so it was left alone for Ben to resolve on the Docs page (Synced docs tab); never overwrite one here) and errors (`titles.errors`).

## 4. Report

A short summary:
- **Tickets:** open in the org / mine / new / closed / reopened / tasks made, plus the note if there is one. List only *my* new tickets
  (title, account, one-line ask, effort); for the org, just the counts. Name any CE task sized Epic: it needs breaking into subtasks.
- **People:** who was added, who was updated (got a Slack id, email or photo), and which tasks gained people. If nothing changed, say so in one line.
- **Files:** synced docs from Slack canvases and files: copies updated, conflicts and errors. One line if nothing changed or there are none.

## Arguments

- `status`: don't change anything. Call `ce_import_status` and report when it last ran, its result or error, and the schedule.
- `people`: skip the ticket sync and run only the people sync on the tickets already stored.
- `files`: run only the files sync.

## If it fails

- "Claude Code isn't logged in": the app's Claude Code login has expired; ask the user to run `claude` and log in.
- "Couldn't find a recent recap run": the recap bot hasn't posted in the last 36 hours (it posts hourly on weekdays). Nothing was changed.
- Slack errors: the claude.ai Slack connector needs to be connected in claude.ai settings.
- Settings (all in `.env.local`): `CE_RECAP_CHANNEL`, `CE_RECAP_EMOJI` (default `benkulka`),
  `CE_SLACK_WORKSPACE` (default `dx`), `CE_IMPORT_MODEL` (default `claude-sonnet-5-5`), `CE_IMPORT_PROJECT` (project for new tasks; default Inbox). The schedule belongs to `/daily-sync` (`DAILY_SYNC`, `DAILY_SYNC_TIME`).
