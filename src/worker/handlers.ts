import type { Job, WorkOptions } from "pg-boss";
import { purgeRateLimitHits } from "@/server/auth/rate-limit";
import { purgeOldSessions } from "@/server/auth/sessions";
import { purgeExpiredTokens } from "@/server/auth/tokens";
import { campaignSafetyNet, runCampaign } from "@/server/campaigns/send";
import { sendEventReminders } from "@/server/events/service";
import { QUEUES, type JobPayloads, type QueueName } from "@/server/jobs/queues";
import { PartialRunError, recordJobRun, type JobStats } from "@/server/jobs/runs";
import { cleanupAbandonedUploads, storageUsage } from "@/server/media/cleanup";
import { processMedia } from "@/server/media/process";
import { deliverMessage } from "@/server/messaging/deliver";
import { expireQuotes } from "@/server/quotes/service";
import { runDailyReminders, runRemindersForVehicle } from "@/server/reminders/engine";
import { sendMileageRequests } from "@/server/reminders/mileage-requests";
import { applyRetention } from "@/server/rodo/service";
import { createBackup } from "@/server/system/backup";

export type QueueHandler<Q extends QueueName> = {
  options?: WorkOptions;
  run: (job: Job<JobPayloads[Q]>) => Promise<unknown>;
};

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Nightly housekeeping. Each step runs even when an earlier one failed; the
 * run is recorded in job_runs with what every step did (storageBytes is the
 * size Stan systemu shows).
 */
async function maintenance(): Promise<JobStats> {
  const stats: JobStats = {};
  const failed: string[] = [];
  const steps: [string, () => Promise<JobStats | void>][] = [
    ["tokens", () => purgeExpiredTokens()],
    ["rate limits", () => purgeRateLimitHits()],
    ["sessions", () => purgeOldSessions()],
    // Retention records its own job_runs row ("retention").
    ["retention", async () => void (await applyRetention())],
    // Missed campaign runs queued again; campaigns left "sending" with nothing queued finished.
    ["campaigns", () => campaignSafetyNet()],
    ["abandoned uploads", cleanupAbandonedUploads],
    ["storage size", storageUsage],
  ];
  for (const [name, step] of steps) {
    try {
      Object.assign(stats, (await step()) ?? {});
    } catch (err) {
      failed.push(`${name}: ${message(err)}`);
      console.error(`[worker] maintenance step "${name}" failed`, err);
    }
  }
  if (failed.length > 0) throw new PartialRunError(failed.join("; "), stats);
  return stats;
}

/**
 * One handler per queue. The type requires every queue to have one, with its
 * own payload: a queue added to QUEUES without a handler doesn't compile.
 */
export const HANDLERS: { [Q in QueueName]: QueueHandler<Q> } = {
  [QUEUES.outboundSend]: {
    options: { localConcurrency: 4 },
    run: async (job) => ({ outcome: await deliverMessage(job.data.outboundMessageId, job.retryCount) }),
  },
  [QUEUES.mediaProcess]: {
    options: { localConcurrency: 2 },
    run: async (job) => ({ outcome: await processMedia(job.data.assetId, job.retryCount >= 2) }),
  },
  [QUEUES.maintenance]: {
    run: () => recordJobRun(QUEUES.maintenance, maintenance),
  },
  // Reminder engine (spec §5): every car daily, and one car after a change.
  [QUEUES.remindersVehicle]: {
    options: { localConcurrency: 2 },
    run: (job) => runRemindersForVehicle(job.data.vehicleId),
  },
  // The daily run is three jobs, so a failure in one doesn't hold back the others.
  [QUEUES.remindersDaily]: {
    run: () => runDailyReminders(),
  },
  [QUEUES.eventsDaily]: {
    run: () => recordJobRun(QUEUES.eventsDaily, async () => ({ sent: await sendEventReminders() })),
  },
  [QUEUES.quotesExpire]: {
    run: () => recordJobRun(QUEUES.quotesExpire, async () => ({ expired: await expireQuotes() })),
  },
  // Does nothing while the question is switched off (the default).
  [QUEUES.mileageRequests]: {
    run: () => recordJobRun(QUEUES.mileageRequests, sendMileageRequests),
  },
  [QUEUES.campaignRun]: {
    run: (job) => runCampaign(job.data.campaignId, job.data.scheduledFor),
  },
  [QUEUES.systemBackup]: {
    run: async (job) => {
      // A failed backup is recorded in system_state ("backup.last") and shown to the admin; no retry.
      // Folder, retention and the second copy come from Panel techniczny → Kopie zapasowe at the time it runs.
      const last = await createBackup({ reason: job.data?.reason === "manual" ? "manual" : "scheduled" });
      if (!last.ok) console.error(`[worker] backup failed: ${last.error}`);
      else if (last.mirror && !last.mirror.ok) console.warn(`[worker] backup ok, second copy failed: ${last.mirror.error}`);
      return { ok: last.ok, file: last.file, bytes: last.bytes, error: last.error, mirror: last.mirror ? { ok: last.mirror.ok, error: last.mirror.error } : null };
    },
  },
};
