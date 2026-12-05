"use client";
// DX integration UI: per-account DX panel (Staff Tools link + read-only CLI data), setup card, and the Staff Tools capture dialog.
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Activity, Bookmark, ExternalLink, Info, KeyRound, Plus, RefreshCw, ShieldCheck, Sparkles, TrendingDown, TrendingUp, TriangleAlert, Unplug, X } from "lucide-react";
import { ctxItem, useAsk } from "./ask";
import { DxProposal, type DxProposalView } from "./DxProposalCard";
import { HealthPill } from "./Accounts";
import { HEALTH, type Account, type State } from "@/lib/model";
import { dialog } from "./Feedback";
import {
  DEFAULT_STAFF_URL, isConnected, participation, staffIdFromUrl, staffLink, type DxSignal, type DxStatus, type DxSummary,
} from "@/lib/dxShared";

export type NewDxTask = { title: string; desc?: string; accountId: string | null };

// ---------- data ----------
function useDx(pollMs = 60_000) {
  const [st, setSt] = useState<DxStatus | null>(null);
  const [err, setErr] = useState("");
  const reload = useCallback(async () => {
    try {
      const r = await fetch("/api/dx", { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setSt(j); setErr("");
    } catch (e) { setErr((e as Error).message); }
  }, []);
  useEffect(() => {
    reload();
    const iv = setInterval(() => document.visibilityState === "visible" && reload(), pollMs);
    return () => clearInterval(iv);
  }, [reload, pollMs]);
  return { st, err, reload };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function dxPost(body: object): Promise<any> {
  const r = await fetch("/api/dx", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const linkHtml = (url: string | null, label: string) => (url ? `<p><a href="${esc(url)}">${esc(label)}</a></p>` : "");
const ago = (t: number) => { const m = Math.round((Date.now() - t) / 60_000); return m < 1 ? "just now" : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`; };
const pct = (n: number | null) => (n === null ? "—" : `${Math.round(n * 100)}%`);
const date = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "—");
const round = (n: number | null) => (n === null ? "—" : Math.round(n));
function Delta({ v }: { v: number | null }) {
  if (v === null || v === 0) return <span className="muted">±0</span>;
  return <span className={v > 0 ? "dx-up" : "dx-down"}>{v > 0 ? <TrendingUp size={12} /> : <TrendingDown size={12} />}{v > 0 ? "+" : "−"}{Math.abs(Math.round(v * 10) / 10)}</span>;
}
const SIGNAL_ICON = { bad: TriangleAlert, good: TrendingUp, info: Info };

// ---------- per-account panel ----------
export function DxPanel({ acct, update, addTask }: { acct: Account; update: (p: Partial<Account>) => void; addTask: (t: NewDxTask) => void }) {
  const { st, err, reload } = useDx();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [form, setForm] = useState(false);
  const [token, setToken] = useState("");
  const [apiBase, setApiBase] = useState(acct.dx?.apiBase ?? "");
  const [webBase, setWebBase] = useState(acct.dx?.webBase ?? "");
  const [pending, setPending] = useState<{ account: { id: string; name: string; tokenType?: string | null }; personal: boolean } | null>(null);
  const autoRefreshed = useRef("");

  const x = st?.accounts[acct.id];
  const tpl = st?.staffUrlTemplate ?? DEFAULT_STAFF_URL;
  const staff = staffLink(tpl, acct);
  const connected = isConnected(acct) && !!x?.token;
  const sum = connected ? x?.summary : undefined;

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true); setMsg("");
    try { await fn(); } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); reload(); }
  };
  const refresh = () => act(() => dxPost({ action: "refresh", accountId: acct.id }));

  // Open a connected account with stale or missing data → refresh once in the background.
  useEffect(() => {
    if (!st || !connected || autoRefreshed.current === acct.id) return;
    const last = Math.max(x?.summary?.at ?? 0, x?.errorAt ?? 0);
    if (Date.now() - last > st.cacheHours * 36e5) { autoRefreshed.current = acct.id; refresh(); }
  }); // eslint-disable-line react-hooks/exhaustive-deps

  const reset = () => { setForm(false); setToken(""); setPending(null); };
  const check = (e: FormEvent) => {
    e.preventDefault();
    act(async () => setPending(await dxPost({ action: "connect", accountId: acct.id, token, apiBase, webBase })));
  };
  const confirmConnect = () => act(async () => {
    await dxPost({ action: "connect", accountId: acct.id, token, apiBase, webBase, confirm: { id: pending!.account.id, name: pending!.account.name } });
    reset();
  });
  const disconnect = async () => {
    if (await dialog.confirm(`Remove the DX token for ${acct.name}?`, { body: "This removes the token saved on this Mac. It does not revoke the token in DX.", okLabel: "Remove token", danger: true }))
      act(() => dxPost({ action: "disconnect", accountId: acct.id }));
  };
  const setStaff = (v: string) => {
    const id = v.trim() ? staffIdFromUrl(tpl, v) ?? v.trim() : "";
    if (id !== (acct.dx?.staffId ?? "")) update({ dx: { ...acct.dx, staffId: id || undefined } });
  };
  const taskFrom = (s: DxSignal) => addTask({ title: `${acct.name}: ${s.text}`, desc: linkHtml(staff, "Open in Staff Tools"), accountId: acct.id });
  const ask = useAsk();
  const viaStaff = !connected && !!st?.staff?.connected && !!st.staff.target && !!(acct.dx?.staffId || acct.dx?.accountId);
  const askDx = () => ask?.(ctxItem.account(acct), `What does DX show for ${acct.name}? Check the latest snapshot (DXI, drivers, participation), which teams are struggling, and failing scorecard checks, then tell me what needs attention.`, { fresh: true });

  return (
    <section className="acct-card dx-card">
      <div className="dx-head">
        <h3><Activity size={15} />DX</h3>
        {connected && <span className="dx-verified" title="Verified with dx auth whoami"><ShieldCheck size={13} />{acct.dx?.accountName}</span>}
        <span className="dx-actions">
          {ask && (connected || viaStaff) && <button type="button" className="tbtn" onClick={askDx} title="Ask benbot to dig into this account's DX data"><Sparkles size={13} />Ask benbot</button>}
          {staff && <a className="tbtn" href={staff} target="_blank" rel="noreferrer"><ExternalLink size={13} />Staff Tools</a>}
          {connected && x && <a className="tbtn" href={x.webUrl} target="_blank" rel="noreferrer"><ExternalLink size={13} />DX</a>}
          {connected && <button type="button" className="tbtn" onClick={refresh} disabled={busy} title="Refresh from DX">
            <RefreshCw size={13} className={busy ? "spin" : ""} />{sum ? ago(sum.at) : "Refresh"}</button>}
        </span>
      </div>

      <div className="acct-fields">
        <label>Staff Tools</label>
        <span className="field-inline">
          <input className="text-input" placeholder="Staff Tools id, or paste a Staff Tools URL" key={acct.dx?.staffId ?? ""} defaultValue={acct.dx?.staffId ?? ""}
            aria-label="Staff Tools id" onBlur={(e) => setStaff(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
        </span>
        <label>DX CLI</label>
        <div className="dx-conn">
          {!st ? <span className="muted">{err || "Checking…"}</span>
            : !st.keychain ? <span className="muted">Token storage uses the macOS Keychain; this server isn&apos;t on macOS.</span>
            : !st.cli.ok ? <span className="warn">{st.cli.error} <code>npm install -g @get-dx/cli</code></span>
            : connected ? <span className="dx-row">
                <span className="muted">{acct.dx?.tokenType || "token"} · changes only after your approval · connected {acct.dx?.connectedAt ? date(new Date(acct.dx.connectedAt).toISOString()) : ""}</span>
                <button type="button" className="tbtn danger" onClick={disconnect} disabled={busy}><Unplug size={13} />Disconnect</button>
              </span>
            : isConnected(acct) && !x?.token ? <span className="dx-row"><span className="warn">Linked to {acct.dx?.accountName}, but no token in this Mac&apos;s Keychain.</span>
                <button type="button" className="tbtn" onClick={() => setForm(true)}><KeyRound size={13} />Add token</button></span>
            : !form ? <span className="dx-row">{viaStaff && <span className="muted">Readable through the staff token ·</span>}<button type="button" className="tbtn" onClick={() => setForm(true)}><KeyRound size={13} />Connect DX token</button></span>
            : null}
        </div>
      </div>

      {form && !pending && (
        <form className="dx-connect" onSubmit={check}>
          <p className="muted">Paste this customer&apos;s <b>organization token</b> (DX → Admin → Organization tokens). Read scopes cover benbot&apos;s analysis
            (<code>snapshots:read</code> <code>datacloud:query</code> <code>studio:reports:read</code> <code>catalog:read</code> <code>scorecards:read</code>); add write scopes only if
            you want to apply changes benbot proposes, each of which you approve first. It&apos;s stored in the macOS Keychain, not in Tasks&apos; data.</p>
          <input className="text-input" type="password" autoComplete="off" spellCheck={false} placeholder="DX organization token" value={token}
            onChange={(e) => setToken(e.target.value)} aria-label="DX token" autoFocus />
          <details>
            <summary className="muted">Dedicated or managed DX instance</summary>
            <span className="dx-row"><input className="text-input" placeholder="API base, e.g. https://api.customer.getdx.net" value={apiBase} onChange={(e) => setApiBase(e.target.value)} aria-label="API base URL" />
              <input className="text-input" placeholder="Web base, e.g. https://customer.getdx.net" value={webBase} onChange={(e) => setWebBase(e.target.value)} aria-label="Web base URL" /></span>
          </details>
          <span className="dx-row">
            <button className="btn-primary" disabled={busy || token.trim().length < 8}>{busy ? "Checking…" : "Check token"}</button>
            <button type="button" className="tbtn" onClick={reset}>Cancel</button>
          </span>
        </form>
      )}
      {pending && (
        <div className="dx-confirm">
          <p>This token reaches the DX account <b>{pending.account.name}</b> <code>{pending.account.id}</code>
            {pending.account.tokenType && <span className="muted"> · {pending.account.tokenType}</span>}. Is this <b>{acct.name}</b>?</p>
          {pending.personal && <p className="warn"><TriangleAlert size={13} /> This looks like a personal access token. An organization token scoped to read access is recommended.</p>}
          <span className="dx-row">
            <button type="button" className="btn-primary" onClick={confirmConnect} disabled={busy}>Yes, connect</button>
            <button type="button" className="tbtn" onClick={reset}>Cancel</button>
          </span>
        </div>
      )}

      {msg && <p className="dx-error"><TriangleAlert size={13} />{msg}</p>}
      {connected && x?.error && (!sum || (x.errorAt ?? 0) > sum.at) && <p className="dx-error"><TriangleAlert size={13} />{x.error}</p>}
      {connected && !sum && !x?.error && <p className="muted">{busy ? "Fetching DX data…" : "No DX data yet."}</p>}
      {sum && <DxSummaryView sum={sum} signals={x?.signals ?? []} hint={x?.hint ?? null} onTask={taskFrom} applyHint={(h) => update({ health: h })} />}
      {(connected || viaStaff) && <DxChanges accountId={acct.id} />}
    </section>
  );
}

function DxSummaryView({ sum, signals, hint, onTask, applyHint }: {
  sum: DxSummary; signals: DxSignal[]; hint: Account["health"] | null; onTask: (s: DxSignal) => void; applyHint: (h: Account["health"]) => void;
}) {
  const open = sum.current && !sum.current.completedAt ? sum.current : null;
  const lowest = sum.drivers.filter((d) => d.score !== null).sort((a, b) => a.score! - b.score!).slice(0, 4);
  const moves = sum.drivers.filter((d) => d.vsPrev).sort((a, b) => Math.abs(b.vsPrev!) - Math.abs(a.vsPrev!)).slice(0, 4);
  return (
    <>
      <div className="stats dx-stats">
        <div className="stat"><span className="stat-label">DXI</span><strong className="stat-value">{round(sum.dxi?.score ?? null)}</strong>
          <span className="stat-sub">{sum.dxi ? <><Delta v={sum.dxi.vsPrev} /> vs previous</> : "—"}</span></div>
        <div className="stat"><span className="stat-label">{open ? "Participation · open" : "Participation"}</span>
          <strong className="stat-value">{pct(participation(open ?? sum.latest))}</strong>
          <span className="stat-sub">{(open ?? sum.latest) ? `${(open ?? sum.latest)!.completed ?? "?"}/${(open ?? sum.latest)!.total ?? "?"} responses` : "No snapshots"}</span></div>
        <div className="stat"><span className="stat-label">Last snapshot</span><strong className="stat-value dx-date">{date(sum.latest?.completedAt ?? null)}</strong>
          <span className="stat-sub">{sum.previous ? `previous ${date(sum.previous.completedAt)}` : " "}</span></div>
        <div className="stat"><span className="stat-label">Scorecards</span><strong className="stat-value">{sum.scorecards?.published ?? "—"}</strong>
          <span className="stat-sub">{sum.scorecards ? `${sum.scorecards.total} total` : " "}</span></div>
      </div>

      {hint && (
        <div className="dx-hint">
          <span>DX signals suggest</span><HealthPill h={hint} />
          <button type="button" className="tbtn" onClick={() => applyHint(hint)}>Set health to {HEALTH[hint].label}</button>
        </div>
      )}

      <div className="acct-cols">
        <div className="section">
          <h3>Signals<span className="count">{signals.length || ""}</span></h3>
          {signals.length ? (
            <ul className="dx-signals">
              {signals.map((s, i) => {
                const Icon = SIGNAL_ICON[s.tone];
                return (
                  <li key={i} className={`tone-${s.tone}`}><Icon size={14} /><span>{s.text}</span>
                    <button type="button" className="tbtn" onClick={() => onTask(s)} title="Create a follow-up task"><Plus size={13} />Task</button></li>
                );
              })}
            </ul>
          ) : <p className="muted">Nothing notable.</p>}
        </div>
        <div className="section">
          <h3>Drivers</h3>
          {sum.drivers.length ? (
            <div className="dx-drivers">
              <div><small className="muted">Lowest</small>{lowest.map((d) => <div key={d.name} className="dx-driver"><span>{d.name}</span><b>{round(d.score)}</b><Delta v={d.vsPrev} /></div>)}</div>
              {moves.length > 0 && <div><small className="muted">Biggest moves</small>{moves.map((d) => <div key={d.name} className="dx-driver"><span>{d.name}</span><b>{round(d.score)}</b><Delta v={d.vsPrev} /></div>)}</div>}
            </div>
          ) : <p className="muted">No driver scores available.</p>}
        </div>
      </div>
      {sum.errors.length > 0 && (
        <details className="dx-partial"><summary className="muted"><TriangleAlert size={12} /> {sum.errors.length} part{sum.errors.length > 1 ? "s" : ""} couldn&apos;t load</summary>
          <ul>{sum.errors.map((e, i) => <li key={i} className="muted">{e}</li>)}</ul></details>
      )}
    </>
  );
}

// ---------- staged changes (lib/dx/proposals.ts) ----------
function DxChanges({ accountId }: { accountId: string }) {
  const [list, setList] = useState<DxProposalView[] | null>(null);
  const [all, setAll] = useState(false);
  const load = useCallback(() => {
    fetch(`/api/dx?proposals=1&accountId=${encodeURIComponent(accountId)}`, { cache: "no-store" }).then((r) => r.json()).then((j) => Array.isArray(j) && setList(j)).catch(() => {});
  }, [accountId]);
  useEffect(() => { load(); const iv = setInterval(() => document.visibilityState === "visible" && load(), 30_000); return () => clearInterval(iv); }, [load]);
  if (!list?.length) return null;
  const pending = list.filter((p) => p.status === "pending"), rest = list.filter((p) => p.status !== "pending");
  return (
    <div className="section dx-changes bb-scope">
      <h3>DX changes<span className="count">{pending.length ? `${pending.length} waiting` : ""}</span>
        {rest.length > 0 && <button type="button" className="tbtn" onClick={() => setAll(!all)}>{all ? "Hide history" : `History (${rest.length})`}</button>}</h3>
      {pending.map((p) => <DxProposal key={p.id} id={p.id} onDecided={load} />)}
      {all && rest.slice(0, 20).map((p) => <DxProposal key={p.id} id={p.id} />)}
    </div>
  );
}

// ---------- staff token (lib/dx/staff.ts) ----------
function StaffToken({ st, reload }: { st: DxStatus; reload: () => void }) {
  const [form, setForm] = useState(false);
  const [token, setToken] = useState("");
  const [apiBase, setApiBase] = useState("");
  const [pending, setPending] = useState<{ id: string; name: string; tokenType?: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const staff = st.staff;
  const act = async (fn: () => Promise<unknown>) => { setBusy(true); setMsg(""); try { await fn(); } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); reload(); } };
  const reset = () => { setForm(false); setToken(""); setPending(null); };
  if (!staff) return null;
  return (
    <div className="dx-staff">
      <span className="dx-row"><b>Staff token</b>
        {staff.connected ? <><span className="dx-verified"><ShieldCheck size={13} />{staff.who?.name}</span>
          <span className="muted">· {staff.target ? <>targets accounts via <code>{staff.target}</code></> : staff.targetError ? <span className="warn">{staff.targetError}</span> : <span className="warn">set DX_STAFF_TARGET to reach customer accounts</span>}
            {" · "}writes {staff.writes ? "allowed (approved only)" : "off"}</span>
          <button type="button" className="tbtn danger" disabled={busy} onClick={async () => {
            if (await dialog.confirm("Remove the staff token?", { body: "This removes it from this Mac's Keychain. It does not revoke it in DX.", okLabel: "Remove", danger: true })) act(() => dxPost({ action: "staff-disconnect" }));
          }}><Unplug size={13} />Disconnect</button></>
          : !form && <button type="button" className="tbtn" onClick={() => setForm(true)}><KeyRound size={13} />Connect staff token</button>}
      </span>
      {form && !pending && (
        <form className="dx-connect" onSubmit={(e) => { e.preventDefault(); act(async () => setPending((await dxPost({ action: "staff-connect", token, apiBase })).who)); }}>
          <p className="muted">A staff-scoped DX token lets benbot read DX for accounts without their own org token (the Staff Tools adapter). Stored in the macOS Keychain only.</p>
          <input className="text-input" type="password" autoComplete="off" spellCheck={false} placeholder="DX staff token" value={token} onChange={(e) => setToken(e.target.value)} aria-label="DX staff token" autoFocus />
          <input className="text-input" placeholder="API base (optional)" value={apiBase} onChange={(e) => setApiBase(e.target.value)} aria-label="API base URL" />
          <span className="dx-row"><button className="btn-primary" disabled={busy || token.trim().length < 8}>{busy ? "Checking…" : "Check token"}</button>
            <button type="button" className="tbtn" onClick={reset}>Cancel</button></span>
        </form>
      )}
      {pending && (
        <div className="dx-confirm">
          <p>This token is <b>{pending.name}</b> <code>{pending.id}</code>{pending.tokenType && <span className="muted"> · {pending.tokenType}</span>}. Save it as the staff token?</p>
          <span className="dx-row"><button type="button" className="btn-primary" disabled={busy} onClick={() => act(async () => { await dxPost({ action: "staff-connect", token, apiBase, confirm: { id: pending.id, name: pending.name } }); reset(); })}>Yes, connect</button>
            <button type="button" className="tbtn" onClick={reset}>Cancel</button></span>
        </div>
      )}
      {msg && <p className="dx-error"><TriangleAlert size={13} />{msg}</p>}
    </div>
  );
}

function DxAudit() {
  const [rows, setRows] = useState<Record<string, unknown>[] | null>(null);
  return (
    <details className="dx-audit" onToggle={(e) => (e.target as HTMLDetailsElement).open && !rows && fetch("/api/dx?audit=1").then((r) => r.json()).then(setRows).catch(() => setRows([]))}>
      <summary className="muted">DX change log</summary>
      {!rows ? <p className="muted">Loading…</p> : !rows.length ? <p className="muted">No DX changes proposed yet.</p> : (
        <ul>{rows.slice(0, 60).map((r, i) => <li key={i} className="muted"><code>{String(r.at ?? "").slice(0, 16).replace("T", " ")}</code> {String(r.event)} · {String(r.account ?? "")} · <code>dx {String(r.command ?? "")}{r.arg ? ` ${r.arg}` : ""}</code>{r.error ? ` — ${r.error}` : ""}</li>)}</ul>
      )}
    </details>
  );
}

// ---------- setup card (Accounts page) ----------
export function DxSetup({ S }: { S: State }) {
  const { st, err, reload } = useDx();
  const [busy, setBusy] = useState(false);
  const linkRef = useRef<HTMLAnchorElement>(null);
  const connected = S.accounts.filter(isConnected);
  const linked = S.accounts.filter((a) => a.dx?.staffId);

  // React blocks javascript: hrefs in JSX, so set the bookmarklet on the element directly.
  useEffect(() => {
    const code = `javascript:(()=>{window.open('${location.origin}/#capture='+encodeURIComponent(JSON.stringify({u:location.href,t:document.title})),'_blank')})()`;
    linkRef.current?.setAttribute("href", code);
  }, []);

  const refreshAll = async () => {
    setBusy(true);
    for (const a of connected) await dxPost({ action: "refresh", accountId: a.id }).catch(() => {});
    setBusy(false); reload();
  };

  return (
    <section className="acct-card dx-card dx-setup">
      <div className="dx-head">
        <h3><Activity size={15} />DX</h3>
        <span className="muted">{linked.length} linked to Staff Tools · {connected.length} connected via CLI</span>
        <span className="dx-actions">
          <a ref={linkRef} className="tbtn" onClick={(e) => e.preventDefault()} title="Drag this to your bookmarks bar"><Bookmark size={13} />Send to Tasks</a>
          {connected.length > 0 && <button type="button" className="tbtn" onClick={refreshAll} disabled={busy}><RefreshCw size={13} className={busy ? "spin" : ""} />Refresh all</button>}
        </span>
      </div>
      <p className="muted dx-setup-line">
        {!st ? (err || "Checking DX CLI…") : <>
          CLI {st.cli.ok ? <b>{st.cli.version}</b> : <span className="warn">{st.cli.error}</span>}
          {" · "}Keychain {st.keychain ? "ready" : <span className="warn">unavailable</span>}
          {" · "}cache {st.cacheHours}h{" · "}Slack digest {st.inDigest ? "includes DX" : "excludes DX"}
        </>}
        <br />Drag <b>Send to Tasks</b> to your bookmarks bar, then click it on any Staff Tools page to create a task, link the page to an account, or ask benbot about it.
      </p>
      {st && <StaffToken st={st} reload={reload} />}
      <DxAudit />
    </section>
  );
}

// ---------- capture dialog (opened by the bookmarklet: #capture={"u":…,"t":…}) ----------
export function DxCapture({ S, data, close, addTask, updAccount, openAccount }: {
  S: State; data: { u: string; t: string }; close: () => void; addTask: (t: NewDxTask) => void;
  updAccount: (id: string, p: Partial<Account>) => void; openAccount: (id: string) => void;
}) {
  const { st } = useDx(10 * 60_000);
  const tpl = st?.staffUrlTemplate ?? DEFAULT_STAFF_URL;
  const staffId = staffIdFromUrl(tpl, data.u);
  const guess = S.accounts.find((a) => staffId && a.dx?.staffId === staffId)
    ?? S.accounts.find((a) => data.t.toLowerCase().includes(a.name.toLowerCase()));
  const [acctId, setAcctId] = useState(guess?.id ?? "");
  const [title, setTitle] = useState(`Follow up: ${data.t.replace(/\s*[|–-]\s*DX.*$/i, "").trim() || "Staff Tools"}`);
  const acct = S.accounts.find((a) => a.id === acctId);
  const safeUrl = /^https?:\/\//.test(data.u) ? data.u : null;

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [close]);

  const link = () => { if (acct && staffId) updAccount(acct.id, { dx: { ...acct.dx, staffId } }); };
  const done = () => { close(); if (acct) openAccount(acct.id); };
  const ask = useAsk();
  // What part of Staff Tools this is: the path after the account id (e.g. "snapshots/abc123"), for benbot's prompt.
  const page = (() => { try { const u = new URL(data.u); const i = staffId ? u.pathname.indexOf(encodeURIComponent(staffId)) : -1; return i >= 0 ? u.pathname.slice(i + encodeURIComponent(staffId!).length).replace(/^\/+|\/+$/g, "") : ""; } catch { return ""; } })();
  const askAbout = () => {
    if (!acct || !ask) return;
    if (staffId && !acct.dx?.staffId) link();
    close();
    ask(ctxItem.account(acct), `I'm looking at ${acct.name} in Staff Tools${page ? ` (${page.split("/").slice(0, 2).join(" ")})` : ""}: ${safeUrl ?? ""}. Pull what DX shows for this account${page ? " about this page's topic" : ""} and tell me what needs attention.`, { fresh: true });
  };

  return (
    <div className="dx-modal" role="dialog" aria-modal="true" aria-label="From Staff Tools">
      <div className="dx-scrim" onClick={close} />
      <div className="dx-modal-card">
        <div className="dx-head"><h3><Activity size={15} />From Staff Tools</h3>
          <span className="dx-actions"><button type="button" className="icon-btn" onClick={close} aria-label="Close"><X size={16} /></button></span></div>
        <p className="muted dx-url">{data.t}<br /><small>{data.u}</small></p>
        {!safeUrl && <p className="dx-error"><TriangleAlert size={13} />That page URL isn&apos;t http(s); it won&apos;t be linked.</p>}
        <div className="acct-fields">
          <label>Account</label>
          <select value={acctId} onChange={(e) => setAcctId(e.target.value)} aria-label="Account">
            <option value="">— none —</option>{S.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <label>Task</label>
          <input className="text-input" value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Task title" />
        </div>
        <p className="muted">{staffId ? <>Staff Tools id <code>{staffId}</code>{acct?.dx?.staffId === staffId ? " — already linked to this account." : ""}</>
          : <>No Staff Tools id found in this URL (template <code>{tpl}</code>).</>}</p>
        <div className="acct-actions">
          {acct && staffId && acct.dx?.staffId !== staffId && <button type="button" className="tbtn" onClick={() => { link(); done(); }}>Link page to {acct.name}</button>}
          {acct && ask && <button type="button" className="tbtn" onClick={askAbout}><Sparkles size={13} />Ask benbot</button>}
          <button type="button" className="btn-primary" disabled={!title.trim()} onClick={() => {
            if (acct && staffId && !acct.dx?.staffId) link();
            addTask({ title: title.trim(), desc: linkHtml(safeUrl, "Open in Staff Tools"), accountId: acct?.id ?? null });
            done();
          }}>Create task</button>
        </div>
      </div>
    </div>
  );
}
