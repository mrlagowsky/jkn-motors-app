/**
 * Background worker (spec §12): the single place that sends messages, so quiet
 * hours, caps and consent checks live in one process: delivery, media
 * processing, the reminder engine, campaign runs, event reminders, backups and
 * nightly maintenance.
 *
 * Run: npm run worker   (npm run dev starts it alongside the web app; on the
 * server, npm run serve starts it and starts it again if it stops)
 *
 * A crash ends the process with a non-zero exit code rather than leaving a
 * worker that looks alive and does nothing; the supervisor starts a new one.
 * Every minute it writes a heartbeat (system_state "worker.heartbeat") that
 * Stan systemu, the staff home and /api/health read.
 */
import { PgBoss } from "pg-boss";
import { warsawClock } from "@/lib/calendar";
import { now } from "@/server/clock";
import { closeDb } from "@/server/db/client";
import { configProblems, env } from "@/server/env";
import { BOSS_SCHEMA, declareQueues, stopProducer } from "@/server/jobs/boss";
import type { JobPayloads, QueueName } from "@/server/jobs/queues";
import {
  applySchedules,
  BACKUP_CONFIG_CHECK_MS,
  CATCH_UP_AFTER_HOURS,
  CATCH_UP_QUEUES,
  DAILY_QUEUES,
  lastJobCreatedAt,
  scheduleDailyRun,
  skippedByMove,
  syncBackupSchedule,
} from "@/server/jobs/schedule";
import { recoverStuckWork } from "@/server/jobs/sweep";
import { ffmpegTools } from "@/server/media/process";
import { storageRoot } from "@/server/media/storage";
import { getSettings } from "@/server/settings/service";
import { backupConfig } from "@/server/system/backup-config";
import { APP_VERSION, HEARTBEAT_INTERVAL_MS, writeHeartbeat } from "@/server/system/heartbeat";
import { checkKey } from "@/server/system/keycheck";
import { HANDLERS, type QueueHandler } from "./handlers";

// The database pool is created on first use, after this line: it shows up as "jkn-worker".
process.env.JKN_DB_APP_NAME ??= "jkn-worker";

/** How often the worker re-reads the daily run time, catches up missed runs and recovers stuck work. */
const CHECK_INTERVAL_MS = 5 * 60_000;
/** The first check waits for pg-boss's own catch-up of missed schedules. */
const FIRST_CHECK_DELAY_MS = 90_000;
/** npm run serve asks for a graceful stop over IPC: Windows can't deliver SIGTERM. */
const SUPERVISOR_STOP = "jkn:shutdown";

const log = (msg: string) => console.log(`[worker] ${msg}`);

// Last resort: log and exit non-zero so the supervisor restarts a clean process.
process.on("uncaughtException", (err) => {
  console.error("[worker] uncaught exception, exiting", err);
  process.exit(1);
});
process.on("unhandledRejection", (reason) => {
  console.error("[worker] unhandled promise rejection, exiting", reason);
  process.exit(1);
});

/** One line per fact an admin needs when reading the log: what runs, against what, with which providers. */
function logStartup() {
  const e = env();
  const database = new URL(e.DATABASE_URL);
  log(`JKN Motors ${APP_VERSION}, Node ${process.version}, pid ${process.pid}, NODE_ENV=${e.NODE_ENV}${e.DEMO_MODE === "on" ? ", demo" : ""}`);
  log(`database ${database.hostname}:${database.port || 5432}${database.pathname}, app ${e.APP_URL}, storage ${storageRoot()}`);
  log(`providers: sms=${e.SMS_PROVIDER}${e.SMSAPI_TEST === "on" ? " (test mode)" : ""}, email=${e.EMAIL_PROVIDER}, push=${e.PUSH_PROVIDER}`);
  for (const p of configProblems()) (p.level === "error" ? console.error : console.warn)(`[worker] configuration ${p.level}: ${p.detail}`);
}

async function register<Q extends QueueName>(boss: PgBoss, queue: Q, handler: QueueHandler<Q>) {
  await boss.work<JobPayloads[Q]>(queue, handler.options ?? {}, async ([job]) => {
    try {
      return await handler.run(job);
    } catch (err) {
      // pg-boss records the failure on the job without logging it.
      console.error(`[worker] job failed: ${queue} ${job.id} (attempt ${job.retryCount + 1})`, err);
      throw err;
    }
  });
}

async function main() {
  const startedAt = new Date();
  logStartup();

  const boss = new PgBoss({
    connectionString: env().DATABASE_URL,
    schema: BOSS_SCHEMA,
    useListenNotify: true,
    application_name: "jkn-worker",
  });
  boss.on("error", (err) => console.error("[worker] pg-boss error", err));
  boss.on("warning", (w) => console.warn(`[worker] pg-boss: ${w.message}`));
  // After a reboot PostgreSQL may still be starting: keep trying for about two minutes.
  await boss.start({ attempts: 10 });

  const key = await checkKey().catch((err: unknown) => `unknown (${err instanceof Error ? err.message : String(err)})`);
  if (key === "mismatch") console.error("[worker] SESSION_SECRET does not match this database: links and codes made here won't verify. Restore the original SESSION_SECRET.");
  else if (key !== "ok") console.warn(`[worker] SESSION_SECRET check: ${key}`);

  // `npm run db:migrate` declares the queues; a worker started first (or after
  // an upgrade added a queue) declares any that are missing instead of dying.
  await declareQueues(boss, { createOnly: true });
  for (const queue of Object.keys(HANDLERS) as QueueName[]) {
    await register(boss, queue, HANDLERS[queue] as QueueHandler<QueueName>);
  }

  let dailyRunAt = (await getSettings("reminders")).dailyRunAt;
  // Backups as set in Panel techniczny → Kopie zapasowe (until the first save there: BACKUP_* in .env).
  const backups = await backupConfig();
  let backupAt = backups.dailyAt;
  await applySchedules(boss, { dailyRunAt, backupAt });
  log(
    `backups ${backupAt === "off" ? "off" : `daily at ${backupAt}`} into ${backups.dir} (keep ${backups.keep})` +
      `${backups.mirrorDir ? `, second copy into ${backups.mirrorDir} (keep ${backups.mirrorKeep})` : ", no second copy"}; set in ${backups.source === "panel" ? "the admin panel" : ".env"}`,
  );

  const ffmpeg = ffmpegTools() !== null;
  const beat = () => writeHeartbeat({ startedAt, ffmpeg }).catch((err: unknown) => console.error("[worker] heartbeat not written:", err));
  await beat();
  const heartbeatTimer = setInterval(beat, HEARTBEAT_INTERVAL_MS);

  let checking = false;
  const check = async () => {
    if (checking) return;
    checking = true;
    try {
      // "Godzina codziennego przeliczenia" changed in Ustawienia: reschedule without a restart.
      const next = (await getSettings("reminders")).dailyRunAt;
      if (next !== dailyRunAt) {
        await scheduleDailyRun(boss, next);
        log(`daily run moved from ${dailyRunAt} to ${next}`);
        if (skippedByMove(dailyRunAt, next, warsawClock(now()))) {
          for (const queue of DAILY_QUEUES) await boss.send(queue, { catchUp: true });
          log("today's daily run would have been skipped by the move: started now");
        }
        dailyRunAt = next;
      }
      // A recurring run with no job for over a day (the schedule was lost, the
      // worker was down and pg-boss had nothing to catch up from) starts now.
      for (const queue of CATCH_UP_QUEUES) {
        const last = await lastJobCreatedAt(queue);
        if (last && now().getTime() - last.getTime() < CATCH_UP_AFTER_HOURS * 3_600_000) continue;
        await boss.send(queue, { catchUp: true });
        log(`catching up ${queue} (last run: ${last ? last.toISOString() : "never"})`);
      }
      const recovered = await recoverStuckWork(boss);
      if (recovered.requeuedMessages + recovered.staleMessages + recovered.requeuedMedia > 0) {
        log(`recovered stuck work: ${JSON.stringify(recovered)}`);
      }
    } catch (err) {
      console.error("[worker] periodic check failed", err);
    } finally {
      checking = false;
    }
  };
  const firstCheck = setTimeout(check, FIRST_CHECK_DELAY_MS);
  const checkTimer = setInterval(check, CHECK_INTERVAL_MS);

  // The backup time changed in the panel: reschedule within a minute, without a restart.
  let syncingBackups = false;
  const backupTimer = setInterval(() => {
    if (syncingBackups) return;
    syncingBackups = true;
    syncBackupSchedule(boss, backupAt)
      .then((next) => {
        if (next !== backupAt) log(`backup time changed from ${backupAt} to ${next}`);
        backupAt = next;
      })
      .catch((err: unknown) => console.error("[worker] backup schedule not updated:", err))
      .finally(() => {
        syncingBackups = false;
      });
  }, BACKUP_CONFIG_CHECK_MS);

  log(`ready (daily run ${dailyRunAt}, maintenance and backups scheduled)`);
  // npm run serve shows the worker as ready (run/status.json). The callback keeps a closed channel from becoming an uncaught error.
  if (process.env.JKN_SUPERVISOR === "1" && process.send) process.send("jkn:ready", undefined, {}, () => undefined);

  let stopping = false;
  const shutdown = async (reason: string) => {
    if (stopping) return;
    stopping = true;
    log(`${reason}, stopping…`);
    clearInterval(heartbeatTimer);
    clearInterval(checkTimer);
    clearInterval(backupTimer);
    clearTimeout(firstCheck);
    try {
      // Lets jobs in progress (a send, a video) finish for up to 20 s.
      await boss.stop({ graceful: true, timeout: 20_000 });
    } catch (err) {
      console.error("[worker] pg-boss did not stop cleanly", err);
    }
    await stopProducer().catch(() => undefined);
    await closeDb().catch(() => undefined);
    process.exit(0);
  };
  // SIGHUP: the console window closed, or Windows is logging off or shutting down.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] as const) process.on(signal, () => void shutdown(signal));
  if (process.env.JKN_SUPERVISOR === "1" && process.send) {
    process.on("message", (msg) => {
      if (msg === SUPERVISOR_STOP) void shutdown("stop requested by npm run serve");
    });
    // The supervisor was killed (Task Scheduler "End"): don't run on unsupervised.
    process.on("disconnect", () => void shutdown("supervisor gone"));
  }
}

main().catch((err) => {
  console.error("[worker] fatal", err);
  process.exit(1);
});
