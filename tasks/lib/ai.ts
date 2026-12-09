// Claude mode (server only): Claude Haiku files new tasks and writes the Today summary.
// Runs through this machine's Claude Code login (via benbot). Set ANTHROPIC_API_KEY to use the API directly instead.
import Anthropic from "@anthropic-ai/sdk";
import { explain, recordUsage, structured } from "benbot/server";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { mdToHtml } from "./markdown";
import { HEALTH, LOE, LOE_SIZES, addDays, allTags, daysUntil, isRecurring, normTag, plain, type Loe, type State, type Task } from "./model";
import { dayLoad, fmtMin, loadByDay } from "./capacity";

const MODEL = "claude-haiku-5-5";
let client: Anthropic | null = null;
const api = () => (client ??= new Anthropic());

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const weekday = (d: string) => new Date(d + "T00:00").toLocaleDateString("en-US", { weekday: "long" });

export async function ask<T extends z.ZodType>(feature: string, system: string, user: string, schema: T, maxTokens = 2000): Promise<z.infer<T>> {
  // A warm Claude Code process is kept per prompt, so repeat calls skip the ~3s startup.
  if (!process.env.ANTHROPIC_API_KEY) return structured({ system, prompt: user, schema, model: MODEL, effort: "low", warm: true, feature });
  const started = Date.now();
  let res;
  try {
    res = await api().messages.parse({
      model: MODEL,
      max_tokens: maxTokens,
      output_config: { effort: "low", format: zodOutputFormat(schema) },
      system,
      messages: [{ role: "user", content: user }],
    });
  } catch (e) {
    recordUsage({ ts: started, feature, model: MODEL, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, duration_ms: Date.now() - started, ok: false, error: aiError(e) });
    throw e;
  }
  recordUsage({
    ts: started, feature, model: res.model ?? MODEL, duration_ms: Date.now() - started, ok: res.stop_reason !== "refusal" && res.stop_reason !== "max_tokens" && !!res.parsed_output,
    input_tokens: res.usage.input_tokens, output_tokens: res.usage.output_tokens,
    cache_read_tokens: res.usage.cache_read_input_tokens ?? 0, cache_write_tokens: res.usage.cache_creation_input_tokens ?? 0,
    ...(res.stop_reason === "refusal" || res.stop_reason === "max_tokens" ? { error: res.stop_reason } : {}),
  });
  if (res.stop_reason === "refusal") throw new Error("Claude declined this request");
  if (res.stop_reason === "max_tokens") throw new Error("Claude's answer was cut off");
  if (!res.parsed_output) throw new Error("Claude returned an unexpected answer");
  return res.parsed_output;
}

// ---------- triage: decide project / initiative / account / people / tags / priority / due ----------

const Triage = z.object({
  title: z.string().describe("Clean, imperative task title. Remove scheduling/priority words and quick-add tokens."),
  description: z.string().describe("Extra detail from the input that doesn't belong in the title, as Markdown. Empty string if none."),
  due: z.string().nullable().describe("YYYY-MM-DD, or null when no date is implied."),
  priority: z.number().int().describe("1 (urgent/important) to 4 (no particular priority)."),
  project_id: z.string().nullable(),
  initiative_id: z.string().nullable().describe("Must belong to project_id."),
  account_id: z.string().nullable(),
  people_ids: z.array(z.string()),
  tags: z.array(z.string()).describe("Lowercase, hyphenated. Prefer existing tags."),
  effort: z.enum(LOE_SIZES).describe("Level of effort: xs <5 min, s <30 min, m <1 h, l <2 h, xl <4 h, epic <8 h (must be broken down)."),
});
export type TriageResult = {
  title: string; desc: string; due: string | null; pri: number;
  projId: string | null; initId: string | null; accountId: string | null; people: string[]; tags: string[]; loe: Loe | null;
};
export type TriageHint = { taskId?: string | null; projId?: string | null; initId?: string | null; accountId?: string | null; personId?: string | null; tag?: string | null };

const TRIAGE_SYSTEM = `You file new tasks for a personal task manager used by a customer-facing engineer.
Given the text the user typed, decide every field of the task so it lands in the right place and sorts correctly in their do-order list.

Rules:
- Use only ids from the lists provided. Use null (or an empty list) when nothing fits — never guess wildly.
- Pick a project only when the task clearly belongs to it; pick an initiative only within that project.
- Pick an account when the task mentions that customer (by name, nickname, or a contact who works there).
- Pick people who are mentioned or clearly involved.
- Tags: 0-2 tags. Reuse existing tags; only invent a new one when it's an obvious category the user will filter by.
- Priority: 1 = urgent or customer-impacting (outage, escalation, renewal at risk, exec ask); 2 = important this week; 3 = should do; 4 = someday / no signal.
  At-risk accounts and near renewals raise priority. Don't inflate — most tasks are 3 or 4.
- Due: resolve relative dates ("tomorrow", "friday", "next week" = next Monday, "end of month", "EOD") against today's date.
  When a date is stated or strongly implied (e.g. "before the QBR on the 14th", "urgent" → today), use it, even if that day is full.
  Otherwise pick a day from "capacity" (the next two weeks' free time after meetings and sized work, workdays only): the earliest day
  with enough free time for its effort, today for P1 work. Use null only when nothing in "capacity" has room.
- Effort: estimate how long the task takes the user, as a t-shirt size: xs = under 5 min, trivial (a quick reply, a calendar invite);
  s = under 30 min; m = under 1 hour; l = 1-2 hours; xl = 2-4 hours; epic = 4-8 hours (a day's work, which they'll break into subtasks).
  Size the user's own hands-on time, not the waiting. Reading a doc or a short video is s; a customer deliverable or a report to build is usually l or xl.
  When torn between two sizes, pick the larger. Nothing is bigger than epic.
- The user may type quick-add tokens: p1-p4 (priority), #project, /initiative, @account, +tag, ~size (effort, e.g. ~m or ~2h), dates like "tomorrow". Honor them and remove them from the title.
- The "viewing" hint is the page the user was on when they typed this. If it's a project, initiative, account, person or tag, keep the task there unless the text clearly belongs elsewhere.
- Use the recent tasks to learn how this user files things, and match their conventions.`;

export async function triage(S: State, text: string, today: string, hint: TriageHint = {}): Promise<TriageResult> {
  if (!DATE.test(today)) today = addDays(0);
  const pName = (id?: string | null) => S.projects.find((p) => p.id === id)?.name;
  const recent = [...S.tasks].filter((t) => !t.parentId && t.id !== hint.taskId).sort((a, b) => b.created - a.created).slice(0, 40).map((t) => ({
    title: t.title, pri: t.pri, project: pName(t.projId) ?? null, effort: t.loe ?? null,
    initiative: S.projects.flatMap((p) => p.initiatives).find((i) => i.id === t.initId)?.name ?? null,
    account: S.accounts.find((a) => a.id === t.accountId)?.name ?? null, tags: t.tags ?? [],
  }));
  const tagCounts = Object.fromEntries(allTags(S).map((g) => [g, S.tasks.filter((t) => t.tags?.includes(g)).length]));
  const viewing = [
    hint.initId && `initiative ${S.projects.flatMap((p) => p.initiatives).find((i) => i.id === hint.initId)?.name}`,
    hint.projId && `project ${pName(hint.projId)}`,
    hint.accountId && `account ${S.accounts.find((a) => a.id === hint.accountId)?.name}`,
    hint.personId && `person ${S.people.find((p) => p.id === hint.personId)?.name}`,
    hint.tag && `tag #${hint.tag}`,
  ].filter(Boolean).join(", ") || "the main task list";

  const end = new Date(today + "T00:00"); end.setDate(end.getDate() + 13);
  const capacity = [...loadByDay(S, today, `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, "0")}-${String(end.getDate()).padStart(2, "0")}`, today).values()]
    .filter((L) => { const w = new Date(L.date + "T00:00").getDay(); return w > 0 && w < 6; })
    .map((L) => ({ date: `${L.date} (${weekday(L.date)})`, free: fmtMin(L.free), ...(L.over && { over_by: fmtMin(L.over) }) }));
  const context = {
    today: `${today} (${weekday(today)})`,
    capacity,
    viewing,
    projects: S.projects.map((p) => ({ id: p.id, name: p.name, initiatives: p.initiatives.map((i) => ({ id: i.id, name: i.name })) })),
    accounts: S.accounts.map((a) => ({
      id: a.id, name: a.name, tier: a.tier ?? null, health: HEALTH[a.health].label,
      renewal_in_days: a.renewal ? daysUntil(a.renewal) : null, contacts: a.contacts.map((c) => c.name),
    })),
    people: S.people.map((p) => ({ id: p.id, name: p.name, role: p.role ?? null, company: p.company ?? S.accounts.find((a) => a.id === p.accountId)?.name ?? null })),
    existing_tags: tagCounts,
    recent_tasks: recent,
  };
  const out = await ask("claude-triage", TRIAGE_SYSTEM, `<context>\n${JSON.stringify(context)}\n</context>\n\n<new_task>\n${text}\n</new_task>`, Triage);

  // Never trust ids blindly: keep only ones that exist.
  const proj = S.projects.find((p) => p.id === out.project_id);
  const people = new Set(S.people.map((p) => p.id));
  return {
    title: out.title.trim() || text.trim(),
    desc: mdToHtml(out.description.trim()), // stored as editor HTML
    due: out.due && DATE.test(out.due) ? out.due : null,
    pri: Math.min(4, Math.max(1, Math.round(out.priority) || 4)),
    projId: proj?.id ?? null,
    initId: proj?.initiatives.some((i) => i.id === out.initiative_id) ? out.initiative_id : null,
    accountId: S.accounts.some((a) => a.id === out.account_id) ? out.account_id : null,
    people: [...new Set(out.people_ids.filter((id) => people.has(id)))],
    tags: [...new Set(out.tags.map(normTag).filter(Boolean))].slice(0, 3),
    loe: (LOE_SIZES as readonly string[]).includes(out.effort) ? out.effort : null,
  };
}

// ---------- Today dashboard summary ----------

const Summary = z.object({
  headline: z.string().describe("One sentence on what today looks like."),
  focus: z.array(z.object({ task_id: z.string(), why: z.string().describe("Under 12 words.") })).describe("The 1-3 tasks to do first, in order."),
  notes: z.array(z.string()).describe("0-3 short heads-ups: over capacity, overdue piles, at-risk accounts, renewals, clashes. No repeats of focus items."),
});
export type SummaryResult = { headline: string; focus: { id: string; why: string }[]; notes: string[] };

const SUMMARY_SYSTEM = `You write the Today dashboard for a personal task manager used by a customer-facing engineer.
Be brief and concrete, like a sharp chief of staff. Name tasks and customers specifically. No greetings, no filler, no emoji.
Pick focus tasks by impact: overdue customer work, P1s, at-risk accounts and near renewals come first.
Each to-do has an effort size (xs <5 min, s <30 min, m <1 h, l <2 h, xl <4 h, epic <8 h); "capacity" is today's workday against meetings and sized work.
If today is over capacity, say by how much in the headline or a note, and name what to move to another day (lowest priority, not customer-facing).
If an epic hasn't been broken down, or much of today is unsized, mention it once. If there's nothing pressing, say so plainly and suggest the best thing to get ahead on.`;

export async function summarize(S: State, today: string): Promise<SummaryResult> {
  if (!DATE.test(today)) today = addDays(0);
  const week = addDays(7);
  const open = S.tasks.filter((t) => !t.done);
  const row = (t: Task) => ({
    id: t.id, title: t.title, pri: t.pri, due: t.due, project: S.projects.find((p) => p.id === t.projId)?.name ?? null,
    account: S.accounts.find((a) => a.id === t.accountId)?.name ?? null, recurring: isRecurring(t), meeting: !!t.meeting,
    ...(!t.meeting && { effort: t.loe ? LOE[t.loe].label : "unsized" }),
    ...(t.desc && { note: plain(t.desc).slice(0, 160) }),
  });
  const L = dayLoad(S, today, today);
  const context = {
    today: `${today} (${weekday(today)})`,
    capacity: {
      workday: fmtMin(L.capacity), booked: fmtMin(L.booked), meetings: fmtMin(L.meetings), todos_due_today: fmtMin(L.todo),
      overdue_carried_in: fmtMin(L.overdue), done_today: fmtMin(L.done), ...(L.over ? { over_by: fmtMin(L.over) } : { free: fmtMin(L.free) }),
      unsized_todos: L.unsized.length, epics_needing_breakdown: L.epics.map((t) => t.title),
    },
    overdue: open.filter((t) => t.due && t.due < today).map(row),
    due_today: open.filter((t) => t.due === today).map(row),
    next_7_days_p1_p2: open.filter((t) => t.due && t.due > today && t.due <= week && t.pri <= 2).map(row),
    undated_p1_p2: open.filter((t) => !t.due && t.pri <= 2).slice(0, 15).map(row),
    completed_today: S.tasks.filter((t) => t.done && t.doneOn === today).length + S.tasks.filter((t) => t.doneLog?.at(-1) === today && !t.done).length,
    accounts_needing_attention: S.accounts
      .filter((a) => a.health === "at_risk" || a.health === "watch" || (a.renewal && daysUntil(a.renewal) >= 0 && daysUntil(a.renewal) <= 45))
      .map((a) => ({ name: a.name, health: HEALTH[a.health].label, renewal_in_days: a.renewal ? daysUntil(a.renewal) : null, open_tasks: open.filter((t) => t.accountId === a.id).length })),
  };
  const out = await ask("today-summary", SUMMARY_SYSTEM, JSON.stringify(context), Summary);
  const ids = new Set(open.map((t) => t.id));
  return {
    headline: out.headline.trim(),
    focus: out.focus.filter((f) => ids.has(f.task_id)).slice(0, 3).map((f) => ({ id: f.task_id, why: f.why.trim() })),
    notes: out.notes.map((n) => n.trim()).filter(Boolean).slice(0, 3),
  };
}

/** A user-readable message for a failed Claude call. */
export function aiError(e: unknown) {
  if (!process.env.ANTHROPIC_API_KEY) return explain(e);
  if (e instanceof Anthropic.AuthenticationError) return "Claude isn't set up: check ANTHROPIC_API_KEY in .env.local, or remove it to use your Claude Code login.";
  if (e instanceof Anthropic.RateLimitError) return "Claude is rate limited — try again in a moment.";
  if (e instanceof Anthropic.APIConnectionError) return "Couldn't reach Claude — check your connection.";
  if (e instanceof Anthropic.APIError) return `Claude error ${e.status ?? ""}: ${e.message}`.trim();
  const m = (e as Error)?.message ?? String(e);
  return /api key|apiKey|authentication|credentials/i.test(m) ? "Claude isn't set up: check ANTHROPIC_API_KEY in .env.local, or remove it to use your Claude Code login." : m;
}
