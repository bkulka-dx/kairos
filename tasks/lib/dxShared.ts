// DX types and pure helpers shared by the server (lib/dx.ts) and the browser (components/Dx.tsx). No Node imports here.
import type { Account, Health } from "./model";

/** Stored on each Account. Tokens are never stored here — they live in the macOS Keychain. */
export type DxLink = {
  staffId?: string;                // id used in Staff Tools URLs (entered by hand or captured from a Staff Tools page)
  accountId?: string;              // DX account id verified with `dx auth whoami` when the token was connected
  accountName?: string;            // DX account name verified at connect time; every refresh checks it again
  tokenType?: string | null;
  apiBase?: string;                // dedicated/managed deployments only (else DX_API_BASE_URL / the CLI default)
  webBase?: string;
  connectedAt?: number;
};

export type DxSnapshot = { id: string; scheduledFor: string | null; completedAt: string | null; completed: number | null; total: number | null };
export type DxDriver = { name: string; score: number | null; vsPrev: number | null; vsP50: number | null };
/** Aggregates only — no survey comments or other free text from the customer's DX instance. */
export type DxSummary = {
  at: number;
  account: { id: string; name: string; tokenType?: string | null };
  current: DxSnapshot | null;      // most recent snapshot, possibly still open
  latest: DxSnapshot | null;       // most recent completed snapshot
  previous: DxSnapshot | null;     // the completed one before that
  dxi: { score: number | null; vsPrev: number | null } | null;
  drivers: DxDriver[];             // latest completed snapshot, visible (non-hidden) drivers
  scorecards: { total: number; published: number } | null;
  errors: string[];                // partial failures (e.g. a missing scope); the rest of the summary is still valid
};
export type DxSignal = { kind: "open" | "results" | "participation" | "dxi" | "driver" | "stale"; tone: "bad" | "good" | "info"; text: string };
export type DxThresholds = { lowParticipation: number; dxiDrop: number; driverDrop: number; staleDays: number };
export type DxAccountStatus = {
  token: boolean; summary?: DxSummary; error?: string; errorAt?: number; signals: DxSignal[]; hint: Health | null; staffUrl: string | null; webUrl: string;
};
export type DxStatus = {
  platform: string; keychain: boolean; cli: { ok: boolean; version?: string; error?: string };
  staffUrlTemplate: string; cacheHours: number; inDigest: boolean; thresholds: DxThresholds;
  accounts: Record<string, DxAccountStatus>;
  /** Staff token (lib/dx/staff.ts); added by /api/dx. */
  staff?: { connected: boolean; who: { id: string; name: string } | null; connectedAt: number | null; target: string | null; targetError: string | null; writes: boolean };
};

export const DEFAULT_STAFF_URL = "https://app.getdx.com/staff/accounts/{id}";
export const DEFAULT_WEB_URL = "https://app.getdx.com";

export const isConnected = (a: Account) => !!a.dx?.accountId;

export function staffLink(template: string, a: Pick<Account, "dx">): string | null {
  const id = a.dx?.staffId?.trim();
  return id ? template.replace("{id}", encodeURIComponent(id)) : null;
}

/** Pull the Staff Tools id out of a pasted/captured Staff Tools URL, using the configured template. */
export function staffIdFromUrl(template: string, url: string): string | null {
  const [pre, post = ""] = template.split("{id}");
  if (!pre) return null;
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = url.trim().match(new RegExp("^" + esc(pre) + "([^/?#]+)" + (post ? esc(post) : "")));
  return m ? decodeURIComponent(m[1]) : null;
}

export const participation = (s: DxSnapshot | null) => (s && s.total ? (s.completed ?? 0) / s.total : null);
const pct = (n: number) => `${Math.round(n * 100)}%`;
const pts = (n: number) => `${Math.abs(n) % 1 ? Math.abs(n).toFixed(1) : Math.abs(n)} pt${Math.abs(n) === 1 ? "" : "s"}`;
const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const ageDays = (iso: string, now: number) => Math.floor((now - +new Date(iso)) / 864e5);

/** Turn a summary into human-readable signals. "bad" signals drive the suggested health. */
export function dxSignals(s: DxSummary | undefined, t: DxThresholds, now = Date.now()): DxSignal[] {
  if (!s) return [];
  const out: DxSignal[] = [];
  const open = s.current && !s.current.completedAt ? s.current : null;
  if (open) {
    const p = participation(open);
    out.push({ kind: "open", tone: p !== null && p < t.lowParticipation ? "bad" : "info",
      text: `Snapshot in progress${p !== null ? ` — ${pct(p)} participation (${open.completed}/${open.total})` : ""}` });
  }
  if (s.latest?.completedAt) {
    const age = ageDays(s.latest.completedAt, now);
    if (age <= 14) out.push({ kind: "results", tone: "info", text: `Snapshot results ready (closed ${day(s.latest.completedAt)})` });
    if (!open && age > t.staleDays) out.push({ kind: "stale", tone: "bad", text: `No snapshot in ${age} days` });
    const p = participation(s.latest);
    if (p !== null && p < t.lowParticipation) out.push({ kind: "participation", tone: "bad", text: `Last snapshot participation was ${pct(p)}` });
  } else if (!open) out.push({ kind: "stale", tone: "bad", text: "No completed snapshots yet" });
  const dv = s.dxi?.vsPrev;
  if (dv != null && Math.abs(dv) >= t.dxiDrop)
    out.push({ kind: "dxi", tone: dv < 0 ? "bad" : "good", text: `DXI ${dv < 0 ? "down" : "up"} ${pts(dv)} vs previous snapshot${s.dxi?.score != null ? ` (now ${Math.round(s.dxi.score)})` : ""}` });
  s.drivers.filter((d) => d.vsPrev != null && d.vsPrev <= -t.driverDrop).sort((a, b) => a.vsPrev! - b.vsPrev!).slice(0, 3)
    .forEach((d) => out.push({ kind: "driver", tone: "bad", text: `${d.name} down ${pts(d.vsPrev!)}${d.score != null ? ` (now ${Math.round(d.score)})` : ""}` }));
  return out;
}

/** A suggestion only — the app never changes an account's health on its own. */
export function healthHint(signals: DxSignal[], current: Health): Health | null {
  if (current === "churned") return null;
  const bad = signals.filter((x) => x.tone === "bad").length;
  const h: Health = bad >= 2 ? "at_risk" : bad === 1 ? "watch" : "healthy";
  return h === current ? null : h;
}
