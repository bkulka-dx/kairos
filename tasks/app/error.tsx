"use client";
// Render error in the page: logged (console.error → app log) and shown with a retry instead of a blank screen.
import { useEffect } from "react";

export default function PageError({ error, retry }: { error: unknown; retry: () => void }) {
  const e = error as Error & { digest?: string };
  useEffect(() => { console.error("[render] page crashed:", error, e?.digest ? `digest ${e.digest}` : ""); }, [error, e?.digest]);
  return (
    <div className="loading" role="alert">
      <div style={{ textAlign: "center", maxWidth: 520 }}>
        <p style={{ color: "var(--fg)", fontWeight: 600, marginBottom: 6 }}>Something went wrong</p>
        <p style={{ marginBottom: 14, wordBreak: "break-word" }}>{e?.message || String(error)}</p>
        <button className="tbtn" onClick={() => retry()}>Try again</button>
        <p style={{ marginTop: 10, fontSize: 12 }}>Logged to data/logs/ (npm run logs).</p>
      </div>
    </div>
  );
}
