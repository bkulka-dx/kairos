// benbot code-change mode's staged workspace (server only).
//
// benbot never edits the live repo directly. Each chat's code session works in a private copy of it (the stage): Read, Edit,
// Bash and the checks all run there, so a half-done change can't break the running app, or the sidebar the user approves
// edits in. reload_app promotes the stage: once the checks pass in the stage, the files benbot changed are copied into the
// live repo together (each backed up first, for revert_last_change). Files it didn't touch follow the live repo: every
// code turn re-syncs them, so the user's own edits show up.
//
// node_modules aren't copied: each package's node_modules in the stage is a directory of symlinks to the live one, except
// links back into the repo (file: dependencies, e.g. tasks/node_modules/benbot), which point at the stage's copy, so a
// typecheck in the stage sees benbot's staged changes to every package.
import { createHash } from "node:crypto";
import { existsSync, promises as fs, lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { DEFAULT_DENY, run, type CodeLog } from "./code";

/** `dirty`: each file benbot changed in the stage → hash of the live content it started from (null: benbot created it). */
type Meta = { files: string[]; dirty: Record<string, string | null> };

const META = ".json"; // beside the stage dir (<chat>.json), so it isn't a file in the repo copy
const hash = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const readOr = (p: string) => fs.readFile(p).catch(() => null);
const toRel = (base: string, p: string) => path.relative(base, p).split(path.sep).join("/");

export class Stage {
  readonly live: string;
  readonly root: string;
  private deny: RegExp[];
  private include: string[];
  private links: string[];
  private meta: Meta = { files: [], dirty: {} };
  // No parameter properties: tests load this with Node's type stripping.
  constructor(o: { live: string; root: string; deny?: RegExp[]; include?: string[]; link?: string[] }) {
    this.live = realpathSync(o.live);
    this.root = o.root;
    this.deny = [...DEFAULT_DENY, ...(o.deny ?? [])];
    this.include = o.include ?? [];
    this.links = o.link ?? [];
  }

  /** Files benbot changed here that aren't in the live repo yet. */
  pending(): string[] { return Object.keys(this.meta.dirty).sort(); }

  /** Where a live path lives in the stage (for checks' working directories). */
  map(p: string): string {
    const rel = path.relative(this.live, path.resolve(p));
    return rel.startsWith("..") || path.isAbsolute(rel) ? p : path.join(this.root, rel);
  }

  /** The repo's files: tracked and untracked, minus gitignored and denied ones (secrets, data). */
  private async listLive(): Promise<string[]> {
    let rels: string[];
    if (existsSync(path.join(this.live, ".git"))) {
      const r = await run(["git", "-c", "core.quotepath=off", "ls-files", "-z", "-co", "--exclude-standard"], this.live);
      if (!r.ok) throw new Error(`Couldn't list the repo's files: ${r.output}`);
      rels = r.output.split("\0").filter(Boolean);
    } else rels = await walk(this.live);
    return [...new Set([...rels, ...this.include])]
      .filter((rel) => !this.deny.some((re) => re.test(rel)))
      .filter((rel) => { try { return lstatSync(path.join(this.live, rel)).isFile(); } catch { return false; } }); // deleted, dirs, symlinks
  }

  /** Bring the stage up to date with the live repo, keeping benbot's own pending changes. Creates it the first time. */
  async sync(): Promise<void> {
    await fs.mkdir(this.root, { recursive: true });
    const saved = await fs.readFile(this.root + META, "utf8").then((t) => JSON.parse(t) as Meta).catch(() => null);
    if (saved) this.meta = saved;
    const files = await this.listLive();
    const keep = new Set(files);
    for (const rel of files) {
      if (rel in this.meta.dirty) continue;
      const src = path.join(this.live, rel), dst = path.join(this.root, rel);
      const [a, b] = await Promise.all([fs.readFile(src), readOr(dst)]);
      if (b && a.equals(b)) continue;
      await fs.mkdir(path.dirname(dst), { recursive: true });
      await fs.writeFile(dst, a);
    }
    // Deleted from the live repo since the last sync (and not something benbot is working on).
    for (const rel of this.meta.files) if (!keep.has(rel) && !(rel in this.meta.dirty)) await fs.rm(path.join(this.root, rel), { force: true });
    this.meta.files = files;
    await this.linkModules();
    // Generated dirs the checks need (e.g. Next's route types): symlinked, so they stay current. Tools still can't read them.
    for (const rel of this.links) {
      const src = path.join(this.live, rel), dst = path.join(this.root, rel);
      await fs.rm(dst, { recursive: true, force: true });
      if (!existsSync(src)) continue;
      await fs.mkdir(path.dirname(dst), { recursive: true });
      await fs.symlink(src, dst);
    }
    await this.save();
  }

  /** Call before an approved Edit/Write lands in the stage: remembers what the file was based on, for conflicts. */
  async edited(rel: string, before: string | null): Promise<void> {
    if (rel in this.meta.dirty) return;
    this.meta.dirty[rel] = before === null ? null : hash(before);
    await this.save();
  }

  /**
   * Copy the pending files into the live repo, each backed up first (one change group in the log). A file that also changed
   * in the live repo since benbot started on it isn't copied over the top: it's a conflict, and nothing is promoted.
   * Pending stays as it is until `done` (so a failed production build can be reverted and retried).
   */
  async promote(log: CodeLog, group: string, chat: string): Promise<{ files: string[]; conflicts: string[] }> {
    const files = this.pending();
    const conflicts: string[] = [];
    for (const rel of files) {
      const cur = await readOr(path.join(this.live, rel));
      if ((cur === null ? null : hash(cur)) !== this.meta.dirty[rel]) conflicts.push(rel);
    }
    if (conflicts.length) return { files: [], conflicts };
    for (const rel of files) {
      const dst = path.join(this.live, rel);
      await log.backup(group, chat, rel, dst);
      await fs.mkdir(path.dirname(dst), { recursive: true });
      // Write beside it, then rename: a watcher (next dev) never sees a half-written file.
      const tmp = `${dst}.benbot-${process.pid}.tmp`;
      await fs.copyFile(path.join(this.root, rel), tmp);
      await fs.rename(tmp, dst);
    }
    return { files, conflicts };
  }

  /** The promoted files are live: they're no longer pending. */
  async done(files: string[]): Promise<void> {
    for (const rel of files) delete this.meta.dirty[rel];
    await this.save();
  }

  /** Put these files back to their live content and drop benbot's pending changes to them (all files when omitted). */
  async reset(files: string[] = this.pending()): Promise<void> {
    for (const rel of files) {
      delete this.meta.dirty[rel];
      const src = await readOr(path.join(this.live, rel));
      const dst = path.join(this.root, rel);
      if (src === null) await fs.rm(dst, { force: true });
      else { await fs.mkdir(path.dirname(dst), { recursive: true }); await fs.writeFile(dst, src); }
    }
    await this.save();
  }

  private async save() { await fs.writeFile(this.root + META, JSON.stringify(this.meta)); }

  /** Each package's node_modules (the repo root's and its top-level folders'), as symlinks; links into the repo → the stage. */
  private async linkModules() {
    const dirs = ["", ...(await fs.readdir(this.live, { withFileTypes: true })).filter((d) => d.isDirectory() && !d.name.startsWith(".")).map((d) => d.name)];
    for (const d of dirs) {
      const src = path.join(this.live, d, "node_modules");
      if (!existsSync(src) || this.deny.some((re) => re.test(d))) continue;
      await this.mirror(src, path.join(this.root, d, "node_modules"));
    }
  }

  private intoStage(p: string): string | null {
    try {
      if (!lstatSync(p).isSymbolicLink()) return null;
      const real = realpathSync(p);
      const rel = path.relative(this.live, real);
      if (rel.startsWith("..") || path.isAbsolute(rel) || rel.split(path.sep).includes("node_modules")) return null;
      return path.join(this.root, rel);
    } catch { return null; }
  }

  private async mirror(src: string, dst: string, depth = 0) {
    await fs.rm(dst, { recursive: true, force: true }); // only symlinks in here; rm doesn't follow them
    await fs.mkdir(dst, { recursive: true });
    for (const name of await fs.readdir(src)) {
      const from = path.join(src, name), to = path.join(dst, name);
      const inner = this.intoStage(from);
      if (inner) { await fs.symlink(inner, to); continue; }
      // A scope (@types…) holding a link into the repo: mirror it one level down too.
      if (depth === 0 && name.startsWith("@") && (await fs.readdir(from).catch(() => [] as string[])).some((k) => this.intoStage(path.join(from, k)))) {
        await this.mirror(from, to, 1);
        continue;
      }
      await fs.symlink(from, to);
    }
  }
}

/** Without git: every file, skipping dependencies, build output and VCS dirs. */
async function walk(base: string, dir = base, out: string[] = []): Promise<string[]> {
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".git" || e.name.startsWith(".next")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await walk(base, p, out);
    else if (e.isFile()) out.push(toRel(base, p));
  }
  return out;
}

/** Remove stages untouched for `days` (their chats' pending changes go with them). */
export async function pruneStages(dir: string, days = 14) {
  const cutoff = Date.now() - days * 86_400_000;
  for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
    if (name.endsWith(META)) continue;
    const p = path.join(dir, name);
    const st = await fs.stat(p + META).catch(() => null);
    if (st && st.mtimeMs < cutoff) { await fs.rm(p, { recursive: true, force: true }).catch(() => {}); await fs.rm(p + META, { force: true }); }
  }
}
