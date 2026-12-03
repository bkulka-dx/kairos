// `npm run logs [-- options]`: print the app log (data/logs/*.jsonl: client + server console output and errors).
//   -f, --follow        keep printing new entries
//   -n, --lines N       how many recent entries (default 50)
//   -l, --level L       minimum level: debug | log | info | warn | error  (`--errors` = `--level error`)
//   -s, --src S         client | server
//   -q, --grep TEXT     only entries containing TEXT (message, stack or page)
//   --stack             print stacks (always printed for errors)
//   --full              whole messages and stacks (default: first lines / top frames)
//   --json              raw JSON lines
import fs from "node:fs";
import path from "node:path";

const LEVELS = ["debug", "log", "info", "warn", "error"];
const args = process.argv.slice(2);
const opt = { n: 50, level: "debug", src: "", q: "", follow: false, stack: false, full: false, json: false };
for (let i = 0; i < args.length; i++) {
  const a = args[i], v = () => args[++i];
  if (a === "-f" || a === "--follow") opt.follow = true;
  else if (a === "-n" || a === "--lines") opt.n = Number(v()) || 50;
  else if (a === "-l" || a === "--level") opt.level = v();
  else if (a === "--errors") opt.level = "error";
  else if (a === "-s" || a === "--src") opt.src = v();
  else if (a === "-q" || a === "--grep") opt.q = (v() || "").toLowerCase();
  else if (a === "--stack") opt.stack = true;
  else if (a === "--full") opt.full = true;
  else if (a === "--json") opt.json = true;
  else if (a === "-h" || a === "--help") { console.log(fs.readFileSync(new URL(import.meta.url), "utf8").split("\n").slice(0, 10).join("\n").replace(/^\/\/ ?/gm, "")); process.exit(0); }
  else { console.error(`Unknown option ${a} (try --help)`); process.exit(1); }
}
if (!LEVELS.includes(opt.level)) { console.error(`--level must be one of ${LEVELS.join(", ")}`); process.exit(1); }

const DIR = path.join(path.dirname(process.env.TASKS_FILE || path.join(process.cwd(), "data", "tasks.json")), "logs");
const min = LEVELS.indexOf(opt.level);
const tty = process.stdout.isTTY;
const c = (code, s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const COLOR = { debug: 90, log: 0, info: 36, warn: 33, error: 31 };

const keep = (e) => LEVELS.indexOf(e.level) >= min && (!opt.src || e.src === opt.src)
  && (!opt.q || `${e.msg}\n${e.stack ?? ""}\n${e.url ?? ""}`.toLowerCase().includes(opt.q));

function print(e) {
  if (opt.json) return console.log(JSON.stringify(e));
  const t = new Date(e.at);
  const time = `${t.toLocaleDateString("en-CA")} ${t.toLocaleTimeString("en-GB")}`;
  const src = e.src === "client" ? c(35, "client") : c(34, "server");
  const lvl = c(COLOR[e.level] ?? 0, e.level.toUpperCase().padEnd(5));
  const rep = e.n > 1 ? c(90, ` ×${e.n}`) : "";
  const where = e.url ? c(90, `  ${e.url}`) : "";
  const ctx = e.ctx ? c(90, `  ${JSON.stringify(e.ctx)}`) : "";
  const lines = e.msg.split("\n");
  const msg = opt.full || lines.length <= 4 ? e.msg : `${lines.slice(0, 4).join("\n")}\n${c(90, `    … ${lines.length - 4} more lines (--full)`)}`;
  console.log(`${c(90, time)} ${src} ${lvl} ${msg}${rep}${where}${ctx}`);
  if (e.stack && (opt.stack || e.level === "error")) {
    // Skip the stack's first line when it repeats the message; show the top frames unless --full.
    let fr = e.stack.split("\n").map((l) => l.trim()).filter(Boolean);
    if (fr[0] && e.msg.includes(fr[0])) fr = fr.slice(1);
    const more = !opt.full && fr.length > 6 ? fr.length - 6 : 0;
    if (more) fr = fr.slice(0, 6).concat(`… ${more} more frames (--full)`);
    if (fr.length) console.log(c(90, fr.map((l) => `    ${l}`).join("\n")));
  }
}

const files = () => (fs.existsSync(DIR) ? fs.readdirSync(DIR).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort() : []);
const parse = (line) => { try { return JSON.parse(line); } catch { return null; } };

// Newest N matching entries, reading files back from today until there are enough.
const all = files();
let out = [];
for (let i = all.length - 1; i >= 0 && out.length < opt.n; i--) {
  const got = fs.readFileSync(path.join(DIR, all[i]), "utf8").split("\n").map(parse).filter((e) => e && keep(e));
  out = got.concat(out);
}
if (!all.length) console.error(c(90, `No log yet in ${DIR}. It fills once the app runs (npm run dev).`));
out.slice(-opt.n).forEach(print);

if (opt.follow) {
  let file = all[all.length - 1], pos = file ? fs.statSync(path.join(DIR, file)).size : 0, rest = "";
  setInterval(() => {
    const latest = files().pop();
    if (!latest) return;
    if (latest !== file) { file = latest; pos = 0; rest = ""; } // new day
    const full = path.join(DIR, file);
    const size = fs.statSync(full).size;
    if (size < pos) pos = 0;
    if (size === pos) return;
    const fd = fs.openSync(full, "r");
    const b = Buffer.alloc(size - pos);
    fs.readSync(fd, b, 0, b.length, pos);
    fs.closeSync(fd);
    pos = size;
    const lines = (rest + b.toString("utf8")).split("\n");
    rest = lines.pop() ?? "";
    for (const l of lines) { const e = parse(l); if (e && keep(e)) print(e); }
  }, 500);
}
