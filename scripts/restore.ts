/**
 * Restore a backup made by `npm run db:backup`, on this computer or a new one.
 *   npm run db:restore -- <jkn-backup-….tar.gz | unpacked backup folder> [--replace] [--force-key]
 *
 * Stop the web server and the worker first. Restores into DATABASE_URL and
 * STORAGE_DIR from .env, then migrates the schema to this program's version.
 * The database must exist (UTF8, see the install guide) and SESSION_SECRET
 * must be the one the backup was made with.
 *   --replace    the database or STORAGE_DIR already holds data: replace it.
 *                The current database is saved first to the backup folder
 *                (Panel techniczny → Kopie zapasowe, else BACKUP_DIR) as
 *                jkn-before-restore-….dump and the current files are moved aside.
 *   --force-key  restore although the backup belongs to another SESSION_SECRET:
 *                every employee must set up 2FA again, everyone is signed out
 *                and links in messages already sent stop working.
 */
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { warsawClock, warsawDay } from "@/lib/calendar";
import { closeDb, getDb, getPool } from "@/server/db/client";
import { env } from "@/server/env";
import { installJobSchema } from "@/server/jobs/boss";
import { storageRoot } from "@/server/media/storage";
import {
  appVersion,
  copyTree,
  countRows,
  extractBackup,
  findPgTool,
  formatBytes,
  pgConnection,
  readManifest,
  runTool,
  treeStats,
  type BackupManifest,
  type TreeStats,
} from "@/server/system/backup";
import { backupConfig, envBackupConfig } from "@/server/system/backup-config";
import { ensureKeyCheck, keyFingerprint, replaceKeyCheck } from "@/server/system/keycheck";
import { databaseInfo, encodingProblem, readJournal, runMigrations } from "@/server/system/migrations";

const USAGE = "Usage: npm run db:restore -- <jkn-backup-….tar.gz | unpacked backup folder> [--replace] [--force-key]";

const stamp = (d = new Date()) => `${warsawDay(d)}_${warsawClock(d).replace(":", "")}`;
const warsaw = (iso: string) => `${warsawDay(new Date(iso))} ${warsawClock(new Date(iso))}`;

/** `base` + `ext`, or base-2, base-3 … when taken: a second restore in the same minute must not overwrite the first one's copies. */
function freePath(base: string, ext = ""): string {
  let p = `${base}${ext}`;
  for (let i = 2; existsSync(p); i++) p = `${base}-${i}${ext}`;
  return p;
}

type Options = { replace: boolean; forceKey: boolean; unpacked: boolean; backupFolder: string };

/**
 * The backup folder in effect for this database (Panel techniczny → Kopie
 * zapasowe, else BACKUP_DIR), read over a short connection named like this
 * script's own, so the "other programs are connected" check doesn't count it.
 * A database that can't be read (a new computer, nothing restored yet) has
 * none saved: BACKUP_DIR from .env.
 */
async function configuredBackupFolder(): Promise<string> {
  const client = new Client({ connectionString: env().DATABASE_URL, application_name: "jkn-restore" });
  try {
    await client.connect();
    return (await backupConfig(client)).dir;
  } catch (err) {
    const fallback = envBackupConfig().dir;
    console.log(`! Could not read the backup folder set in the admin panel (${(err as Error).message}); using ${fallback} (BACKUP_DIR).`);
    return fallback;
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function main() {
  const args = process.argv.slice(2);
  const flags = args.filter((a) => a.startsWith("--"));
  const sources = args.filter((a) => !a.startsWith("--"));
  if (sources.length !== 1 || flags.some((f) => f !== "--replace" && f !== "--force-key")) throw new Error(USAGE);
  const source = path.resolve(sources[0]);
  const sourceInfo = await stat(source).catch(() => null);
  if (!sourceInfo) throw new Error(`${source} not found.\n${USAGE}`);
  const backupFolder = await configuredBackupFolder();

  let folder = source;
  let unpacked: string | null = null;
  try {
    if (sourceInfo.isFile()) {
      unpacked = path.join(backupFolder, `.jkn-restore-${stamp()}-${randomBytes(3).toString("hex")}.partial`);
      console.log(`Unpacking ${source} …`);
      await extractBackup(source, unpacked);
      folder = unpacked;
    }
    const manifest = await readManifest(folder);
    console.log(
      `Backup of ${warsaw(manifest.createdAt)} from program ${manifest.version} (schema ${manifest.lastMigration ?? "unknown"}, ` +
        `database ${manifest.database.name}, ${manifest.storage.files} files, ${formatBytes(manifest.storage.bytes)})`,
    );
    await restore(folder, manifest, { replace: flags.includes("--replace"), forceKey: flags.includes("--force-key"), unpacked: unpacked !== null, backupFolder });
  } finally {
    if (unpacked) await rm(unpacked, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Client connections to this database other than this script's own. */
async function otherConnections(admin: Client): Promise<string[]> {
  const { rows } = await admin.query<{ pid: number; app: string; addr: string | null }>(
    `select pid, application_name as app, client_addr::text as addr from pg_stat_activity
     where datname = current_database() and pid <> pg_backend_pid() and backend_type = 'client backend'
       and application_name <> 'jkn-restore'`,
  );
  return rows.map((r) => `${r.app || "unnamed"} (pid ${r.pid}${r.addr ? `, ${r.addr}` : ""})`);
}

/** What the database already holds, or null when it is empty. */
async function existingContent(admin: Client): Promise<string | null> {
  const { rows } = await admin.query<{ tables: number; drizzle: boolean; pgboss: boolean }>(
    `select (select count(*)::int from pg_tables where schemaname = 'public') as tables,
       exists (select 1 from pg_namespace where nspname = 'drizzle') as drizzle,
       exists (select 1 from pg_namespace where nspname = 'pgboss') as pgboss`,
  );
  const r = rows[0];
  if (r.tables === 0 && !r.drizzle && !r.pgboss) return null;
  const counts = Object.entries(await countRows(admin))
    .filter(([, n]) => n !== null)
    .map(([t, n]) => `${t} ${n}`);
  return `${r.tables} tables${counts.length ? `: ${counts.join(", ")}` : ""}`;
}

async function restore(folder: string, manifest: BackupManifest, opts: Options) {
  // --- Checks: nothing changes until all of them pass. ---
  const pgRestore = findPgTool("pg_restore");
  const dump = path.join(folder, "database.dump");
  // A damaged dump fails here rather than half-way through the restore.
  await runTool(pgRestore, ["--list", dump]);

  const keyMatches = manifest.keyCheck === keyFingerprint();
  if (!keyMatches && !opts.forceKey) {
    throw new Error(
      [
        "This backup was made with another SESSION_SECRET than the one in .env.",
        "Put the original SESSION_SECRET into .env (the copy kept with the owner's passwords) and run the restore again.",
        "Only if that secret is lost for good: add --force-key. Then every employee has to set up 2FA again, everyone is signed out",
        "and every link in SMS and e-mails already sent (sign-in, opt-out, photos) stops working.",
      ].join("\n"),
    );
  }

  const journal = readJournal();
  const latest = journal.at(-1);
  if (manifest.lastMigrationAt !== null && latest && manifest.lastMigrationAt > latest.when) {
    throw new Error(
      `The backup comes from a newer version of the program (${manifest.version}, schema ${manifest.lastMigration ?? "unknown"}); ` +
        `this one is ${appVersion()} (schema ${latest.tag}). Install that version or a newer one first, then restore.`,
    );
  }
  if (manifest.lastMigrationAt !== null && !journal.some((e) => e.when === manifest.lastMigrationAt)) {
    throw new Error(
      `The backup's schema (${manifest.lastMigration ?? manifest.lastMigrationAt}) comes from a different version of the program than this one (${appVersion()}). ` +
        "Install the version the backup was made with, then restore.",
    );
  }

  const admin = new Client({ connectionString: env().DATABASE_URL, application_name: "jkn-restore" });
  await admin.connect();
  try {
    const info = await databaseInfo(admin);
    const encoding = encodingProblem(info);
    if (encoding) throw new Error(encoding);
    if (Number.parseInt(info.serverVersion, 10) < Number.parseInt(manifest.pgServerVersion, 10)) {
      console.log(`! The backup comes from PostgreSQL ${manifest.pgServerVersion}, this server is ${info.serverVersion}; if the restore fails, install PostgreSQL ${Number.parseInt(manifest.pgServerVersion, 10)} or newer.`);
    }
    const others = await otherConnections(admin);
    if (others.length) {
      throw new Error(
        `Other programs are connected to the database ${info.name}: ${others.join(", ")}.\n` +
          "Stop the web server and the worker (and close pgAdmin or psql), then run the restore again.",
      );
    }
    const existing = await existingContent(admin);
    if (existing && !opts.replace) {
      throw new Error(
        `The database ${info.name} is not empty (${existing}).\n` +
          `To delete what is in it and restore the backup instead, add --replace (the current database is saved to ${opts.backupFolder} first).`,
      );
    }
    const storage = storageRoot();
    const storageNow = await treeStats(storage);
    if (storageNow.files > 0 && !opts.replace) {
      throw new Error(
        `STORAGE_DIR (${storage}) already holds ${storageNow.files} files (${formatBytes(storageNow.bytes)}).\n` +
          "To replace them with the backup's files, add --replace (the current ones are moved aside, not deleted).",
      );
    }

    // --- From here on the database and the files change. ---
    const saved: string[] = [];
    if (existing) {
      await mkdir(opts.backupFolder, { recursive: true });
      const safety = freePath(path.join(opts.backupFolder, `jkn-before-restore-${stamp()}`), ".dump");
      console.log(`Saving the current database to ${safety} …`);
      const conn = pgConnection(env().DATABASE_URL, "jkn-restore");
      await runTool(findPgTool("pg_dump"), ["--format=custom", "--no-owner", "--no-privileges", "--no-comments", `--file=${safety}`, `--dbname=${conn.dbname}`], { env: conn.env });
      saved.push(`the previous database is saved in ${safety} (restore it with pg_restore if needed)`);
    }
    if (storageNow.files > 0) {
      const aside = freePath(`${storage}-before-restore-${stamp()}`);
      try {
        await rename(storage, aside);
      } catch (err) {
        throw new Error(`Could not move ${storage} aside (${(err as Error).message}). Stop the web server and the worker, then run the restore again.`);
      }
      saved.push(`the previous files are in ${aside}`);
    }
    const restoreFailed = (err: unknown) =>
      new Error([(err as Error).message, "Nothing more was changed.", ...saved.map((s) => `  ${s}`)].join("\n"));

    try {
      if (existing) {
        await admin.query("begin");
        await admin.query("drop schema if exists pgboss cascade");
        await admin.query("drop schema if exists drizzle cascade");
        await admin.query("drop schema if exists public cascade");
        await admin.query("create schema public");
        await admin.query("commit");
      } else {
        await admin.query("create schema if not exists public");
      }
      console.log(`Restoring the database into ${info.name} …`);
      const conn = pgConnection(env().DATABASE_URL, "jkn-restore");
      // One transaction: a failure leaves the database empty, not half-restored.
      await runTool(
        pgRestore,
        ["--no-owner", "--no-privileges", "--no-comments", "--single-transaction", "--exit-on-error", `--dbname=${conn.dbname}`, dump],
        { env: conn.env },
      );
    } catch (err) {
      throw restoreFailed(err);
    }

    const counts = await countRows(admin);
    const countLines = Object.entries(manifest.counts).map(([table, expected]) => ({ table, expected, actual: counts[table] ?? null }));
    const countMismatch = countLines.filter((c) => c.actual !== c.expected);

    console.log(`Copying the files into ${storage} …`);
    const restoredFiles = path.join(folder, "storage");
    let files: TreeStats;
    if (opts.unpacked && !existsSync(storage)) {
      // Our own unpacked copy: move it into place when it's on the same disk.
      await mkdir(path.dirname(storage), { recursive: true });
      try {
        await rename(restoredFiles, storage);
        files = await treeStats(storage);
      } catch {
        files = await copyTree(restoredFiles, storage);
      }
    } else {
      files = await copyTree(restoredFiles, storage);
    }

    // The program may be newer than the backup.
    await admin.end();
    const { applied, status } = await runMigrations(getDb(), getPool(), (line) => console.log(line));
    await installJobSchema(env().DATABASE_URL);
    if (keyMatches) {
      await ensureKeyCheck();
    } else {
      await replaceKeyCheck("npm run db:restore -- --force-key");
    }

    console.log(`✓ restored the backup of ${warsaw(manifest.createdAt)} into ${info.name}`);
    console.log(`  rows: ${countLines.map((c) => `${c.table} ${c.actual ?? "-"}`).join(", ")}`);
    console.log(`  files: ${files.files} (${formatBytes(files.bytes)}) in ${storage}`);
    console.log(`  schema: ${status.current?.tag ?? "?"}${applied.length ? ` (${applied.length} newer migration(s) applied)` : ""}`);
    for (const s of saved) console.log(`  ${s}`);

    let problems = 0;
    if (countMismatch.length) {
      problems++;
      console.error(`! Row counts differ from the backup: ${countMismatch.map((c) => `${c.table} ${c.actual ?? "-"} (backup: ${c.expected ?? "-"})`).join(", ")}`);
    }
    if (files.files !== manifest.storage.files) {
      problems++;
      console.error(`! ${files.files} files restored, the backup lists ${manifest.storage.files}`);
    }
    if (manifest.vapidPublicKey && manifest.vapidPublicKey !== (env().VAPID_PUBLIC_KEY ?? null)) {
      console.log("! VAPID_PUBLIC_KEY in .env differs from the backup's: push notifications stay off until each customer turns them on again. Copy both VAPID keys from the old .env if you have it.");
    }
    if (!keyMatches) {
      console.log(
        "! Restored with --force-key: the database now belongs to this SESSION_SECRET. Every employee has to set up 2FA again\n" +
          "  (npm run admin:reset for the owner's own account, then Zespół for the others); links already sent stop working.",
      );
    }
    console.log(problems ? "Check the warnings above before starting the app." : "Next: start the worker and the web server, sign in and open a few customers and photos.");
    if (problems) process.exitCode = 1;
  } finally {
    await admin.end().catch(() => undefined);
  }
}

main()
  .then(closeDb)
  .catch(async (err) => {
    console.error(err instanceof Error ? err.message : err);
    await closeDb();
    process.exit(1);
  });
