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

/** The outcome of the latest backup attempt (manual, scheduled or from the command line). */
export type BackupLast = {
  at: string;
  ok: boolean;
  reason: "scheduled" | "manual" | "cli";
  file: string | null;
  bytes: number | null;
  durationMs: number;
  error: string | null;
};

type StateMap = {
  installation: InstallationState;
  "worker.heartbeat": WorkerHeartbeat;
  "backup.last": BackupLast;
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
