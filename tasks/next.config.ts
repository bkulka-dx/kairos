import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  // benbot and notes are sibling packages (../benbot, ../notes, linked via file:) that ship TypeScript source.
  turbopack: { root: path.join(__dirname, "..") },
  transpilePackages: ["benbot", "notes"],
  serverExternalPackages: ["@slack/socket-mode", "@slack/web-api", "@anthropic-ai/claude-agent-sdk"],
};

export default nextConfig;
