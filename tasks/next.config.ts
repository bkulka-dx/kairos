import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // A separate build dir for checks and staged production builds (benbot's reload_app), so they never touch the running
  // app's .next (dev keeps its state in .next/dev).
  ...(process.env.NEXT_DIST_DIR && { distDir: process.env.NEXT_DIST_DIR }),
  cacheComponents: true,
  partialPrefetching: true,
  // benbot and notes are sibling packages (../benbot, ../notes, linked via file:) that ship TypeScript source.
  turbopack: { root: path.join(__dirname, "..") },
  transpilePackages: ["benbot", "notes"],
  serverExternalPackages: ["@slack/socket-mode", "@slack/web-api", "@anthropic-ai/claude-agent-sdk"],
};

export default nextConfig;
