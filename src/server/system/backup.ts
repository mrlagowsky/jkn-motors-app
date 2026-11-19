import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { copyFile, lstat, mkdir, readdir, readFile, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { warsawClock, warsawDay, warsawTime } from "@/lib/calendar";
import { env } from "../env";
import { storageRoot } from "../media/storage";
import { backupConfig, type BackupConfig } from "./backup-config";
import { keyFingerprint } from "./keycheck";
import { databaseInfo, describeLocale, migrationStatus, type Queryable } from "./migrations";
import { setSystemState, type BackupLast, type BackupMirrorResult, type InstallationState } from "./state";

/**
 * Backups: `npm run db:backup`, the worker's daily run and the admin's manual
 * run all write one jkn-backup-YYYY-MM-DD_HHmm.tar.gz into the backup folder with
 *   manifest.json   program version, last migration, SESSION_SECRET check, row counts
 *   database.dump   pg_dump of the whole database (public, drizzle and pgboss,
 *                   so queued messages and media jobs survive), custom format
 *   storage/        a copy of the whole STORAGE_DIR: media/ and uploads/
 *                   (videos that were never converted live only in uploads/)
 * and keep the newest `keep` of them; with a second-copy folder set, the
 * archive is then copied there too ("Kopia dodatkowa"). Folder, retention,
 * time and second copy come from backupConfig() (Panel techniczny → Kopie
 * zapasowe; until the first save, BACKUP_* in .env). `npm run db:restore`
 * (scripts/restore.ts) puts one back. A backup is useless without the same
 * SESSION_SECRET, which lives in .env, not in the backup.
 */

export const MANIFEST_TABLES = ["users", "vehicles", "visits", "service_items", "media_assets", "consents", "audit_log"] as const;

export type BackupManifest = {
  format: 1;
  app: "jkn-motors-app";
  /** package.json version of the program that wrote it. */
  version: string;
  createdAt: string;
  installationId: string | null;
  /** keyFingerprint() of the SESSION_SECRET the data belongs to: a restore needs the same secret. */
  keyCheck: string;
  /** Newest applied migration (journal tag); null when the program that wrote it didn't know it. */
  lastMigration: string | null;
  /** Its timestamp (the journal's `when`), to compare with the restoring program's migrations. */
  lastMigrationAt: number | null;
  pgServerVersion: string;
  database: { name: string; encoding: string; locale: string };
  /** Rows per key table in the dump (null: no such table), checked after a restore. */
  counts: Record<string, number | null>;
  storage: { files: number; bytes: number };
  /** Push subscriptions only work with the same VAPID keys (kept in .env, like SESSION_SECRET). */
  vapidPublicKey: string | null;
};

/**
 * BACKUP_DIR from .env only: the initial default. The folder in effect is
 * `(await backupConfig()).dir` (src/server/system/backup-config.ts), which the
 * admin may have changed in Panel techniczny.
 * @deprecated Use backupConfig().
 */
export function backupDir(): string {
  return path.resolve(env().BACKUP_DIR);
}

const BACKUP_NAME = /^jkn-backup-(\d{4}-\d{2}-\d{2})_(\d{2})(\d{2})(?:-(\d+))?\.tar\.gz$/;

/** jkn-backup-YYYY-MM-DD_HHmm.tar.gz in Warsaw time; `seq` > 1 when that minute already has one. */
export function backupFileName(at: Date, seq = 1): string {
  return `jkn-backup-${stampOf(at)}${seq > 1 ? `-${seq}` : ""}.tar.gz`;
}

function stampOf(at: Date) {
  return `${warsawDay(at)}_${warsawClock(at).replace(":", "")}`;
}

export function parseBackupName(name: string): { day: string; clock: string; seq: number } | null {
  const m = BACKUP_NAME.exec(name);
  return m ? { day: m[1], clock: `${m[2]}:${m[3]}`, seq: m[4] ? Number(m[4]) : 1 } : null;
}

type Parsed = NonNullable<ReturnType<typeof parseBackupName>>;
const newestFirst = (a: Parsed, b: Parsed) => `${b.day} ${b.clock}`.localeCompare(`${a.day} ${a.clock}`) || b.seq - a.seq;

/** The backup files beyond the newest `keep`. Files not named like a backup are never touched. */
export function backupsToDelete(names: string[], keep: number): string[] {
  return names
    .flatMap((name) => {
      const parsed = parseBackupName(name);
      return parsed ? [{ name, parsed }] : [];
    })
    .sort((a, b) => newestFirst(a.parsed, b.parsed))
    .slice(Math.max(keep, 0))
    .map((b) => b.name);
}

/**
 * The full path of backup `name` in `folder`, or null unless `name` is exactly
 * a backup file name (no folders, no "..", nothing else): safe for a name
 * that came from a request.
 */
export function backupFilePath(folder: string, name: string): string | null {
  if (!parseBackupName(name)) return null;
  const root = path.resolve(folder);
  const file = path.resolve(root, name);
  return path.dirname(file) === root ? file : null;
}

/** Backup `name` in `folder` when it exists as a regular file (not a folder, not a link), else null. */
export async function findBackupFile(folder: string, name: string): Promise<{ path: string; bytes: number } | null> {
  const file = backupFilePath(folder, name);
  if (!file) return null;
  const info = await lstat(file).catch(() => null);
  return info?.isFile() ? { path: file, bytes: info.size } : null;
}

export type BackupFile = { file: string; bytes: number; at: string };

/** The backup files in `dir`, newest first (none when the folder doesn't exist). */
export async function listBackups(dir: string): Promise<BackupFile[]> {
  const found: { file: string; bytes: number; at: string; parsed: Parsed }[] = [];
  for (const name of await fileNames(dir)) {
    const parsed = parseBackupName(name);
    const info = parsed && (await stat(path.join(dir, name)).catch(() => null));
    if (parsed && info) found.push({ file: name, bytes: info.size, at: warsawTime(parsed.day, parsed.clock).toISOString(), parsed });
  }
  return found.sort((a, b) => newestFirst(a.parsed, b.parsed)).map(({ file, bytes, at }) => ({ file, bytes, at }));
}

type PgTool = "pg_dump" | "pg_restore";

/** Where to look for pg_dump / pg_restore, in order: PG_BIN_DIR, PATH, the usual Windows install folders. */
export function pgToolCandidates(
  tool: PgTool,
  opts: { binDir?: string; pathEnv?: string; platform?: NodeJS.Platform; programFiles?: string } = {},
): string[] {
  const platform = opts.platform ?? process.platform;
  const p = platform === "win32" ? path.win32 : path.posix;
  const dirs = [
    ...(opts.binDir ? [opts.binDir] : []),
    ...(opts.pathEnv ?? "")
      .split(platform === "win32" ? ";" : ":")
      .map((d) => d.trim().replace(/^"(.*)"$/, "$1"))
      .filter(Boolean),
    ...(platform === "win32" ? ["17", "16", "15"].map((v) => p.join(opts.programFiles ?? "C:\\Program Files", "PostgreSQL", v, "bin")) : []),
  ];
  return [...new Set(dirs.map((d) => p.join(d, platform === "win32" ? `${tool}.exe` : tool)))];
}

export function findPgTool(tool: PgTool): string {
  const candidates = pgToolCandidates(tool, { binDir: env().PG_BIN_DIR, pathEnv: process.env.PATH, programFiles: process.env.ProgramFiles });
  const found = candidates.find((c) => {
    try {
      return statSync(c).isFile();
    } catch {
      return false;
    }
  });
  if (!found) {
    throw new Error(`${tool} not found: set PG_BIN_DIR in .env to the folder with the PostgreSQL programs, e.g. C:\\Program Files\\PostgreSQL\\16\\bin`);
  }
  return found;
}

/** The system tar: bsdtar in Windows 10+ (Git's GNU tar on PATH would read "C:" as a remote host), GNU tar on Linux. */
export function systemTar(): string {
  if (process.platform !== "win32") return "tar";
  const tar = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
  if (!existsSync(tar)) throw new Error(`${tar} not found (it comes with Windows 10 and newer)`);
  return tar;
}

/** Run a program without a shell. Resolves with its output, rejects with the end of its error output. */
export function runTool(cmd: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env ?? process.env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.on("data", (d: Buffer) => err.push(d));
    child.on("error", reject);
    child.on("close", (code) => {
      const stdout = Buffer.concat(out).toString("utf8");
      if (code === 0) return resolve(stdout);
      const stderr = Buffer.concat(err).toString("utf8").trim();
      reject(new Error(`${path.basename(cmd)} failed (exit code ${code}): ${(stderr || stdout.trim()).slice(-1000)}`));
    });
  });
}

/** For pg_dump / pg_restore: the URL without its password, which goes in PGPASSWORD (not in the process list). */
export function pgConnection(databaseUrl: string, appName: string): { dbname: string; env: NodeJS.ProcessEnv } {
  const url = new URL(databaseUrl);
  const password = decodeURIComponent(url.password);
  url.password = "";
  return {
    dbname: url.toString(),
    // English messages: a Polish Windows prints them in a code page Node can't decode.
    env: { ...process.env, ...(password ? { PGPASSWORD: password } : {}), PGAPPNAME: appName, PGCONNECT_TIMEOUT: "15", LC_MESSAGES: "C" },
  };
}

const MB = 1024 * 1024;

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * MB) return `${(bytes / (1024 * MB)).toFixed(1)} GB`;
  if (bytes >= MB) return `${(bytes / MB).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} kB`;
}

async function fileNames(dir: string): Promise<string[]> {
  return (await entriesOf(dir)).filter((e) => e.isFile()).map((e) => e.name);
}

async function entriesOf(dir: string) {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

export type TreeStats = { files: number; bytes: number };

/** Files and bytes under a folder (none when it doesn't exist). */
export async function treeStats(dir: string): Promise<TreeStats> {
  const total = { files: 0, bytes: 0 };
  for (const e of await entriesOf(dir)) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      const sub = await treeStats(p);
      total.files += sub.files;
      total.bytes += sub.bytes;
    } else if (e.isFile()) {
      const info = await stat(p).catch(() => null);
      if (info) {
        total.files += 1;
        total.bytes += info.size;
      }
    }
  }
  return total;
}

/** Copy a folder tree (regular files; a file deleted while copying is skipped). */
export async function copyTree(from: string, to: string): Promise<TreeStats> {
  const total = { files: 0, bytes: 0 };
  await mkdir(to, { recursive: true });
  for (const e of await entriesOf(from)) {
    const src = path.join(from, e.name);
    const dest = path.join(to, e.name);
    if (e.isDirectory()) {
      const sub = await copyTree(src, dest);
      total.files += sub.files;
      total.bytes += sub.bytes;
    } else if (e.isFile()) {
      try {
        await copyFile(src, dest);
        total.files += 1;
        total.bytes += (await stat(dest)).size;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
    }
  }
  return total;
}

/** Row counts of the key tables (null: no such table). */
export async function countRows(conn: Queryable): Promise<Record<string, number | null>> {
  const counts: Record<string, number | null> = {};
  for (const table of MANIFEST_TABLES) {
    const { rows } = await conn.query<{ ok: boolean }>("select to_regclass($1) is not null as ok", [`public.${table}`]);
    if (!rows[0].ok) {
      counts[table] = null;
      continue;
    }
    const { rows: n } = await conn.query<{ n: string }>(`select count(*) as n from public."${table}"`);
    counts[table] = Number(n[0].n);
  }
  return counts;
}

async function readInstallation(conn: Queryable): Promise<InstallationState | null> {
  const { rows: table } = await conn.query<{ ok: boolean }>("select to_regclass('public.system_state') is not null as ok");
  if (!table[0].ok) return null;
  const { rows } = await conn.query<{ value: InstallationState }>("select value from system_state where key = 'installation'");
  return rows[0]?.value ?? null;
}

export function appVersion(): string {
  return (JSON.parse(readFileSync(path.resolve("package.json"), "utf8")) as { version: string }).version;
}

export async function readManifest(folder: string): Promise<BackupManifest> {
  let manifest: Partial<BackupManifest>;
  try {
    manifest = JSON.parse(await readFile(path.join(folder, "manifest.json"), "utf8")) as Partial<BackupManifest>;
  } catch {
    throw new Error(`${folder} has no readable manifest.json: not a backup made by npm run db:backup`);
  }
  if (manifest.app !== "jkn-motors-app" || manifest.format !== 1) {
    throw new Error(`manifest.json in ${folder} is not a JKN Motors backup (format ${String(manifest.format)})`);
  }
  if (!existsSync(path.join(folder, "database.dump"))) throw new Error(`${folder} has no database.dump`);
  return manifest as BackupManifest;
}

/** Unpack an archive from createBackup() into an empty folder. */
export async function extractBackup(archive: string, into: string) {
  await mkdir(into, { recursive: true });
  await runTool(systemTar(), ["-xzf", path.relative(into, archive) || archive], { cwd: into });
}

export type DiskSpace = { freeBytes: number; totalBytes: number };

/** Free and total space of the disk holding `dir`, or its nearest existing parent (null: unknown). */
export async function diskSpace(dir: string): Promise<DiskSpace | null> {
  let current = path.resolve(dir);
  for (;;) {
    try {
      const s = await statfs(current);
      return { freeBytes: Number(s.bavail) * Number(s.bsize), totalBytes: Number(s.blocks) * Number(s.bsize) };
    } catch {
      // Not created yet: try the parent folder.
    }
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

async function freeBytes(dir: string): Promise<number | null> {
  return (await diskSpace(dir))?.freeBytes ?? null;
}

const PARTIAL = /^\.?jkn-(backup|restore)-.*\.partial$/;

/** Leftovers of a run that was killed (power cut, restart) half-way. */
async function removeStalePartials(dir: string) {
  for (const e of await entriesOf(dir)) {
    if (!PARTIAL.test(e.name)) continue;
    const p = path.join(dir, e.name);
    const info = await stat(p).catch(() => null);
    if (info && Date.now() - info.mtimeMs > 12 * 60 * 60 * 1000) await rm(p, { recursive: true, force: true });
  }
}

async function writeBackup(at: Date, config: BackupConfig): Promise<{ file: string; bytes: number }> {
  const dir = config.dir;
  const storage = storageRoot();
  const storageInfo = await stat(storage).catch(() => null);
  if (storageInfo && !storageInfo.isDirectory()) throw new Error(`STORAGE_DIR (${storage}) is not a folder`);
  const pgDump = findPgTool("pg_dump");
  const tar = systemTar();
  await mkdir(dir, { recursive: true });

  const client = new Client({ connectionString: env().DATABASE_URL, application_name: "jkn-backup" });
  await client.connect();
  const work = path.join(dir, `.jkn-backup-${stampOf(at)}-${randomBytes(3).toString("hex")}.partial`);
  let partial: string | null = null;
  try {
    // Released when this connection closes, also if the process dies.
    const { rows: lock } = await client.query<{ ok: boolean }>("select pg_try_advisory_lock(hashtext('jkn:backup')) as ok");
    if (!lock[0].ok) throw new Error("another backup is running right now");
    await removeStalePartials(dir);

    // Room for the copy of the files and the archive, so a backup never fills the disk.
    const { rows: size } = await client.query<{ bytes: string }>("select pg_database_size(current_database()) as bytes");
    const needed = 2 * (Number(size[0].bytes) + (await treeStats(storage)).bytes) + 256 * MB;
    const free = await freeBytes(dir);
    if (free !== null && free < needed) {
      throw new Error(`not enough free space in the backup folder (${dir}): about ${formatBytes(needed)} needed, ${formatBytes(free)} free`);
    }
    await mkdir(work);

    // One snapshot for the dump and for the manifest's row counts, so a
    // restore can check them exactly even when the app was in use.
    await client.query("begin isolation level repeatable read read only");
    const { rows: snapshot } = await client.query<{ id: string }>("select pg_export_snapshot() as id");
    const counts = await countRows(client);
    const migrations = await migrationStatus(client);
    const info = await databaseInfo(client);
    const installation = await readInstallation(client);
    const conn = pgConnection(env().DATABASE_URL, "jkn-backup");
    await runTool(
      pgDump,
      [
        "--format=custom",
        "--no-owner",
        "--no-privileges",
        "--no-comments",
        `--snapshot=${snapshot[0].id}`,
        `--file=${path.join(work, "database.dump")}`,
        `--dbname=${conn.dbname}`,
      ],
      { env: conn.env },
    );
    await client.query("commit");

    const copied = await copyTree(storage, path.join(work, "storage"));
    const keyCheck = keyFingerprint();
    if (installation && installation.keyCheck !== keyCheck) {
      console.warn("[backup] SESSION_SECRET of this process does not match the database (system_state installation); backing up anyway");
    }
    const manifest: BackupManifest = {
      format: 1,
      app: "jkn-motors-app",
      version: appVersion(),
      createdAt: at.toISOString(),
      installationId: installation?.id ?? null,
      keyCheck: installation?.keyCheck ?? keyCheck,
      lastMigration: migrations.current?.tag ?? null,
      lastMigrationAt: migrations.currentWhen,
      pgServerVersion: info.serverVersion,
      database: { name: info.name, encoding: info.encoding, locale: describeLocale(info) },
      counts,
      storage: copied,
      vapidPublicKey: env().VAPID_PUBLIC_KEY ?? null,
    };
    await writeFile(path.join(work, "manifest.json"), JSON.stringify(manifest, null, 2));

    let seq = 1;
    while (existsSync(path.join(dir, backupFileName(at, seq)))) seq++;
    const name = backupFileName(at, seq);
    partial = path.join(dir, `${name}.partial`);
    await runTool(tar, ["-czf", path.relative(work, partial), "manifest.json", "database.dump", "storage"], { cwd: work });
    // Read it back to the end: an archive that can't be unpacked is no backup.
    await runTool(tar, ["-tzf", path.relative(work, partial)], { cwd: work });
    await rename(partial, path.join(dir, name));
    partial = null;
    const { size: bytes } = await stat(path.join(dir, name));

    // Old ones go only after a good new one exists.
    for (const old of backupsToDelete(await fileNames(dir), config.keep)) {
      await rm(path.join(dir, old), { force: true });
      console.log(`[backup] removed ${old} (keeping the newest ${config.keep})`);
    }
    return { file: name, bytes };
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
    if (partial) await rm(partial, { force: true }).catch(() => undefined);
    await client.end().catch(() => undefined);
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Room kept free on the second-copy disk on top of the archive itself. */
const MIRROR_MARGIN_BYTES = 64 * MB;

/**
 * The second copy ("Kopia dodatkowa"): copy a finished archive into
 * `mirrorDir` (as .partial, renamed once complete and the same size, so a
 * half-copied file never looks like a backup), then keep the newest `keep`
 * backups there; other files in that folder are never touched. Never throws:
 * a failure is returned (and must not fail the backup itself).
 */
export async function mirrorBackup(archive: string, mirrorDir: string, keep: number): Promise<BackupMirrorResult> {
  const name = path.basename(archive);
  let partial: string | null = null;
  let copied = false;
  try {
    await mkdir(mirrorDir, { recursive: true });
    await removeStalePartials(mirrorDir);
    const { size } = await stat(archive);
    const free = await freeBytes(mirrorDir);
    if (free !== null && free < size + MIRROR_MARGIN_BYTES) {
      throw new Error(`not enough free space in the second-copy folder (${mirrorDir}): ${formatBytes(size + MIRROR_MARGIN_BYTES)} needed, ${formatBytes(free)} free`);
    }
    partial = path.join(mirrorDir, `${name}.partial`);
    await copyFile(archive, partial);
    const { size: written } = await stat(partial);
    if (written !== size) throw new Error(`the copy in ${mirrorDir} is incomplete (${written} of ${size} bytes)`);
    await rename(partial, path.join(mirrorDir, name));
    partial = null;
    copied = true;
    // Old ones go only after the new copy is complete.
    for (const old of backupsToDelete(await fileNames(mirrorDir), keep)) {
      await rm(path.join(mirrorDir, old), { force: true });
      console.log(`[backup] removed ${old} from the second copy (keeping the newest ${keep})`);
    }
    return { ok: true, dir: mirrorDir, file: name, error: null };
  } catch (err) {
    if (partial) await rm(partial, { force: true }).catch(() => undefined);
    const error = copied ? `copied, but old copies could not be removed: ${errorMessage(err)}` : errorMessage(err);
    console.error(`[backup] second copy into ${mirrorDir} failed: ${error}`);
    return { ok: false, dir: mirrorDir, file: copied ? name : null, error };
  }
}

/**
 * Write one backup into the backup folder (backupConfig(), or `config`), then
 * its second copy when one is set. Never throws for an ordinary failure: the
 * outcome is returned and stored in system_state "backup.last" either way.
 */
export async function createBackup(opts: { reason: BackupLast["reason"]; config?: BackupConfig }): Promise<BackupLast> {
  const at = new Date();
  let result: BackupLast;
  try {
    const config = opts.config ?? (await backupConfig());
    const { file, bytes } = await writeBackup(at, config);
    const durationMs = Date.now() - at.getTime();
    const mirror = config.mirrorDir ? await mirrorBackup(path.join(config.dir, file), config.mirrorDir, config.mirrorKeep) : null;
    result = { at: at.toISOString(), ok: true, reason: opts.reason, file, bytes, durationMs, error: null, mirror };
  } catch (err) {
    console.error(`[backup] failed: ${errorMessage(err)}`);
    result = { at: at.toISOString(), ok: false, reason: opts.reason, file: null, bytes: null, durationMs: Date.now() - at.getTime(), error: errorMessage(err), mirror: null };
  }
  try {
    await setSystemState("backup.last", result);
  } catch (err) {
    console.error(`[backup] could not record the result: ${errorMessage(err)}`);
  }
  return result;
}
