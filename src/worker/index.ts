/**
 * Background worker (spec §12): the single place that sends messages, so quiet
 * hours, caps and consent checks live in one process: delivery, media
 * processing, the reminder engine, campaign runs, event reminders and
 * retention.
 *
 * Run: npm run worker   (npm run dev starts it alongside the web app)
 */
import { PgBoss } from "pg-boss";
import { purgeRateLimitHits } from "@/server/auth/rate-limit";
import { purgeOldSessions } from "@/server/auth/sessions";
import { purgeExpiredTokens } from "@/server/auth/tokens";
import { closeDb } from "@/server/db/client";
import { env } from "@/server/env";
import { BOSS_SCHEMA } from "@/server/jobs/boss";
import { QUEUE_DEFINITIONS, QUEUES, type CampaignRunJob, type MediaProcessJob, type OutboundSendJob, type RemindersVehicleJob } from "@/server/jobs/queues";
import { runCampaign } from "@/server/campaigns/send";
import { sendEventReminders } from "@/server/events/service";
import { processMedia } from "@/server/media/process";
import { expireQuotes } from "@/server/quotes/service";
import { deliverMessage } from "@/server/messaging/deliver";
import { runDailyReminders, runRemindersForVehicle } from "@/server/reminders/engine";
import { applyRetention } from "@/server/rodo/service";
import { getSettings } from "@/server/settings/service";

async function main() {
  const boss = new PgBoss({
    connectionString: env().DATABASE_URL,
    schema: BOSS_SCHEMA,
    useListenNotify: true,
    application_name: "jkn-worker",
  });
  boss.on("error", (err) => console.error("[worker] pg-boss error", err));
  await boss.start();
  // `npm run db:migrate` declares the queues; a worker started first (or after
  // an upgrade added a queue) declares any that are missing instead of dying.
  for (const { name, ...options } of QUEUE_DEFINITIONS) {
    if (!(await boss.getQueue(name))) await boss.createQueue(name, options);
  }

  await boss.work<OutboundSendJob>(QUEUES.outboundSend, { localConcurrency: 4 }, async ([job]) => {
    const outcome = await deliverMessage(job.data.outboundMessageId, job.retryCount);
    return { outcome };
  });

  await boss.work<MediaProcessJob>(QUEUES.mediaProcess, { localConcurrency: 2 }, async ([job]) => {
    const outcome = await processMedia(job.data.assetId, job.retryCount >= 2);
    return { outcome };
  });

  await boss.work(QUEUES.maintenance, async () => {
    await Promise.all([purgeExpiredTokens(), purgeRateLimitHits(), purgeOldSessions()]);
    await applyRetention();
  });
  await boss.schedule(QUEUES.maintenance, "15 3 * * *", null, { tz: "Europe/Warsaw" });

  // Reminder engine (spec §5): every car daily, and one car after a change.
  await boss.work<RemindersVehicleJob>(QUEUES.remindersVehicle, { localConcurrency: 2 }, async ([job]) => {
    return runRemindersForVehicle(job.data.vehicleId);
  });
  await boss.work(QUEUES.remindersDaily, async () => {
    const reminders = await runDailyReminders();
    const events = await sendEventReminders();
    const expiredQuotes = await expireQuotes();
    return { ...reminders, eventReminders: events, expiredQuotes };
  });
  // The run time is a setting; a change takes effect when the worker restarts.
  const { dailyRunAt } = await getSettings("reminders");
  const [hh, mm] = dailyRunAt.split(":").map(Number);
  await boss.schedule(QUEUES.remindersDaily, `${mm} ${hh} * * *`, null, { tz: "Europe/Warsaw" });

  await boss.work<CampaignRunJob>(QUEUES.campaignRun, async ([job]) => runCampaign(job.data.campaignId, job.data.scheduledFor));

  console.log("[worker] ready");

  const shutdown = async (signal: string) => {
    console.log(`[worker] ${signal}, stopping…`);
    await boss.stop({ graceful: true, timeout: 20_000 });
    await closeDb();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("[worker] fatal", err);
  process.exit(1);
});
