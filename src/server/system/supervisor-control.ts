import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * The contract between the production supervisor (`npm run serve`,
 * scripts/serve.ts), the admin's technical panel, `npm run control` and the
 * Windows scripts (scripts/windows/*.ps1). Plain files in RUN_DIR, so only
 * someone who can write to the app folder can control the server — there is
 * no network control port.
 *
 *   run/status.json        written by the supervisor (SupervisorStatus): at
 *                          least every STATUS_WRITE_MS and on every change
 *   run/restart.request    ask for a restart of web + worker (RestartRequest);
 *                          the supervisor deletes it when it acts on it
 *   run/maintenance.flag   while it exists, web + worker are stopped and every
 *                          request gets the maintenance page (MaintenanceFlag);
 *                          deleting it starts them again (after the preflight)
 *
 * The supervisor itself never stops for these: it keeps the public port open
 * and answers with the maintenance page while the app is down, restarting or
 * being updated.
 *
 * Importable from the web app, the worker and scripts: no next/* imports.
 */

/** `<app folder>/run`; JKN_RUN_DIR overrides it (tests). */
export function runDir(): string {
  return path.resolve(process.env.JKN_RUN_DIR ?? path.join(process.cwd(), "run"));
}

export const statusFile = () => path.join(runDir(), "status.json");
export const restartFile = () => path.join(runDir(), "restart.request");
export const maintenanceFile = () => path.join(runDir(), "maintenance.flag");

/** The supervisor rewrites status.json at least this often. */
export const STATUS_WRITE_MS = 2_000;
/** Older than this, status.json no longer describes a running supervisor. */
export const STATUS_STALE_MS = 10_000;

export type SupervisorState =
  /** Started, checking configuration. */
  | "starting"
  /** PostgreSQL doesn't answer yet (after a reboot). */
  | "waiting_db"
  /** Can't start the app: configuration errors, pending migrations, no build. `detail` says why; retried. */
  | "blocked"
  /** maintenance.flag exists: web + worker stopped on purpose. */
  | "maintenance"
  /** Web + worker started; the web is "ready" once it answers. */
  | "running"
  /** A restart was requested: stopping and starting web + worker. */
  | "restarting"
  /** The supervisor itself is stopping (Ctrl+C, task stopped, Windows shutdown). */
  | "stopping";

export type ChildStatus = {
  pid: number | null;
  state: "starting" | "ready" | "stopped" | "crashed";
  /** ISO time of the last state change. */
  since: string;
  /** Unplanned restarts since the supervisor started. */
  restarts: number;
};

export type SupervisorStatus = {
  pid: number;
  /** package.json version of the program the supervisor started. */
  version: string;
  startedAt: string;
  updatedAt: string;
  state: SupervisorState;
  /** Plain-English reason for "blocked" / "waiting_db" / "maintenance"; null otherwise. */
  detail: string | null;
  /** The public port (the supervisor's proxy) and the web server's internal one. */
  port: number;
  internalPort: number;
  web: ChildStatus;
  worker: ChildStatus;
  lastRestartAt: string | null;
  lastRestartReason: string | null;
};

export type RestartRequest = { at: string; reason: string; by: string | null };
export type MaintenanceFlag = { at: string; reason: string; by: string | null };

/** Write a file in RUN_DIR atomically (temp file + rename), so readers never see half of it. */
export function writeRunFile(file: string, value: unknown) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2));
  renameSync(tmp, file);
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

export function readSupervisorStatus(): SupervisorStatus | null {
  return readJson<SupervisorStatus>(statusFile());
}

/** True when the process still exists (signal 0 only checks; works on Windows too). */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: it exists but belongs to another account (the SYSTEM task, seen by a normal user).
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** A supervisor is running when its status is fresh and its process exists. */
export function supervisorAlive(status: SupervisorStatus | null, nowMs = Date.now()): status is SupervisorStatus {
  if (!status) return false;
  if (nowMs - new Date(status.updatedAt).getTime() > STATUS_STALE_MS) return false;
  return processAlive(status.pid);
}

/** Ask the running supervisor to restart web + worker. Returns false when no supervisor is running (nothing written). */
export function requestRestart(reason: string, by: string | null = null): boolean {
  if (!supervisorAlive(readSupervisorStatus())) return false;
  const request: RestartRequest = { at: new Date().toISOString(), reason, by };
  writeRunFile(restartFile(), request);
  return true;
}

export function readRestartRequest(): RestartRequest | null {
  return existsSync(restartFile()) ? (readJson<RestartRequest>(restartFile()) ?? { at: new Date().toISOString(), reason: "restart requested", by: null }) : null;
}

export function clearRestartRequest() {
  rmSync(restartFile(), { force: true });
}

export function readMaintenance(): MaintenanceFlag | null {
  return existsSync(maintenanceFile()) ? (readJson<MaintenanceFlag>(maintenanceFile()) ?? { at: new Date().toISOString(), reason: "maintenance", by: null }) : null;
}

/** Maintenance on: the supervisor stops web + worker and shows the maintenance page; off: it starts them again. */
export function setMaintenance(on: boolean, reason = "maintenance", by: string | null = null) {
  if (on) writeRunFile(maintenanceFile(), { at: new Date().toISOString(), reason, by } satisfies MaintenanceFlag);
  else rmSync(maintenanceFile(), { force: true });
}
