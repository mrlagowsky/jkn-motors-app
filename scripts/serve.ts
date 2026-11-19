/**
 * Production supervisor (docs/INSTALL.md): npm run serve
 *
 * Owns the public port (BIND_HOST:PORT) from the moment it starts, with a
 * small front proxy (src/server/system/front-proxy.ts): while the app is up it
 * passes every request to the web server (next start on
 * 127.0.0.1:WEB_INTERNAL_PORT); while it is starting, restarting, in
 * maintenance mode or can't start, visitors get the bilingual "we're
 * updating" page (public/maintenance.html) instead of a connection error.
 *
 * Runs the web server and the worker as two child processes from the app
 * folder, with the same environment (.env, read again before every start so
 * a corrected file works without restarting this), NODE_ENV=production. A
 * child that stops is started again (with a growing pause, at most a minute);
 * output goes to the console and to logs/web-YYYY-MM-DD.log and
 * logs/worker-YYYY-MM-DD.log, the supervisor's own lines to
 * logs/serve-YYYY-MM-DD.log (kept 30 days).
 *
 * It never exits because the app can't start: configuration errors (APP_URL
 * not https, …; --force starts anyway for a first local test), a database
 * that doesn't answer yet or needs `npm run db:migrate`, or a missing build
 * are reported in run/status.json and the log ("blocked" / "waiting_db") and
 * checked again every 30 s (the database every 5 s).
 *
 * Controlled through files in run/ (src/server/system/supervisor-control.ts):
 * `npm run control -- status | restart | maintenance on|off | wait-ready`,
 * the admin's technical panel and the Windows scripts use the same files.
 *
 * Ctrl+C, closing the window or Windows shutdown stops both gracefully
 * (Windows can't deliver SIGTERM, so the children are asked over IPC).
 *
 *   npm run serve            npm run serve -- --force
 */
import { fork, type ChildProcess } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, type WriteStream } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import net from "node:net";
import path from "node:path";
import { Client } from "pg";
import { configProblems, env, resetEnvCache } from "../src/server/env";
import { FrontProxy, loadMaintenancePage } from "../src/server/system/front-proxy";
import { migrationStatus } from "../src/server/system/migrations";
import { readSupervisorStatus, supervisorAlive } from "../src/server/system/supervisor-control";
import { applyEnvFile, readEnvFile } from "./lib/env-file";
import { Supervisor, type ChildHandle, type PreflightResult } from "./lib/supervisor";

const ROOT = path.resolve(__dirname, "..");
process.chdir(ROOT);

const ENV_FILE = path.join(ROOT, ".env");
const LOG_DIR = path.join(ROOT, "logs");
const LOG_KEEP_DAYS = 30;
const BLOCKED_RETRY_MS = 30_000;
const DB_RETRY_MS = 5_000;
const PAGE_FILE = path.join(ROOT, "public", "maintenance.html");
const force = process.argv.includes("--force");

// The environment the supervisor was started with wins over .env (as with Node's --env-file).
const FORCED = { NODE_ENV: "production", JKN_SUPERVISOR: "1" } as const;
const baseEnv: Record<string, string | undefined> = { ...process.env, ...FORCED };
let fileKeys = new Set<string>();

function loadEnv(): string | null {
  let values: Record<string, string> | null;
  try {
    values = readEnvFile(ENV_FILE);
  } catch (err) {
    return `.env can't be read (${err instanceof Error ? err.message : err})`;
  }
  fileKeys = applyEnvFile({ target: process.env, base: baseEnv, previous: fileKeys, values });
  Object.assign(process.env, FORCED);
  resetEnvCache();
  return null;
}

// ---- Logs ----------------------------------------------------------------

const stamp = () => new Date().toLocaleString("sv-SE", { timeZone: "Europe/Warsaw" });
const streams = new Map<string, { day: string; stream: WriteStream }>();

function logStream(name: string): WriteStream {
  const day = stamp().slice(0, 10);
  const open = streams.get(name);
  if (open?.day === day) return open.stream;
  open?.stream.end();
  const stream = createWriteStream(path.join(LOG_DIR, `${name}-${day}.log`), { flags: "a" });
  stream.on("error", () => undefined);
  streams.set(name, { day, stream });
  return stream;
}

function say(line: string) {
  const at = stamp();
  console.log(`[serve ${at}] ${line}`);
  try {
    logStream("serve").write(`${at} ${line}\n`);
  } catch {
    // The console line is enough.
  }
}

function pruneLogs() {
  const cutoff = Date.now() - LOG_KEEP_DAYS * 24 * 3_600_000;
  try {
    for (const f of readdirSync(LOG_DIR)) {
      if (!/^(web|worker|serve)-\d{4}-\d{2}-\d{2}\.log$/.test(f)) continue;
      const p = path.join(LOG_DIR, f);
      if (statSync(p).mtimeMs < cutoff) unlinkSync(p);
    }
  } catch (err) {
    say(`old logs not pruned: ${err instanceof Error ? err.message : err}`);
  }
}

function pipe(name: string, child: ChildProcess) {
  const rest = { out: "", err: "" };
  const handle = (kind: "out" | "err") => (chunk: Buffer) => {
    const lines = (rest[kind] + chunk.toString("utf8")).split(/\r?\n/);
    rest[kind] = lines.pop() ?? "";
    for (const line of lines) {
      logStream(name).write(`${stamp()} ${line}\n`);
      (kind === "err" ? process.stderr : process.stdout).write(`[${name}] ${line}\n`);
    }
  };
  child.stdout?.on("data", handle("out"));
  child.stderr?.on("data", handle("err"));
}

// ---- Preflight -----------------------------------------------------------

const versionNow = () => {
  try {
    return (JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as { version: string }).version;
  } catch {
    return "unknown";
  }
};

/** Codes of a database that may simply not be up yet (after a reboot), as opposed to a wrong DATABASE_URL. */
const DB_NOT_YET = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "57P03"]);

function portFree(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, host, () => probe.close(() => resolve(true)));
  });
}

const reported = new Map<string, string>();
/** Log configuration and migration notes once per distinct set, not on every check. */
function reportOnce(topic: "configuration" | "migrations", lines: string[]) {
  const key = lines.join("\n");
  if (reported.get(topic) === key) return;
  reported.set(topic, key);
  for (const line of lines) say(`${topic} ${line}`);
}

let listenWarned = false;

async function preflight(): Promise<PreflightResult> {
  const blocked = (detail: string, retryMs = BLOCKED_RETRY_MS): PreflightResult => ({ ok: false, state: "blocked", detail, retryMs });

  if (!proxy.listening) {
    const problem = await listenPublic();
    if (problem) return blocked(problem, DB_RETRY_MS);
  }

  const envProblem = loadEnv();
  if (envProblem) return blocked(`${envProblem}. Fix it; the server checks again every 30 s.`);
  let e;
  try {
    e = env();
  } catch (err) {
    return blocked(`${err instanceof Error ? err.message : err}. Fix .env (see .env.example and docs/INSTALL.md); the server checks again every 30 s.`);
  }
  if (e.WEB_INTERNAL_PORT === e.PORT) {
    return blocked(`WEB_INTERNAL_PORT (${e.WEB_INTERNAL_PORT}) must differ from PORT: the supervisor listens on PORT and the web server behind it on WEB_INTERNAL_PORT. Fix .env.`);
  }
  if (!listenWarned && (e.PORT !== publicPort || e.BIND_HOST !== publicHost)) {
    listenWarned = true;
    say(`.env now says ${e.BIND_HOST}:${e.PORT}, but the supervisor listens on ${publicHost}:${publicPort}: restart the supervisor (the "JKN Motors" task) to move it.`);
  }

  const problems = configProblems();
  reportOnce("configuration", problems.map((p) => `${p.level}: ${p.detail}`));
  const errors = problems.filter((p) => p.level === "error");
  if (errors.length && !force) {
    return blocked(
      `Configuration errors: ${errors.map((p) => p.detail).join("; ")}. Fix .env (the server checks again every 30 s), or start with npm run serve -- --force for a local test only.`,
    );
  }

  if (!existsSync(path.join(ROOT, ".next", "BUILD_ID"))) {
    return blocked("No production build: run npm run build in the app folder; the server starts by itself once it exists.");
  }
  if (!(await portFree("127.0.0.1", e.WEB_INTERNAL_PORT))) {
    return blocked(`Port ${e.WEB_INTERNAL_PORT} (WEB_INTERNAL_PORT) on 127.0.0.1 is used by another program (an old web server still running?). Close it or pick another port in .env.`, DB_RETRY_MS);
  }

  const client = new Client({ connectionString: e.DATABASE_URL, connectionTimeoutMillis: 5_000 });
  client.on("error", () => undefined);
  try {
    try {
      await client.connect();
      await client.query("select 1");
    } catch (err) {
      const code = (err as { code?: string }).code ?? "";
      const message = err instanceof Error ? err.message : String(err);
      if (DB_NOT_YET.has(code) || /timeout|terminated|starting up/i.test(message)) {
        return { ok: false, state: "waiting_db", detail: `The database doesn't answer yet (${message}). Is PostgreSQL running? The server checks again every 5 s.`, retryMs: DB_RETRY_MS };
      }
      return blocked(`The database refused the connection (${message}). Check DATABASE_URL in .env.`);
    }
    const status = await migrationStatus(client);
    reportOnce("migrations", status.issues.map((i) => `${i.level}: ${i.detail}`));
    const blocking = status.issues.filter((i) => i.level === "error");
    if (blocking.length) return blocked(`The database and this program version don't match: ${blocking.map((i) => i.detail).join(" ")}`);
    if (status.pending.length) {
      return blocked(
        `The database needs ${status.pending.length} migration(s) (${status.pending.map((m) => m.tag).join(", ")}): run npm run db:migrate in the app folder; the server starts by itself afterwards.`,
      );
    }
  } catch (err) {
    return blocked(`Database check failed: ${err instanceof Error ? err.message : err}`);
  } finally {
    await client.end().catch(() => undefined);
  }

  proxy.setPage(loadMaintenancePage(PAGE_FILE, say));
  say(`JKN Motors ${versionNow()}: public address ${e.APP_URL}, web server on 127.0.0.1:${e.WEB_INTERNAL_PORT} behind http://${publicHost}:${publicPort}`);
  return { ok: true, internalPort: e.WEB_INTERNAL_PORT, version: versionNow() };
}

// ---- Children --------------------------------------------------------------

const requireFromApp = createRequire(path.join(ROOT, "package.json"));

function spawnChild(name: "web" | "worker", internalPort: number, events: { onExit(code: number | null, signal: string | null): void; onMessage(m: unknown): void }): ChildHandle {
  const child =
    name === "web"
      ? fork(requireFromApp.resolve("next/dist/bin/next"), ["start", "-H", "127.0.0.1", "-p", String(internalPort)], {
          cwd: ROOT,
          env: process.env,
          // Not the supervisor's own tsx loader flags.
          execArgv: [],
          stdio: ["ignore", "pipe", "pipe", "ipc"],
        })
      : fork(path.join(ROOT, "src", "worker", "index.ts"), [], {
          cwd: ROOT,
          env: process.env,
          execArgv: ["--import", "tsx"],
          stdio: ["ignore", "pipe", "pipe", "ipc"],
        });
  pipe(name, child);
  // Sending to a child that just died must not take the supervisor down with it.
  child.on("error", (err) => say(`${name}: ${err.message}`));
  child.on("message", (message) => events.onMessage(message));
  child.on("exit", (code, signal) => events.onExit(code, signal));
  return {
    pid: child.pid ?? null,
    shutdown() {
      // src/instrumentation.ts (web) and src/worker/index.ts stop gracefully on this message.
      if (child.connected) child.send("jkn:shutdown", (err) => (err ? child.kill() : undefined));
      else child.kill();
    },
    kill() {
      child.kill("SIGKILL");
    },
  };
}

/** The web server is up once it answers its build id (no database involved). */
function probeWeb(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port, path: "/api/health/build", agent: false, timeout: 2_000 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(false));
  });
}

// ---- Start -----------------------------------------------------------------

/** Lenient: the public port must open before .env is validated (an invalid PORT falls back to 3000). */
function portOf(value: string | undefined, fallback: number) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 && n < 65_536 ? n : fallback;
}

loadEnv();
const publicHost = process.env.BIND_HOST?.trim() || "127.0.0.1";
const publicPort = portOf(process.env.PORT, 3000);

const supervisor = new Supervisor(
  { preflight, spawn: spawnChild, probeWeb, log: say },
  { port: publicPort, internalPort: portOf(process.env.WEB_INTERNAL_PORT, 3001), version: versionNow() },
);

const proxy = new FrontProxy({
  upstreamPort: () => supervisor.currentInternalPort(),
  gate: () => supervisor.gate(),
  page: loadMaintenancePage(PAGE_FILE),
  log: say,
});

let listenProblemLogged = "";
async function listenPublic(): Promise<string | null> {
  try {
    await proxy.listen(publicPort, publicHost);
    say(`listening on http://${publicHost}:${publicPort} (the maintenance page until the app is ready)`);
    listenProblemLogged = "";
    return null;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    const problem =
      code === "EADDRINUSE"
        ? `Port ${publicPort} on ${publicHost} is used by another program (an old server still running?). Close it; the server tries again every 5 s.`
        : `Can't listen on ${publicHost}:${publicPort}: ${err instanceof Error ? err.message : err}`;
    if (problem !== listenProblemLogged) say(problem);
    listenProblemLogged = problem;
    return problem;
  }
}

let exiting = false;
async function shutdown(reason: string, exitCode = 0) {
  if (exiting) return;
  exiting = true;
  // New connections are refused from here; requests in flight finish while web and worker stop.
  proxy.stopListening();
  await supervisor.stop(reason);
  proxy.destroy();
  say("stopped");
  await Promise.all([...streams.values()].map(({ stream }) => new Promise<void>((resolve) => stream.end(resolve))));
  process.exit(exitCode);
}

/** A visitor's connection dropped at an awkward moment: not a reason to take the public port down. */
const DROPPED_CONNECTION = new Set(["ECONNRESET", "EPIPE", "ECONNABORTED", "ERR_STREAM_PREMATURE_CLOSE", "ERR_STREAM_DESTROYED"]);
process.on("uncaughtException", (err: NodeJS.ErrnoException) => {
  say(`unexpected error: ${err.stack ?? err.message}`);
  if (err.code && DROPPED_CONNECTION.has(err.code)) return;
  // Anything else: stop cleanly; Task Scheduler starts the supervisor again.
  void shutdown("unexpected error", 1);
});

async function main() {
  mkdirSync(LOG_DIR, { recursive: true });
  const other = readSupervisorStatus();
  if (supervisorAlive(other) && other.pid !== process.pid) {
    console.error(`[serve] Already running (pid ${other.pid}, state ${other.state}). Use npm run control -- status / restart.`);
    process.exit(1);
  }
  pruneLogs();
  setInterval(pruneLogs, 24 * 3_600_000).unref();
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] as const) process.on(signal, () => void shutdown(signal));

  say(`supervisor started (pid ${process.pid}${force ? ", --force" : ""}), logs in ${LOG_DIR}`);
  await listenPublic();
  supervisor.start();
}

main().catch((err: unknown) => {
  console.error(`[serve] ${err instanceof Error ? (err.stack ?? err.message) : err}`);
  process.exit(1);
});
