import { randomBytes } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { recordAudit } from "../audit/log";
import { assertAdmin, assertRecentMfa, auditContext, type Actor } from "../authz/actor";
import { now } from "../clock";
import { db, getPool } from "../db/client";
import { env } from "../env";
import { validationError, type FieldIssue } from "../errors";
import { storageRoot } from "../media/storage";
import { getSettings } from "../settings/service";
import type { Queryable } from "./migrations";
import { getSystemState, setSystemState, type BackupConfigState } from "./state";

/**
 * Where, when and how many backups (Panel techniczny → Kopie zapasowe).
 *
 * BACKUP_DIR, BACKUP_KEEP and BACKUP_DAILY_AT in .env are the initial default;
 * once an admin saves the form, the row in system_state ("backup.config")
 * wins. backupConfig() is the one resolver: the backup itself (folder,
 * retention, second copy), Stan systemu, the worker's schedule and the
 * db:backup / db:restore scripts all read it. Changes need no restart: every
 * backup reads it when it starts, and the worker re-reads the time every minute.
 */

export const BACKUP_KEEP_MIN = 1;
export const BACKUP_KEEP_MAX = 365;
/** Europe/Warsaw "HH:MM", as BACKUP_DAILY_AT. */
export const BACKUP_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** How long the save waits for a folder to answer (a USB disk unplugged, a NAS that is off). */
export const FOLDER_PROBE_TIMEOUT_MS = 15_000;

export type BackupConfig = {
  /** Absolute folder for the backups. */
  dir: string;
  /** How many backups to keep in `dir`. */
  keep: number;
  /** "HH:MM" (Europe/Warsaw) or "off". */
  dailyAt: string;
  /** Second copy ("Kopia dodatkowa") of every good backup, or null: off. */
  mirrorDir: string | null;
  mirrorKeep: number;
  /** "env": nothing saved in the panel yet, .env applies; "panel": saved in Panel techniczny. */
  source: "env" | "panel";
  updatedAt: string | null;
  updatedBy: string | null;
};

/** What the form sends. Numbers may be NaN (not a number typed). */
export type BackupConfigInput = {
  dir: string;
  keep: number;
  dailyAt: string;
  /** Empty or null: no second copy. */
  mirrorDir: string | null;
  mirrorKeep: number;
};

const keepInRange = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= BACKUP_KEEP_MIN && n <= BACKUP_KEEP_MAX;
const isTime = (v: unknown): v is string => typeof v === "string" && (v === "off" || BACKUP_TIME.test(v));

/** The defaults from .env, in effect until the first save in the panel. */
export function envBackupConfig(): BackupConfig {
  const e = env();
  return {
    dir: path.resolve(e.BACKUP_DIR),
    keep: e.BACKUP_KEEP,
    dailyAt: e.BACKUP_DAILY_AT,
    mirrorDir: null,
    mirrorKeep: Math.min(e.BACKUP_KEEP, BACKUP_KEEP_MAX),
    source: "env",
    updatedAt: null,
    updatedBy: null,
  };
}

/**
 * The config in effect for a stored row (or null: none saved). A stored field
 * that no longer validates falls back to its .env default alone (logged), like
 * the settings registry does.
 */
export function resolveBackupConfig(stored: unknown): BackupConfig {
  const base = envBackupConfig();
  if (!stored || typeof stored !== "object") return base;
  const s = stored as Partial<Record<keyof BackupConfigState, unknown>>;
  const invalid: string[] = [];
  function pick<T>(key: keyof BackupConfigState, ok: (v: unknown) => v is T, fallback: T): T {
    const v = s[key];
    if (ok(v)) return v;
    invalid.push(key);
    return fallback;
  }
  const config: BackupConfig = {
    dir: pick("dir", (v): v is string => typeof v === "string" && isAbsoluteFolder(v), base.dir),
    keep: pick("keep", keepInRange, base.keep),
    dailyAt: pick("dailyAt", isTime, base.dailyAt),
    mirrorDir: pick("mirrorDir", (v): v is string | null => v === null || (typeof v === "string" && isAbsoluteFolder(v)), null),
    mirrorKeep: pick("mirrorKeep", keepInRange, base.mirrorKeep),
    source: "panel",
    updatedAt: typeof s.updatedAt === "string" ? s.updatedAt : null,
    // A users.id: anything else would break the lookup of the name shown in the panel.
    updatedBy: typeof s.updatedBy === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s.updatedBy) ? s.updatedBy : null,
  };
  if (invalid.length > 0) console.warn(`[backup] system_state "backup.config": ${invalid.join(", ")} not valid, using the .env default for it`);
  return config;
}

/**
 * The backup config in effect. `conn` is any pg connection (default: the app
 * pool); db:restore passes its own so it adds no other connection. A database
 * without the system_state table yet (a new computer before the restore) has
 * no saved config: .env applies.
 */
export async function backupConfig(conn: Queryable = getPool()): Promise<BackupConfig> {
  const { rows: table } = await conn.query<{ ok: boolean }>("select to_regclass('public.system_state') is not null as ok");
  if (!table[0]?.ok) return envBackupConfig();
  const { rows } = await conn.query<{ value: unknown }>("select value from public.system_state where key = 'backup.config'");
  return resolveBackupConfig(rows[0]?.value ?? null);
}

// --- Paths -------------------------------------------------------------------

const pathFor = (platform: NodeJS.Platform) => (platform === "win32" ? path.win32 : path.posix);

/**
 * A full folder path: "D:\JKN\kopie" or a UNC share "\\NAS\kopie" on Windows,
 * "/srv/kopie" elsewhere. "D:kopie", "\kopie" (relative to a drive) and
 * device paths ("\\?\…", "\\.\…") are not.
 */
export function isAbsoluteFolder(p: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform === "win32") return /^[a-zA-Z]:[\\/]/.test(p) || /^[\\/]{2}[^\\/?.][^\\/]*[\\/]+[^\\/]+/.test(p);
  return p.startsWith("/");
}

/** One spelling of a folder: separators, "..", trailing separators (and letter case on Windows, for comparing). */
function comparable(p: string, platform: NodeJS.Platform): string {
  const resolved = pathFor(platform).resolve(p);
  return platform === "win32" ? resolved.toLowerCase() : resolved;
}

/** `child` is `parent` itself or somewhere below it. */
export function isInsideFolder(child: string, parent: string, platform: NodeJS.Platform = process.platform): boolean {
  const c = comparable(child, platform);
  const p = comparable(parent, platform);
  if (c === p) return true;
  const sep = pathFor(platform).sep;
  return c.startsWith(p.endsWith(sep) ? p : p + sep);
}

/** Both folders are on the same disk (drive letter or network share): a second copy there doesn't survive a dead disk. */
export function sameDisk(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
  // Elsewhere every disk hangs under one "/": no way to tell from the path.
  if (platform !== "win32") return false;
  const root = (p: string) => comparable(path.win32.parse(path.win32.resolve(p)).root, platform);
  return root(a) === root(b);
}

/** The answer of `promise`, or `fallback` when it takes longer than `ms` (the work itself is not cancelled). */
export function withTimeout<T, F>(promise: Promise<T>, ms: number, fallback: F): Promise<T | F> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<F>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// --- Validation --------------------------------------------------------------

export type BackupConfigIssueCode =
  | "required"
  | "not_absolute"
  | "inside_app"
  | "inside_storage"
  | "same_as_main"
  | "not_writable"
  | "unreachable"
  | "keep_range"
  | "time_invalid";

/** The folders a backup folder must stay out of: an update or reinstall replaces the app folder; STORAGE_DIR is what gets backed up. */
export type ProtectedFolders = { appDir: string; storageDir: string };

function folderIssue(value: string, folders: ProtectedFolders, platform: NodeJS.Platform): BackupConfigIssueCode | null {
  if (!value) return "required";
  if (!isAbsoluteFolder(value, platform)) return "not_absolute";
  if (isInsideFolder(value, folders.appDir, platform)) return "inside_app";
  if (isInsideFolder(value, folders.storageDir, platform)) return "inside_storage";
  return null;
}

/**
 * The checks that need no disk: full paths outside the app folder and
 * STORAGE_DIR, two different folders, numbers and the time in range.
 * Returns the cleaned-up value (folders normalised) and the issues.
 */
export function checkBackupConfig(
  input: BackupConfigInput,
  folders: ProtectedFolders,
  platform: NodeJS.Platform = process.platform,
): { value: Omit<BackupConfigState, "updatedAt" | "updatedBy">; issues: (FieldIssue & { code: BackupConfigIssueCode })[] } {
  const p = pathFor(platform);
  const issues: (FieldIssue & { code: BackupConfigIssueCode })[] = [];
  const dir = input.dir.trim();
  const mirror = (input.mirrorDir ?? "").trim();

  const dirIssue = folderIssue(dir, folders, platform);
  if (dirIssue) issues.push({ field: "dir", code: dirIssue });
  const mirrorIssue = mirror ? folderIssue(mirror, folders, platform) : null;
  if (mirrorIssue) issues.push({ field: "mirrorDir", code: mirrorIssue });
  else if (mirror && !dirIssue && (isInsideFolder(mirror, dir, platform) || isInsideFolder(dir, mirror, platform))) {
    issues.push({ field: "mirrorDir", code: "same_as_main" });
  }
  if (!keepInRange(input.keep)) issues.push({ field: "keep", code: "keep_range" });
  if (mirror && !keepInRange(input.mirrorKeep)) issues.push({ field: "mirrorKeep", code: "keep_range" });
  if (!isTime(input.dailyAt)) issues.push({ field: "dailyAt", code: "time_invalid" });

  return {
    value: {
      dir: dirIssue ? dir : p.resolve(dir),
      keep: input.keep,
      dailyAt: input.dailyAt,
      mirrorDir: mirror ? (mirrorIssue ? mirror : p.resolve(mirror)) : null,
      // Kept (and validated) only with a second copy; otherwise the last good value or the default.
      mirrorKeep: keepInRange(input.mirrorKeep) ? input.mirrorKeep : envBackupConfig().mirrorKeep,
    },
    issues,
  };
}

/**
 * Can this process create the folder and write a file into it? A probe file
 * is written and removed. On the server the web app and the worker run as the
 * same account (SYSTEM), so this answers for the backups too.
 */
export async function probeFolder(dir: string, timeoutMs = FOLDER_PROBE_TIMEOUT_MS): Promise<"not_writable" | "unreachable" | null> {
  const attempt = (async () => {
    await mkdir(dir, { recursive: true });
    const probe = path.join(dir, `.jkn-write-test-${randomBytes(4).toString("hex")}.tmp`);
    await writeFile(probe, "JKN Motors: write test, safe to delete\n");
    await rm(probe, { force: true });
    return null;
  })().catch((err: unknown) => {
    console.warn(`[backup] folder ${dir} is not writable: ${err instanceof Error ? err.message : String(err)}`);
    return "not_writable" as const;
  });
  return withTimeout(attempt, timeoutMs, "unreachable" as const);
}

/** What the audit log keeps of a config (no timestamps: the audit row has its own). */
function auditView(c: BackupConfig | BackupConfigState) {
  return { dir: c.dir, keep: c.keep, dailyAt: c.dailyAt, mirrorDir: c.mirrorDir, mirrorKeep: c.mirrorKeep, ...("source" in c ? { source: c.source } : {}) };
}

/**
 * Save Kopie zapasowe (admin, 2FA confirmed recently). Validates the paths,
 * creates both folders and writes a test file into each, then stores the
 * config with an audit row in the same transaction. Takes effect without a
 * restart: the next backup reads it, the worker reschedules within a minute.
 */
export async function saveBackupConfig(actor: Actor, input: BackupConfigInput, folders?: ProtectedFolders): Promise<BackupConfig> {
  assertAdmin(actor);
  const { stepUpMinutes } = await getSettings("auth");
  assertRecentMfa(actor, stepUpMinutes);

  const { value, issues } = checkBackupConfig(input, folders ?? { appDir: process.cwd(), storageDir: storageRoot() });
  // Only folders that passed the path checks are created and written to.
  const probe = (field: "dir" | "mirrorDir", dir: string | null) =>
    dir && !issues.some((i) => i.field === field) ? probeFolder(dir).then((code) => (code ? [{ field, code }] : [])) : Promise.resolve([]);
  const probed = await Promise.all([probe("dir", value.dir), probe("mirrorDir", value.mirrorDir)]);
  issues.push(...probed.flat());
  if (issues.length > 0) throw validationError(issues);

  return db.transaction(async (tx) => {
    const before = resolveBackupConfig(await getSystemState("backup.config", tx));
    const next: BackupConfigState = { ...value, updatedAt: now().toISOString(), updatedBy: actor.user.id };
    await setSystemState("backup.config", next, tx);
    await recordAudit(tx, auditContext(actor), {
      entity: "system",
      entityId: "backup.config",
      action: "backup_config",
      before: auditView(before),
      after: auditView(next),
    });
    return resolveBackupConfig(next);
  });
}
