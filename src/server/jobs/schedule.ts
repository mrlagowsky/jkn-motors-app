import { sql } from "drizzle-orm";
import type { PgBoss } from "pg-boss";
import { TZ } from "@/lib/calendar";
import { db } from "../db/client";
import { backupConfig } from "../system/backup-config";
import { BOSS_SCHEMA } from "./boss";
import { QUEUES, type JobPayloads, type QueueName } from "./queues";

/**
 * The worker's recurring jobs (Europe/Warsaw). A run missed while the worker
 * was down (PC off at night, Windows Update) is caught up once when it starts
 * again (`missed: "once"`), not skipped.
 */

/** The daily tasks that run at the "reminders.dailyRunAt" setting, each retried on its own. */
export const DAILY_QUEUES = [QUEUES.remindersDaily, QUEUES.eventsDaily, QUEUES.quotesExpire, QUEUES.mileageRequests] as const;
export const MAINTENANCE_AT = "03:15";
/** Recurring queues the worker starts itself when none of their jobs was created for this long. */
export const CATCH_UP_AFTER_HOURS = 26;
export const CATCH_UP_QUEUES = [...DAILY_QUEUES, QUEUES.maintenance] as const;

/** "08:30" → cron "30 8 * * *". */
export function dailyCron(hhmm: string): string {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
  if (!m) throw new Error(`Invalid time of day "${hhmm}"`);
  return `${Number(m[2])} ${Number(m[1])} * * *`;
}

type Scheduler = Pick<PgBoss, "schedule" | "unschedule">;

async function scheduleAt<Q extends QueueName>(boss: Scheduler, queue: Q, hhmm: string, data: JobPayloads[Q]) {
  await boss.schedule(queue, dailyCron(hhmm), data, { tz: TZ, missed: "once" });
}

/** The daily reminder run, event reminders, quote expiry and the mileage question, at the admin's chosen time. */
export async function scheduleDailyRun(boss: Scheduler, dailyRunAt: string) {
  for (const queue of DAILY_QUEUES) await scheduleAt(boss, queue, dailyRunAt, null);
}

/** The daily backup at `backupAt` (Europe/Warsaw "HH:MM"), or no schedule for "off". */
export async function scheduleBackup(boss: Scheduler, backupAt: string) {
  if (backupAt === "off") await boss.unschedule(QUEUES.systemBackup);
  else await scheduleAt(boss, QUEUES.systemBackup, backupAt, { reason: "scheduled" });
}

/** Every recurring job: the daily run, nightly maintenance and the backup (unless "off"). */
export async function applySchedules(boss: Scheduler, opts: { dailyRunAt: string; backupAt: string }) {
  await scheduleDailyRun(boss, opts.dailyRunAt);
  await scheduleAt(boss, QUEUES.maintenance, MAINTENANCE_AT, null);
  await scheduleBackup(boss, opts.backupAt);
}

/** How often the worker re-reads the backup time (Panel techniczny → Kopie zapasowe). */
export const BACKUP_CONFIG_CHECK_MS = 60_000;

/**
 * Follow the backup time saved in the panel without a restart: re-read it
 * (src/server/system/backup-config.ts) and reschedule when it differs from
 * `current`, the time this worker applied last. Returns the time in effect.
 */
export async function syncBackupSchedule(boss: Scheduler, current: string | null): Promise<string> {
  const { dailyAt } = await backupConfig();
  if (dailyAt !== current) await scheduleBackup(boss, dailyAt);
  return dailyAt;
}

/**
 * Moving the daily run from `from` to an earlier `to` that has already passed
 * today, while `from` is still ahead, would skip today's run: start it now.
 */
export function skippedByMove(from: string, to: string, nowHHMM: string): boolean {
  return to <= nowHHMM && from > nowHHMM;
}

/** When a job of this queue was last created (any state), or null. */
export async function lastJobCreatedAt(queue: QueueName): Promise<Date | null> {
  const { rows } = await db.execute<{ at: Date | string | null }>(
    sql`select max(created_on) as at from ${sql.identifier(BOSS_SCHEMA)}.job where name = ${queue}`,
  );
  const at = rows[0]?.at;
  return at ? new Date(at) : null;
}
