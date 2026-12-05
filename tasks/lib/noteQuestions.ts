// Questions benbot asks on note pages (server only): the Tasks side of notes/server questions.ts. State.questions holds them.
//
// Where they come from: the notes sync's mirror (a gap that blocks acting on a page), or benbot in chat (the ask_note_question tool).
// Each one is posted on its Confluence page as a highlighted inline comment, and shows as a ghost form on the Notes page and on Today.
// Ben answers in the form (POST /api/notes { action: "answer" }) or by replying to the comment (picked up by the next sync).
// The answer is then applied by the model chosen when the question was asked (Haiku first; Sonnet or Opus only when needed, and never a
// bigger one). Past Opus, or when it takes Ben's own work, it becomes a ghost task instead.
//
// Settings (.env.local, all optional): NOTES_QUESTIONS=off, NOTES_QUESTIONS_MAX (most comments posted per run, default 8).
import path from "path";
import { applyAnswer, configFromEnv, explain, syncQuestions, type QuestionsConfig } from "notes/server";
import { ANSWER_MODEL_LABELS, openQuestions, type AnswerPlan, type NoteQuestion } from "notes";
import { aiRun } from "./aiUsageStore";
import { markStart } from "./jobClock";
import { esc } from "./gcal";
import { mdToHtml } from "./markdown";
import { uid, type State, type Suggestion } from "./model";
import { load, mutate } from "./serverStore";

const DATA_DIR = path.dirname(process.env.TASKS_FILE || path.join(process.cwd(), "data", "tasks.json"));
const MAX_FAILS = 3;
export function questionsCfg(): { enabled: boolean; pkg: QuestionsConfig } {
  const n = configFromEnv(process.env, { inboxDir: "", stateDir: DATA_DIR });
  return {
    enabled: !/^(off|false|0|no)$/i.test(process.env.NOTES_QUESTIONS ?? ""),
    // Posting comments and reading replies is mechanical (the app plans every call), so the smallest model runs it.
    pkg: { site: n.site, model: "claude-haiku-5-5", maxPerRun: Math.min(30, Math.max(1, Number(process.env.NOTES_QUESTIONS_MAX) || 8)) },
  };
}

// ---------- adding ----------
export { addAsked } from "./notesMirror"; // pure, with the mirror

/** benbot's question from chat, on a mirrored note page (by page id, url, note id or title). */
export function askOn(S: State, a: Omit<NoteQuestion, "id" | "key" | "pageId" | "pageUrl" | "pageTitle" | "noteId" | "status" | "created" | "askedBy"> & { page: string }, key: string): { state: State; q: NoteQuestion } {
  const ref = a.page.trim().toLowerCase();
  const note = (S.docs ?? []).filter((d) => d.kind).find((n) => n.ref === a.page.trim() || n.id === a.page.trim() || n.url.toLowerCase() === ref || n.title.toLowerCase() === ref
    || ref.includes(`pageid=${n.ref}`) || ref.includes(`/pages/${n.ref}`));
  if (!note) throw new Error(`No note page "${a.page}" in the 📓 Notes mirror. Questions can only go on those pages (list_docs type "notes").`);
  const q = (S.questions ?? []).find((x) => x.key === key && x.status !== "dismissed");
  if (q) throw new Error(`That question is already ${q.status === "open" || q.status === "pending" ? "waiting for an answer" : q.status} on “${note.title}”.`);
  const { page: _p, ...rest } = a;
  const nq: NoteQuestion = { ...rest, id: uid(), key, pageId: note.ref, pageUrl: note.url, pageTitle: note.title, noteId: note.id, status: "pending", askedBy: "benbot", created: Date.now() };
  return { state: { ...S, questions: [...(S.questions ?? []), nq] }, q: nq };
}

const upd = (S: State, id: string, f: (q: NoteQuestion) => NoteQuestion): State => ({ ...S, questions: (S.questions ?? []).map((q) => (q.id === id ? f(q) : q)) });

/** Record Ben's answer from the form. Throws when a required field is empty or the question isn't open. */
export function withAnswer(S: State, id: string, values: Record<string, string>, via: "tasks" | "confluence", now = Date.now()): State {
  const q = (S.questions ?? []).find((x) => x.id === id);
  if (!q) throw new Error("No such question.");
  if (q.status !== "open" && q.status !== "pending" && q.status !== "failed") throw new Error(`That question is already ${q.status}.`);
  const answer: Record<string, string> = {};
  for (const f of q.fields) {
    const v = String(values[f.key] ?? "").trim().slice(0, 4000);
    if (f.required && !v) throw new Error(`“${f.label}” needs an answer.`);
    if (f.kind === "choice" && v && !f.options?.includes(v)) throw new Error(`“${f.label}” must be one of: ${f.options?.join(", ")}.`);
    if (f.kind === "date" && v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error(`“${f.label}” must be a date (YYYY-MM-DD).`);
    if (v) answer[f.key] = v;
  }
  if (!Object.keys(answer).length) throw new Error("Nothing to submit: the answer is empty.");
  return upd(S, id, (x) => ({ ...x, status: "answered", answer, answeredVia: via, answeredAt: now, error: undefined }));
}

/** A ghost task for an answer no model should apply (or none could). */
function taskFor(q: NoteQuestion, title: string, summary: string, now: number): Suggestion {
  const answer = q.fields.map((f) => [f.label, q.answer?.[f.key]] as const).filter(([, v]) => v).map(([l, v]) => `- **${esc(l)}:** ${esc(v!)}`).join("\n");
  return {
    id: uid(), source: "notes", key: `question:${q.id}`, status: "pending", title,
    desc: mdToHtml([`**benbot asked:** ${esc(q.question)}`, answer, summary ? `_${esc(summary)}_` : ""].filter(Boolean).join("\n\n")),
    why: `From your answer to benbot's question on “${q.pageTitle}”`.slice(0, 200), due: null, pri: 3, loe: "m",
    from: q.pageTitle, url: q.commentUrl ?? q.pageUrl, ...(q.noteId && { noteId: q.noteId }), created: now,
  };
}

// ---------- running ----------
export type QuestionsRun = { posted: number; answersFromComments: number; applied: number; tasks: number; failed: string[]; note?: string };
const g = globalThis as unknown as { __questionsRunning?: Promise<QuestionsRun> };

/**
 * Post pending questions, read replies to open ones, then apply every answer. Part of the notes sync; also runs right after Ben submits
 * a form (answers only, `post: false`, so it's quick). One at a time.
 */
export function runQuestions(opts: { post?: boolean } = {}): Promise<QuestionsRun> {
  if (g.__questionsRunning) return g.__questionsRunning.then(() => runQuestions(opts)); // queue behind the running one
  const job = aiRun("notes-questions", "ghost-notes", async (): Promise<QuestionsRun> => {
    const c = questionsCfg();
    const out: QuestionsRun = { posted: 0, answersFromComments: 0, applied: 0, tasks: 0, failed: [] };
    if (!c.enabled) return { ...out, note: "Questions are off (NOTES_QUESTIONS=off)." };
    if (opts.post !== false) {
      const S0 = await load();
      const live = openQuestions(S0.questions);
      if (live.length) {
        try {
          const r = await syncQuestions(c.pkg, live);
          out.posted = r.posted.length; out.answersFromComments = r.answers.length;
          if (r.note) out.note = r.note;
          await mutate((s) => {
            let n = s;
            for (const p of r.posted) n = upd(n, p.id, (q) => ({ ...q, status: "open", commentId: p.commentId, commentUrl: `${q.pageUrl}${q.pageUrl.includes("?") ? "&" : "?"}focusedCommentId=${p.commentId}`, error: undefined }));
            for (const f of r.failed) n = upd(n, f.id, (q) => {
              const fails = (q.fails ?? 0) + 1; // after a few tries it stays answerable in Tasks, without a comment
              return { ...q, fails, error: `Couldn't post the comment: ${f.error}`, ...(fails >= MAX_FAILS && { status: "open" as const }) };
            });
            for (const a of r.answers) n = upd(n, a.id, (q) => (q.status === "open" ? { ...q, status: "answered", answer: { [q.fields[0]?.key ?? "answer"]: a.text }, answeredVia: "confluence", answeredAt: Date.now() } : q));
            return n;
          }, "notes-questions");
        } catch (e) { out.failed.push(`Posting and reading comments: ${explain(e)}`); }
      }
    }
    // Apply answers, oldest first, one at a time.
    for (let i = 0; i < 10; i++) {
      const q = ((await load()).questions ?? []).filter((x) => x.status === "answered").sort((a, b) => (a.answeredAt ?? 0) - (b.answeredAt ?? 0))[0];
      if (!q) break;
      try {
        const r = await applyAnswer(c.pkg, q);
        const now = Date.now();
        await mutate((s) => {
          const cur = (s.questions ?? []).find((x) => x.id === q.id);
          if (!cur || cur.status !== "answered") return s; // dismissed meanwhile
          const task = r.task ? taskFor(cur, r.task, r.summary, now) : null;
          const next = upd(s, q.id, (x) => ({
            ...x, status: task ? "task" : "applied", error: undefined, ownReplies: [...(x.ownReplies ?? []), ...r.replied],
            result: { model: r.model, tried: r.tried, summary: r.summary, edited: r.edited, at: now },
          }));
          return task && !(s.suggestions ?? []).some((x) => x.key === task.key) ? { ...next, suggestions: [...(next.suggestions ?? []), task] } : next;
        }, "notes-questions");
        if (r.task) out.tasks++; else out.applied++;
      } catch (e) {
        const msg = explain(e);
        out.failed.push(`${q.pageTitle}: ${msg}`);
        await mutate((s) => upd(s, q.id, (x) => ({ ...x, status: "failed", error: msg })), "notes-questions");
      }
    }
    return out;
  }).finally(() => { g.__questionsRunning = undefined; });
  g.__questionsRunning = job;
  markStart("questions");
  return job;
}

export async function questionsStatus() {
  const S = await load(), qs = S.questions ?? [];
  const by = (st: NoteQuestion["status"]) => qs.filter((q) => q.status === st).length;
  return {
    enabled: questionsCfg().enabled, running: !!g.__questionsRunning,
    waiting_for_you: by("open") + by("pending"), answered_not_applied: by("answered"), applied: by("applied"), became_tasks: by("task"), failed: by("failed"),
    models: Object.fromEntries((["haiku", "sonnet", "opus", "task"] as AnswerPlan[]).map((m) => [ANSWER_MODEL_LABELS[m], qs.filter((q) => q.plan === m).length])),
  };
}
