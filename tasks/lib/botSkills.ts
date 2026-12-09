// Skills benbot can run as a "/" command or a card action (components/ask.tsx). Shared between the
// server allowlist (lib/benbot.ts) and the client composer (app/App.tsx) — keep this client-safe (no node imports).
// Each skill's body lives at tasks/.claude/skills/<name>/SKILL.md.
export const BOT_SKILLS: { name: string; description: string }[] = [
  { name: "investigate-ticket", description: "Investigate this task or its ticket" },
  { name: "dx-analyst", description: "Pull DX evidence for an account" },
  { name: "eli5", description: "Explain something simply for someone new to the team" },
];
