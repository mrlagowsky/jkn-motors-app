import { eq } from "drizzle-orm";
import { db, type DbOrTx } from "../db/client";
import { systemState } from "../db/schema";

/** One installation: created by the first `npm run db:migrate`, carried by every backup. */
export type InstallationState = {
  id: string;
  createdAt: string;
  /** Fingerprint of SESSION_SECRET (src/server/system/keycheck.ts), never the secret itself. */
  keyCheck: string;
};

/** Written by the worker about once a minute. */
export type WorkerHeartbeat = {
  at: string;
  startedAt: string;
  pid: number;
  host: string;
  version: string;
  ffmpeg: boolean;
};

/** The second copy ("Kopia dodatkowa") of a good backup in BackupConfigState.mirrorDir. */
export type BackupMirrorResult = {
  ok: boolean;
  /** The second-copy folder at the time of the backup. */
  dir: string;
  /** The copied archive's name; null when the copy failed. */
  file: string | null;
  error: string | null;
};

/** The outcome of the latest backup attempt (manual, scheduled or from the command line). */
export type BackupLast = {
  at: string;
  ok: boolean;
  reason: "scheduled" | "manual" | "cli";
  file: string | null;
  bytes: number | null;
  durationMs: number;
  error: string | null;
  /**
   * The second copy: null when it is off or the backup itself failed. A failed
   * second copy never fails the backup. Missing on results written before it existed.
   */
  mirror?: BackupMirrorResult | null;
};

/**
 * Backups as set in Panel techniczny → Kopie zapasowe (src/server/system/backup-config.ts).
 * Until the first save there is no row and BACKUP_DIR / BACKUP_KEEP /
 * BACKUP_DAILY_AT from .env apply; after it, this wins.
 */
export type BackupConfigState = {
  /** Absolute folder for the backups. */
  dir: string;
  /** How many backups to keep there (1–365). */
  keep: number;
  /** Daily automatic backup, Europe/Warsaw "HH:MM", or "off". */
  dailyAt: string;
  /** Absolute folder for a second copy of every good backup (another disk or a network share), or null: off. */
  mirrorDir: string | null;
  /** How many backups to keep in mirrorDir (1–365). */
  mirrorKeep: number;
  updatedAt: string;
  /** users.id of the admin who saved it. */
  updatedBy: string | null;
};

type StateMap = {
  installation: InstallationState;
  "worker.heartbeat": WorkerHeartbeat;
  "backup.last": BackupLast;
  "backup.config": BackupConfigState;
};

export type SystemStateKey = keyof StateMap;

export async function getSystemState<K extends SystemStateKey>(key: K, conn: DbOrTx = db): Promise<StateMap[K] | null> {
  const [row] = await conn.select().from(systemState).where(eq(systemState.key, key)).limit(1);
  return row ? (row.value as StateMap[K]) : null;
}

export async function setSystemState<K extends SystemStateKey>(key: K, value: StateMap[K], conn: DbOrTx = db) {
  const updatedAt = new Date();
  await conn
    .insert(systemState)
    .values({ key, value, updatedAt })
    .onConflictDoUpdate({ target: systemState.key, set: { value, updatedAt } });
}
