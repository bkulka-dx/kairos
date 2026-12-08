---
name: investigate-ticket
description: Investigate a task or its linked ticket (CE request, Jira issue): frame the actual problem, search Jira/Confluence, Slack history, past tickets and tasks, and public docs for answers, then give a recommended path forward and a DRAFT customer response, and save the write-up to the ticket's (or task's) Analysis section. Use when asked to investigate, research, triage or "find an answer" for a task or ticket.
model: sonnet
allowed-tools: mcp__tasks__get_task mcp__tasks__list_tasks mcp__tasks__get_ticket mcp__tasks__list_tickets mcp__tasks__get_account mcp__tasks__save_analysis mcp__claude_ai_Atlassian_Rovo_v2__search mcp__claude_ai_Atlassian_Rovo_v2__searchJiraIssuesUsingJql mcp__claude_ai_Atlassian_Rovo_v2__searchConfluence mcp__claude_ai_Atlassian_Rovo_v2__getJiraIssue mcp__claude_ai_Atlassian_Rovo_v2__getConfluenceContent mcp__claude_ai_Atlassian_Rovo_v2__getAccessibleAtlassianResources mcp__claude_ai_Slack__slack_search_public_and_private mcp__claude_ai_Slack__slack_read_thread mcp__claude_ai_Slack__slack_read_channel WebSearch WebFetch ToolSearch mcp__tasks__dx_status mcp__tasks__dx_account_summary mcp__tasks__dx_read mcp__tasks__dx_snapshot_detail mcp__tasks__dx_team_breakdown mcp__tasks__dx_scorecard_detail mcp__tasks__dx_catalog_search mcp__tasks__dx_studio_schema mcp__tasks__dx_studio_query mcp__tasks__dx_comments mcp__tasks__dx_propose_change mcp__tasks__dx_list_proposals
---

# /investigate-ticket

A fast first pass on a task's problem: work out what is really being asked, find whether it has been answered before,
recommend a path forward, and draft a reply, every claim cited, with takeaways and learning links in footnotes at the end. Aim to finish in a few minutes. A short, well-sourced answer is better than a long survey.

You **read** everywhere but **write** only one thing, through the Tasks app (`tasks` MCP): the write-up, saved with `save_analysis`
to the Analysis section of the primary ticket, or of the task when there is no ticket. You never post to Slack, email, Jira or Confluence.
The customer response is a **draft** for Ben to edit and send himself.

## 1. Load

1. `get_task` on the task (ref like `T-42`, or id). In benbot the task may already be pinned in context, so use that and skip the call.
2. For each id in its tickets, `get_ticket` (full). The **primary ticket** is the open one, or the most recently updated if several are open.
   If the argument is a ticket key/URL instead of a task, start from `get_ticket` and use its linked tasks.
3. If the ticket key is `slack:<channel>/<ts>`, read that thread with `slack_read_thread` for the latest replies (what the CE, AE/CSM
   or customer said since import). For a Jira key (e.g. `SUP-123`), `getJiraIssue` for its description and latest comments.
4. If there is an account, `get_account` for tier, products and recent notes, but only if it changes the answer.
5. No ticket? Work from the task title, description and comments.

## 2. Frame the problem

Write 2–3 lines before searching:
- **Who/what**: customer (account, tier), product(s), request type.
- **The actual question**: in one sentence, in plain words. Separate the stated ask from the underlying problem if they differ.
- **Done looks like**: what answer or outcome closes this.
- **Unknowns**: what's missing (versions, error text, scale, deadline).

Pull 3–6 search terms from it: product names, exact error messages, feature names, symptoms.

## 3. Search

### 3.0 DX evidence (always first, when there's an account)

The customer runs DX, so check what their DX instance shows **before** searching anywhere else. Follow `/dx-analyst`
(`.claude/skills/dx-analyst/SKILL.md`): its topic table maps the ticket to commands. In short:

1. `dx_account_summary` for the ticket's account (in benbot, the account context's `dx` block may already have it).
2. Then 2–5 targeted reads for the ticket's topic, e.g. a scorecard or check → `dx_scorecard_detail`; catalog or ownership →
   `dx_catalog_search`; snapshot, survey or participation → `dx_snapshot_detail`; "the numbers look wrong" → `dx_studio_schema`
   then `dx_studio_query`; teams or users → `dx_read teams …` / `users links list`; workflows → `dx_read workflows list`.
3. If the account isn't connected to DX, or there's no account, say so under "What DX shows" and carry on. Never skip this silently.

This has its own budget of about 6 DX calls, separate from the search budget below. Survey comments (`dx_comments`) only when
the ticket is about survey feedback, and never in ticket notes. If DX points to a concrete fix in the customer's DX config,
stage it with `dx_propose_change` (Ben approves it in the app) and mention it under Recommended path. Never apply it yourself.

### 3.1 Other sources

Run the searches in parallel where you can. Budget about **10–12 search/read calls** in total, and stop early once you have a
high-confidence, sourced answer. Prefer recent results (last 12 months) unless the issue is long-standing.

1. **Jira + Confluence** (Atlassian Rovo): `search` with the key terms. Look for similar SUP/support tickets, bugs or known issues
   (note status and fix version), KB articles, runbooks, CE playbooks and product docs. Open the best 1–3 with
   `getJiraIssue` / `getConfluenceContent`. If a call needs a cloudId, get it once with `getAccessibleAtlassianResources`.
2. **Slack history**: `slack_search_public_and_private` for the error text or feature phrasing, e.g. in #customerengineering and the
   product channels. Read the best 1–3 threads (`slack_read_thread`) and look for a resolution, not just the same question.
3. **Past tickets and tasks**: `list_tickets` with `view: "all"` and `search` (key terms), plus filters for the same `product`
   and/or `account`. Closed tickets with notes are the most useful. `list_tasks` with a search for related work. Note who
   handled similar ones; they are good people to ask.
4. **Public docs + web**: `WebSearch` for Atlassian support docs, the developer docs and community answers on the product +
   symptom; `WebFetch` the single best page to confirm the detail.

If a source is down or returns nothing, move on and say so in the output. Don't retry it more than once.

## 4. Answer (in chat)

Use exactly this shape and keep the sections short.

**Citations**: every factual claim gets a numbered citation that links straight to its source, written `[[1]](url)`. That's a
plain Markdown link, so it renders in benbot and in ticket notes. Don't use `[^1]` footnote syntax: the renderer doesn't support it.
Number sources in the order they're first cited and reuse a number when you cite the same source again. Each one is listed under
**Sources** in the footnotes. A claim with no source is either marked *(unverified)* or left out.

```
## Investigation: <task title>  (<T-ref>, <ticket key>)

**TL;DR**: <1–2 lines> [[1]](url). Confidence: High | Medium | Low

### The problem
<the framing from step 2>

### What DX shows
- <DXI/drivers/teams/scorecards/catalog/Studio facts relevant to the ticket> [[1]](staff or DX url)
- <or: "No DX connection for <account>: connect an org token or add its Staff Tools link.">

### What we found
- <finding> [[1]](url)
- <finding> [[2]](url) [[3]](url)

### Likely cause / answer
<what's going on and why, with citations; if not found, say "Not found" and what you ruled out>

### Recommended path
1. <next step: who does what>
2. ...
<Escalation, if needed: Jira bug / product team / Support, with who and where, e.g. the channel or project>

### Open questions
- <for the AE/CSM or customer, needed to close this>

### Draft response (DRAFT, not sent)
> <Reply to the AE/CSM, written so they can forward it to the customer. Plain language, no internal-only links or
> Jira keys, no promises on dates or roadmap. Ask the open questions if they block the answer.>

---

**Sources**
1. [<title>](url): <type: DX CLI (`dx <command> <args>`, as-of time) | Jira | Confluence | Slack thread | past ticket | docs | web>, <date>. <what it showed, in one line>
2. ...
Searched with no useful result: <sources that were checked and found nothing, or were unavailable>

**Takeaways**
- <1–3 reusable lessons from this case, e.g. "SSO errors after a domain change are usually X; check Y first">
- <pattern worth remembering: who knows this area, a recurring cause, a gap in the docs worth flagging>

**Learn more**
- [<title>](url): <public doc, course, KB or internal playbook to go deeper on the underlying topic>. <why it's worth reading>
- ... (2–4 items; prefer official Atlassian docs/University and internal CE playbooks over random web pages)
```

Rules:
- Cite, don't guess. If confidence is Low, say what would raise it.
- Only cite sources you actually opened or read results from. Never invent a URL or title.
- In the footnotes, the Sources come from this investigation. The Takeaways and Learn more are for Ben's own learning, so
  they can go broader than the ticket. Learn more links must be real pages you found or confirmed with WebFetch or Rovo.
- Keep customer data minimal: no pasting of logs, emails or personal details beyond what's needed.
- Internal links (Jira, Slack, Confluence) are fine in the investigation sections but never in the draft response.
- If the right answer is "this needs a fix", outline the fix (config change, workaround, or code change and where) under Recommended path.

## 5. Save

Every run saves its analysis as its own entry in the Analysis section, apart from notes and comments. Call `save_analysis` once:

- `ticket`: the primary ticket's id or key. With no ticket, pass `task_id` (the task ref) instead. A ticket's analyses also show on
  every task linked to it, so don't save to both.
- `title`: `Investigation: <task title>`. `skill`: `investigate-ticket`. `confidence`: `high`, `medium` or `low`, from the TL;DR.
- `markdown`: the whole answer from step 4, exactly as given in chat: every section, the draft response, Sources, Takeaways and
  Learn more, with the same citation numbers. Leave out the `## Investigation:` heading line (the title replaces it).

Each run adds a new dated entry, so earlier analyses stay. Pass `replace_id` only when Ben asks to redo or overwrite one.
Don't change notes, status, assignees, due dates or anything else.

## Arguments

`/investigate-ticket <task ref | ticket key | ticket URL> [extra focus]`, e.g. `/investigate-ticket T-42` or
`/investigate-ticket SUP-1234 focus on the SSO error`. Any extra text narrows the search.

## If it fails

- Tasks app unreachable (`tasks` MCP errors): stop and say the app at http://127.0.0.1:3000 must be running.
- A connector (Slack, Atlassian) is unavailable: continue with the other sources and note the gap under "What we found".
- DX errors (CLI missing, token, verification failed): put the error under "What DX shows" and continue with the other sources.
- Save fails: still give the full answer in chat, and say the analysis wasn't saved.
