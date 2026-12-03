// Slack integration (all optional, enabled by env vars in .env.local):
//  - Daily digest via incoming webhook: SLACK_WEBHOOK_URL (+ SLACK_DIGEST_TIME "HH:MM", SLACK_DIGEST_SKIP_WEEKENDS=true)
// Reading Slack (CE tickets) goes through the claude.ai Slack connector instead (lib/tickets.ts). The old Socket Mode
// "Save as task" app now lives as a generic package in ../slack-app.
import { promises as fs } from "fs";
import path from "path";
import { HEALTH, addDays, dateLabel, daysUntil, isRecurring, money, sortTasks, uid, type State, type Task } from "./model";
import { analytics } from "./analytics";
import { mdToHtml } from "./markdown";
import { load, mutate } from "./serverStore";
import { digestSignals } from "./dx";

const DATA_DIR = path.dirname(process.env.TASKS_FILE || path.join(process.cwd(), "data", "tasks.json"));
const META = path.join(DATA_DIR, "slack.json");
const APP_URL = process.env.APP_URL || `http://localhost:${process.env.PORT || 3000}`;
const PRI = ["", "🔴", "🟠", "🔵", "⚪️"];

type Meta = { lastDigest?: string; lastError?: string };
const readMeta = async (): Promise<Meta> => { try { return JSON.parse(await fs.readFile(/*turbopackIgnore: true*/ META, "utf8")); } catch { return {}; } };
const writeMeta = async (m: Meta) => { await fs.mkdir(DATA_DIR, { recursive: true }); await fs.writeFile(/*turbopackIgnore: true*/ META, JSON.stringify(m, null, 2)); };

export async function slackStatus() {
  return {
    digest: !!process.env.SLACK_WEBHOOK_URL,
    digestTime: process.env.SLACK_DIGEST_TIME || "08:30",
    skipWeekends: process.env.SLACK_DIGEST_SKIP_WEEKENDS === "true",
    ...(await readMeta()),
  };
}

// ---------- digest ----------
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
function line(S: State, t: Task) {
  const p = S.projects.find((x) => x.id === t.projId), a = S.accounts.find((x) => x.id === t.accountId);
  const bits = [p?.name, a && `🏢 ${a.name}`, isRecurring(t) && "🔁"].filter(Boolean).join(" · ");
  return `${PRI[t.pri]} <${APP_URL}/#v=today&t=${t.id}|${esc(t.title)}>${bits ? `  _${esc(bits)}_` : ""}`;
}
function list(S: State, ts: Task[], max = 12) {
  const rows = ts.slice(0, max).map((t) => line(S, t));
  if (ts.length > max) rows.push(`_…and ${ts.length - max} more_`);
  return rows.join("\n");
}

type DxDigest = Awaited<ReturnType<typeof digestSignals>>;

export function digestMessage(S: State, dx: DxDigest = []) {
  const today = addDays(0), a = analytics(S);
  const open = S.tasks.filter((t) => !t.done);
  const overdue = sortTasks(open.filter((t) => t.due && t.due < today), "due", "asc");
  const dueToday = sortTasks(open.filter((t) => t.due === today), "pri", "asc");
  const renewals = S.accounts.filter((x) => x.health !== "churned" && x.renewal && daysUntil(x.renewal) >= 0 && daysUntil(x.renewal) <= 30)
    .sort((x, y) => x.renewal!.localeCompare(y.renewal!));
  const atRisk = S.accounts.filter((x) => x.health === "at_risk");
  const title = new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const blocks: any[] = [
    { type: "header", text: { type: "plain_text", text: `☀️ ${title}` } },
    { type: "context", elements: [{ type: "mrkdwn", text: `*${dueToday.length}* due today · *${overdue.length}* overdue · *${a.completed_7d}* done this week · 🔥 ${a.streak_days}-day streak` }] },
  ];
  const section = (head: string, body: string) => blocks.push({ type: "divider" }, { type: "section", text: { type: "mrkdwn", text: `*${head}*\n${body}` } });
  if (overdue.length) section(`⚠️ Overdue (${overdue.length})`, list(S, overdue));
  section(`📅 Today (${dueToday.length})`, dueToday.length ? list(S, dueToday) : "_Nothing due — nice._");
  if (renewals.length) section(`🏢 Renewals in the next 30 days`, renewals.map((x) =>
    `${x.health === "at_risk" ? "🔴" : x.health === "watch" ? "🟡" : "🟢"} *${esc(x.name)}* — ${dateLabel(x.renewal!)} (${daysUntil(x.renewal!)}d) · ${money(x.arr)} · ${HEALTH[x.health].label}`).join("\n"));
  if (atRisk.length && !renewals.some((r) => r.health === "at_risk")) section(`🔴 At-risk accounts`, atRisk.map((x) => `*${esc(x.name)}* · ${money(x.arr)}`).join("\n"));
  if (dx.length) section(`📈 DX signals`, dx.slice(0, 10).map((x) => `*${esc(x.name)}* — ${x.signals.map(esc).join(" · ")}`).join("\n"));
  blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: `<${APP_URL}/#v=today|Open Tasks>` }] });

  return { text: `${dueToday.length} due today, ${overdue.length} overdue`, blocks };
}

export async function sendDigest() {
  const url = process.env.SLACK_WEBHOOK_URL;
  if (!url) throw new Error("SLACK_WEBHOOK_URL is not set in .env.local");
  const S = await load();
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(digestMessage(S, await digestSignals(S).catch(() => []))) });
  if (!r.ok) {
    const err = `Slack returned ${r.status}: ${await r.text()}`;
    await writeMeta({ ...(await readMeta()), lastError: err });
    throw new Error(err);
  }
  await writeMeta({ lastDigest: addDays(0) });
  return "Digest sent.";
}

async function digestTick() {
  if (!process.env.SLACK_WEBHOOK_URL) return;
  const now = new Date(), today = addDays(0);
  const [h, m] = (process.env.SLACK_DIGEST_TIME || "08:30").split(":").map(Number);
  if (process.env.SLACK_DIGEST_SKIP_WEEKENDS === "true" && (now.getDay() === 0 || now.getDay() === 6)) return;
  if (now.getHours() * 60 + now.getMinutes() < h * 60 + (m || 0)) return;
  if ((await readMeta()).lastDigest === today) return; // once a day; catches up if the app starts late
  await sendDigest().catch((e) => console.error("[slack] digest failed:", e.message));
}

// The timer is started once per process, but calls through `g`, which every evaluation of this module re-points,
// so after a dev hot reload it runs the latest code.
const g = globalThis as unknown as { __slackStarted?: boolean; __slackTick?: () => void };
g.__slackTick = () => { digestTick(); };

/** Called once at server start (instrumentation.ts). */
export function startSlack() {
  if (g.__slackStarted) return;
  g.__slackStarted = true;
  if (process.env.SLACK_WEBHOOK_URL) {
    console.log(`[slack] daily digest scheduled for ${process.env.SLACK_DIGEST_TIME || "08:30"}`);
    g.__slackTick!();
    setInterval(() => g.__slackTick?.(), 60_000).unref?.();
  }
}
