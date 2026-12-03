"use client";
// Crash in the root layout itself (replaces it, so it brings its own <html>/<body> and no app CSS). Logged like app/error.tsx.
import { useEffect } from "react";

export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  const e = error as Error & { digest?: string };
  useEffect(() => { console.error("[render] app crashed:", error, e?.digest ? `digest ${e.digest}` : ""); }, [error, e?.digest]);
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", display: "grid", placeItems: "center", height: "100vh", margin: 0, color: "#172b4d" }}>
        <title>Tasks · error</title>
        <div style={{ textAlign: "center", maxWidth: 520 }}>
          <p style={{ fontWeight: 600 }}>Something went wrong</p>
          <p style={{ color: "#626f86", wordBreak: "break-word" }}>{e?.message || String(error)}</p>
          <button onClick={() => retry()} style={{ padding: "6px 14px", borderRadius: 4, border: "1px solid #c1c7d0", background: "#fff", cursor: "pointer" }}>Try again</button>
        </div>
      </body>
    </html>
  );
}
