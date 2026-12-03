// `npm run dev`:  free the port (stop any running instance), then start the dev server with hot reloading (Turbopack HMR).
// `npm run prod`: free the port, then build and start the optimized production server (no HMR).
import { execSync, spawn } from "node:child_process";

const PORT = process.env.PORT || "3000";
const sh = (cmd) => { try { return execSync(cmd, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return ""; } };
const pids = () => sh(`lsof -ti tcp:${PORT} -sTCP:LISTEN`).split("\n").filter(Boolean);

const running = pids();
if (running.length) {
  for (const pid of running) console.log(`▸ Stopping ${sh(`ps -o comm= -p ${pid}`) || "process"} (pid ${pid}) on port ${PORT}`);
  sh(`kill ${running.join(" ")}`);
  for (let i = 0; i < 50 && pids().length; i++) await new Promise((r) => setTimeout(r, 100));
  if (pids().length) { console.log("▸ Still running, forcing it to stop"); sh(`kill -9 ${pids().join(" ")}`); }
}

const prod = process.argv.includes("--prod");
if (prod) {
  console.log("▸ Building…");
  execSync("npx next build", { stdio: "inherit" });
}
// Bind to this machine only by default (the app has no login and can hold customer DX data). HOST=0.0.0.0 opts back in to LAN access.
const HOST = process.env.HOST || "127.0.0.1";
console.log(`▸ Starting ${prod ? "production" : "dev (hot reload)"} server on http://localhost:${PORT}${HOST !== "127.0.0.1" ? ` (listening on ${HOST})` : ""}`);
// Run Next directly (no npx layer) in its own process group, so a stop signal reaches the server and everything it started.
const app = spawn(process.execPath, ["node_modules/next/dist/bin/next", prod ? "start" : "dev", "-H", HOST, "-p", PORT], { stdio: "inherit", detached: true });
const group = (sig) => { try { process.kill(-app.pid, sig); } catch {} };
let stopping = false;
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => {
  // Second Ctrl+C, or a clean shutdown that takes over 5s (open connections, timers): force it.
  if (stopping) { console.log("\n▸ Forcing stop"); group("SIGKILL"); process.exit(130); }
  stopping = true;
  console.log("\n▸ Stopping server… (Ctrl+C again to force)");
  group("SIGTERM");
  setTimeout(() => { group("SIGKILL"); process.exit(130); }, 5000).unref();
});
process.on("exit", () => group("SIGKILL")); // never leave an orphaned server holding the port
app.on("exit", (code) => process.exit(code ?? 0));
