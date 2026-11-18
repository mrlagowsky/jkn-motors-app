/**
 * Production supervisor (docs/INSTALL.md): npm run serve
 *
 * Runs the web server (next start) and the worker as two child processes from
 * the app folder, with the same environment (.env read once here, so both get
 * identical values), NODE_ENV=production. A child that stops is started again
 * (with a growing pause, at most a minute); output goes to the console and to
 * logs/web-YYYY-MM-DD.log and logs/worker-YYYY-MM-DD.log (kept 30 days).
 *
 * Before starting it refuses when the configuration is invalid, when a live
 * install has configuration errors (APP_URL not https, …; --force starts
 * anyway for a first local test) or when the database needs `npm run db:migrate`.
 *
 * Ctrl+C, closing the window or Windows shutdown stops both gracefully
 * (Windows can't deliver SIGTERM, so the children are asked over IPC).
 *
 *   npm run serve            npm run serve -- --force
 */
import { fork, type ChildProcess } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readdirSync, statSync, unlinkSync, type WriteStream } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { Pool } from "pg";

const ROOT = path.resolve(__dirname, "..");
process.chdir(ROOT);
try {
  process.loadEnvFile(".env");
} catch {
  // Variables may come from the service environment instead.
}
(process.env as Record<string, string>).NODE_ENV = "production";
process.env.JKN_SUPERVISOR = "1";

const LOG_DIR = path.join(ROOT, "logs");
const LOG_KEEP_DAYS = 30;
const STOP_GRACE_MS = 25_000;
const force = process.argv.includes("--force");

const stamp = () => new Date().toLocaleString("sv-SE", { timeZone: "Europe/Warsaw" });
const say = (line: string) => console.log(`[serve ${stamp()}] ${line}`);

async function preflight() {
  const { env, configProblems } = await import("@/server/env");
  let e;
  try {
    e = env();
  } catch (err) {
    throw new Error(`${err instanceof Error ? err.message : err}\nFix .env (see .env.example and docs/INSTALL.md) and start again.`);
  }
  const problems = configProblems();
  for (const p of problems) say(`configuration ${p.level}: ${p.detail}`);
  if (problems.some((p) => p.level === "error") && !force) {
    throw new Error("Configuration errors above: fix .env, or start with `npm run serve -- --force` for a local test only.");
  }

  const { migrationStatus } = await import("@/server/system/migrations");
  const pool = new Pool({ connectionString: e.DATABASE_URL, max: 1, connectionTimeoutMillis: 10_000 });
  try {
    // PostgreSQL may still be starting after a reboot: try for about two minutes.
    for (let attempt = 1; ; attempt++) {
      try {
        await pool.query("select 1");
        break;
      } catch (err) {
        if (attempt >= 24) throw new Error(`The database doesn't answer (${err instanceof Error ? err.message : err}). Is PostgreSQL running? Check DATABASE_URL.`);
        if (attempt === 1) say("waiting for the database…");
        await new Promise((r) => setTimeout(r, 5_000));
      }
    }
    const status = await migrationStatus(pool);
    const blocking = status.issues.filter((i) => i.level === "error");
    for (const i of status.issues) say(`migrations ${i.level}: ${i.detail}`);
    if (blocking.length) throw new Error("The database and this program version don't match (see above).");
    if (status.pending.length) {
      throw new Error(`The database needs ${status.pending.length} migration(s) (${status.pending.map((m) => m.tag).join(", ")}): run npm run db:migrate, then start again.`);
    }
  } finally {
    await pool.end();
  }
  return e;
}

// ---- Logs ----------------------------------------------------------------

const streams = new Map<string, { day: string; stream: WriteStream }>();

function logStream(name: string): WriteStream {
  const day = stamp().slice(0, 10);
  const open = streams.get(name);
  if (open?.day === day) return open.stream;
  open?.stream.end();
  const stream = createWriteStream(path.join(LOG_DIR, `${name}-${day}.log`), { flags: "a" });
  streams.set(name, { day, stream });
  return stream;
}

function pruneLogs() {
  const cutoff = Date.now() - LOG_KEEP_DAYS * 24 * 3_600_000;
  for (const f of readdirSync(LOG_DIR)) {
    if (!/^(web|worker|serve)-\d{4}-\d{2}-\d{2}\.log$/.test(f)) continue;
    const p = path.join(LOG_DIR, f);
    if (statSync(p).mtimeMs < cutoff) unlinkSync(p);
  }
}

function pipe(name: string, child: ChildProcess) {
  let rest = { out: "", err: "" };
  const handle = (kind: "out" | "err") => (chunk: Buffer) => {
    const text = rest[kind] + chunk.toString("utf8");
    const lines = text.split(/\r?\n/);
    rest = { ...rest, [kind]: lines.pop() ?? "" };
    for (const line of lines) {
      const out = `${stamp()} ${line}`;
      logStream(name).write(`${out}\n`);
      (kind === "err" ? process.stderr : process.stdout).write(`[${name}] ${line}\n`);
    }
  };
  child.stdout?.on("data", handle("out"));
  child.stderr?.on("data", handle("err"));
}

// ---- Children --------------------------------------------------------------

type Spec = { name: "web" | "worker"; module: string; args: string[]; execArgv: string[] };

const running = new Map<string, ChildProcess>();
let stopping = false;

function start(spec: Spec, delayMs = 2_000) {
  if (stopping) return;
  const startedAt = Date.now();
  const child = fork(spec.module, spec.args, {
    cwd: ROOT,
    env: process.env,
    execArgv: spec.execArgv,
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  running.set(spec.name, child);
  pipe(spec.name, child);
  say(`${spec.name} started (pid ${child.pid})`);
  child.on("exit", (code, signal) => {
    running.delete(spec.name);
    if (stopping) return;
    // A child that ran for a while gets a quick restart; one that keeps dying waits longer.
    const next = Date.now() - startedAt > 5 * 60_000 ? 2_000 : Math.min(delayMs * 2, 60_000);
    say(`${spec.name} stopped (${signal ?? `exit code ${code}`}); starting again in ${Math.round(next / 1000)} s`);
    setTimeout(() => start(spec, next), next);
  });
}

async function stopAll(reason: string) {
  if (stopping) return;
  stopping = true;
  say(`${reason}: stopping web and worker…`);
  const children = [...running.values()];
  for (const c of children) {
    try {
      c.send("jkn:shutdown");
    } catch {
      c.kill();
    }
  }
  const deadline = Date.now() + STOP_GRACE_MS;
  while (running.size > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 250));
  for (const c of running.values()) c.kill("SIGKILL");
  say("stopped");
  for (const { stream } of streams.values()) stream.end();
  process.exit(0);
}

async function main() {
  mkdirSync(LOG_DIR, { recursive: true });
  pruneLogs();
  setInterval(pruneLogs, 24 * 3_600_000).unref();

  const e = await preflight();
  const require = createRequire(path.join(ROOT, "package.json"));
  const nextBin = require.resolve("next/dist/bin/next");
  const worker = path.join(ROOT, "src", "worker", "index.ts");
  if (!existsSync(path.join(ROOT, ".next", "BUILD_ID"))) throw new Error("No production build: run npm run build first.");

  say(`JKN Motors: web on http://${e.BIND_HOST}:${e.PORT} (public address ${e.APP_URL}), logs in ${LOG_DIR}`);
  start({ name: "web", module: nextBin, args: ["start", "-H", e.BIND_HOST, "-p", String(e.PORT)], execArgv: [] });
  start({ name: "worker", module: worker, args: [], execArgv: ["--import", "tsx"] });

  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] as const) process.on(signal, () => void stopAll(signal));
}

main().catch((err: unknown) => {
  console.error(`[serve] ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
