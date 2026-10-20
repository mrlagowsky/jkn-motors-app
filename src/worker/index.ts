/**
 * Background worker (spec §12): the single place that sends messages, so quiet
 * hours, caps and consent checks live in one process. Later phases add the
 * reminder engine, campaigns and video transcoding here.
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
import { QUEUES, type MediaProcessJob, type OutboundSendJob } from "@/server/jobs/queues";
import { processMedia } from "@/server/media/process";
import { deliverMessage } from "@/server/messaging/deliver";

async function main() {
  const boss = new PgBoss({
    connectionString: env().DATABASE_URL,
    schema: BOSS_SCHEMA,
    useListenNotify: true,
    application_name: "jkn-worker",
  });
  boss.on("error", (err) => console.error("[worker] pg-boss error", err));
  await boss.start();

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
  });
  await boss.schedule(QUEUES.maintenance, "15 3 * * *", null, { tz: "Europe/Warsaw" });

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
