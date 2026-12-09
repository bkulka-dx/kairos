"use client";
import type { ReactNode } from "react";
import { AUGMENT_LEVELS, DEFAULT_AUGMENT, atLeast } from "benbot";
import { HOOKS, TECHNIQUES } from "@/lib/augment";
import { Database, Download, Gauge, Send, Sparkles, Upload } from "lucide-react";
import { dayHours } from "@/lib/capacity";
import { DAY_HOURS, LOE } from "@/lib/model";
import SlackPanel from "./SlackPanel";
import { DxSetup } from "./Dx";
import type { Settings, State } from "@/lib/model";

type Props = {
  S: State; settings: Settings; setSettings: (p: Partial<Settings>) => void;
  exportData: () => void; importData: (f?: File) => void;
  setDayHours: (h: number) => void;
};

const Card = ({ icon, title, sub, children }: { icon: ReactNode; title: string; sub?: string; children: ReactNode }) => (
  <section className="acct-card settings-card">
    <h3>{icon}{title}</h3>
    {sub && <p className="muted settings-sub">{sub}</p>}
    {children}
  </section>
);

/** Settings: Claude, integrations (Slack, DX) and data backup. */
export default function SettingsPage({ S, settings, setSettings, exportData, importData, setDayHours }: Props) {
  return (
    <div className="settings">
      <Card icon={<Gauge size={15} />} title="Planning" sub="Each day's capacity is this many hours of work, before meetings. Meetings count their calendar time; to-dos count their effort size.">
        <label className="switch-row settings-switch">
          <span><strong>Workday</strong><small className="muted">Hours you can spend on meetings and to-dos in a day (default {DAY_HOURS}).</small></span>
          <span className="hours-input"><input type="number" min={1} max={16} step={0.5} value={dayHours(S)} aria-label="Workday hours"
            onChange={(e) => { const h = +e.target.value; if (h >= 1 && h <= 16) setDayHours(h); }} />h</span>
        </label>
        <ul className="loe-scale">
          {Object.values(LOE).map((l) => <li key={l.label}><span className="meta loe">{l.label}</span>{l.range}</li>)}
        </ul>
        <p className="muted settings-sub">Sizes count at the top of their range (XS counts as 0). Nothing is bigger than Epic: split longer work into several tasks, and break every Epic into subtasks of XL or smaller.</p>
      </Card>

      <Card icon={<Sparkles size={15} />} title="Claude">
        <label className="switch-row settings-switch">
          <span><strong>Claude mode</strong><small className="muted">Claude Haiku files new tasks (project, priority, due date, tags, account, people) and summarizes your day.</small></span>
          <input type="checkbox" className="switch" checked={settings.claude} onChange={(e) => setSettings({ claude: e.target.checked })} />
        </label>
        <label className="switch-row settings-switch">
          <span><strong>Auto tooltips &amp; links</strong><small className="muted">Claude Haiku scans what you write — task fields, comments, benbot chat — after you save it, and adds tooltips for jargon it finds there.</small></span>
          <input type="checkbox" className="switch" checked={!!settings.autoGloss} onChange={(e) => setSettings({ autoGloss: e.target.checked })} />
        </label>
        <AugmentSetting value={settings.augment ?? DEFAULT_AUGMENT} set={(augment) => setSettings({ augment })} />
      </Card>

      <Card icon={<Send size={15} />} title="Slack"><SlackPanel /></Card>

      <DxSetup S={S} />

      <Card icon={<Database size={15} />} title="Backup" sub={`${S.tasks.length} tasks · ${S.projects.length} projects · ${S.accounts.length} accounts · ${S.people.length} people`}>
        <div className="settings-actions">
          <button type="button" className="tbtn" onClick={exportData}><Download size={14} />Export JSON</button>
          <label className="tbtn"><Upload size={14} />Import JSON…
            <input type="file" accept=".json" hidden onChange={(e) => { importData(e.target.files?.[0]); e.target.value = ""; }} />
          </label>
        </div>
        <p className="muted settings-sub">Import replaces all data with the file&apos;s contents (you can undo it).</p>
      </Card>
    </div>
  );
}

/** benbot's context augmentation strength, with what each level adds (from lib/augment.ts). */
function AugmentSetting({ value, set }: { value: NonNullable<Settings["augment"]>; set: (v: NonNullable<Settings["augment"]>) => void }) {
  const cur = AUGMENT_LEVELS.find((l) => l.id === value)!;
  const live = TECHNIQUES.filter((t) => t.min !== "never" && atLeast(value, t.min));
  const hooks = HOOKS.filter((h) => h.min !== "never" && atLeast(value, h.min));
  return (
    <div className="augment-setting">
      <div className="switch-row settings-switch">
        <span><strong>Context augmentation strength</strong>
          <small className="muted">How much of what you&apos;re looking at benbot gets with each message. Higher is more helpful and uses more tokens.</small></span>
        <div className="seg" role="radiogroup" aria-label="Context augmentation strength">
          {AUGMENT_LEVELS.map((l) => (
            <button key={l.id} type="button" role="radio" aria-checked={value === l.id} className={value === l.id ? "is-on" : ""} data-tip={l.hint} onClick={() => set(l.id)}>{l.label}</button>
          ))}
        </div>
      </div>
      <details className="augment-detail">
        <summary className="muted">{cur.hint} · {live.length} techniques, {hooks.length} hooks</summary>
        <ul>
          {live.map((t) => <li key={t.id}>{t.label} <span className="muted">· {t.where} · {t.cost}</span></li>)}
          {hooks.map((h) => <li key={h.hook}><code>{h.hook}</code> hook: {h.use}</li>)}
        </ul>
      </details>
    </div>
  );
}
