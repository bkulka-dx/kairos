// Chat persistence: one JSON file per chat, attachments as files alongside. Writes are atomic (tmp + rename).
import { promises as fs } from "node:fs";
import path from "node:path";
import type { Chat, ChatSummary } from "../protocol";

const SAFE = /^[A-Za-z0-9_-]{1,80}$/;

export class ChatStore {
  constructor(private dir: string) {}
  private chatFile(id: string) { if (!SAFE.test(id)) throw new Error("bad id"); return path.join(this.dir, "chats", id + ".json"); }
  private fileDir() { return path.join(this.dir, "files"); }

  private async writeAtomic(file: string, data: string | Buffer) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, data);
    await fs.rename(tmp, file);
  }

  async list(): Promise<ChatSummary[]> {
    const dir = path.join(this.dir, "chats");
    const names = await fs.readdir(dir).catch(() => [] as string[]);
    const out: ChatSummary[] = [];
    for (const n of names) {
      if (!n.endsWith(".json")) continue;
      const c = await this.get(n.slice(0, -5));
      if (c) out.push({ id: c.id, title: c.title, created: c.created, updated: c.updated, model: c.model, count: c.messages.length });
    }
    return out.sort((a, b) => b.updated - a.updated);
  }

  async get(id: string): Promise<Chat | null> {
    try { return JSON.parse(await fs.readFile(this.chatFile(id), "utf8")) as Chat; } catch { return null; }
  }

  async save(c: Chat) { await this.writeAtomic(this.chatFile(c.id), JSON.stringify(c, null, 1)); }

  async remove(id: string) {
    const c = await this.get(id);
    for (const m of c?.messages ?? []) for (const a of m.attachments ?? []) await fs.rm(this.filePath(a.id), { force: true }).catch(() => {});
    await fs.rm(this.chatFile(id), { force: true });
  }

  filePath(id: string) { if (!SAFE.test(id)) throw new Error("bad id"); return path.join(this.fileDir(), id); }
  async putFile(id: string, data: Buffer, mime: string) {
    await this.writeAtomic(this.filePath(id), data);
    await this.writeAtomic(this.filePath(id) + ".mime", mime);
  }
  async getFile(id: string): Promise<{ data: Buffer; mime: string } | null> {
    try {
      const [data, mime] = await Promise.all([fs.readFile(this.filePath(id)), fs.readFile(this.filePath(id) + ".mime", "utf8")]);
      return { data, mime };
    } catch { return null; }
  }
}
