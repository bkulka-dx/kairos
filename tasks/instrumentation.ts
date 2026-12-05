import type { Instrumentation } from "next";

export async function register() {
  // Server-only: start the app log (console + errors → data/logs/), then the Slack digest scheduler and Socket Mode
  // listener (no-ops without env vars), the DX cache refresher (no-op until an account is connected), and the daily
  // sync (/daily-sync).
  if (process.env.NEXT_RUNTIME === "nodejs") {
    (await import("./lib/serverLog")).installServerLog();
    const usage = await import("./lib/aiUsageStore"); // AI usage log: every model call reports here; keep 90 days
    usage.registerUsageSink();
    void usage.pruneUsage();
    (await import("./lib/slack")).startSlack();
    (await import("./lib/dx")).startDx();
    (await import("./lib/accountOverview")).startOverviews(); // account overviews: refresh a few minutes after an account's sources change
    (await import("./lib/daily")).startDaily(); // 06:00 /daily-sync: CE requests + people, then Google Calendar (DAILY_SYNC=off to disable)
  }
}

// Errors thrown by route handlers, server rendering and actions, into the app log.
export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  await (await import("./lib/serverLog")).logRequestError(err, request, context);
};
