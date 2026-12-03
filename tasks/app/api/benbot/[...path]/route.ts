import { bot } from "@/lib/benbot";

// benbot sidebar API: chats, streaming turns, permission answers, attachments. Localhost only (see lib/benbot.ts).
export const { GET, POST, PATCH, DELETE } = bot;
