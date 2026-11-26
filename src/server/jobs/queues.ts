import type { Queue } from "pg-boss";

/** Every background queue in one place. The worker (src/worker) consumes them. */
export const QUEUES = {
  /** Deliver one OutboundMessage row through its channel's provider. */
  outboundSend: "outbound.send",
  /** Nightly housekeeping: expired tokens, rate-limit hits, sessions, retention, abandoned uploads. */
  maintenance: "maintenance.daily",
  /** Resize photos / transcode videos after upload. */
  mediaProcess: "media.process",
  /** Reminder engine for one car, after its items, mileage or dates change. */
  remindersVehicle: "reminders.vehicle",
  /** Reminder engine over all cars, daily at the "reminders.dailyRunAt" setting (08:00 Europe/Warsaw). */
  remindersDaily: "reminders.daily",
  /** Event day-before reminders, at the same time as the reminder run but retried on their own. */
  eventsDaily: "events.daily",
  /** Quotes past their validity become "expired", at the same time as the reminder run. */
  quotesExpire: "quotes.expire",
  /** The periodic "jaki masz przebieg?" question (Ustawienia → Pytanie o przebieg), at the same time as the reminder run. */
  mileageRequests: "mileage.requests",
  /** One run of a campaign: audience, consent filter, caps, spread over days. */
  campaignRun: "campaign.run",
  /** Database backup (src/server/system/backup.ts): daily at the time set in Panel techniczny (until then BACKUP_DAILY_AT), or "Zrób kopię teraz". */
  systemBackup: "system.backup",
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export type OutboundSendJob = { outboundMessageId: string };
export type MediaProcessJob = { assetId: string };
export type RemindersVehicleJob = { vehicleId: string };
export type CampaignRunJob = { campaignId: string; scheduledFor: string };
/** A scheduled daily run; `catchUp` when the worker starts one it missed while it was down. */
export type ScheduledJob = { catchUp?: boolean } | null;
export type SystemBackupJob = { reason: "scheduled" | "manual" };

/**
 * The payload of every queue. enqueue() and the worker's handler table are
 * typed against it, so a queue without a definition, a handler or the right
 * payload doesn't compile.
 */
export type JobPayloads = {
  [QUEUES.outboundSend]: OutboundSendJob;
  [QUEUES.maintenance]: ScheduledJob;
  [QUEUES.mediaProcess]: MediaProcessJob;
  [QUEUES.remindersVehicle]: RemindersVehicleJob;
  [QUEUES.remindersDaily]: ScheduledJob;
  [QUEUES.eventsDaily]: ScheduledJob;
  [QUEUES.quotesExpire]: ScheduledJob;
  [QUEUES.mileageRequests]: ScheduledJob;
  [QUEUES.campaignRun]: CampaignRunJob;
  [QUEUES.systemBackup]: SystemBackupJob;
};

export const QUEUE_DEFINITIONS: Record<QueueName, Omit<Queue, "name">> = {
  [QUEUES.outboundSend]: {
    // Spec §6: failed sends retry 3 times with back-off.
    retryLimit: 3,
    retryDelay: 20,
    retryBackoff: true,
    expireInSeconds: 120,
    // Sign-in codes must arrive immediately, not on the next poll.
    notify: true,
  },
  [QUEUES.maintenance]: { retryLimit: 1, expireInSeconds: 1800 },
  // Video transcoding can take minutes; photos are quick.
  [QUEUES.mediaProcess]: { retryLimit: 2, retryDelay: 30, expireInSeconds: 1800, notify: true },
  [QUEUES.remindersVehicle]: { retryLimit: 2, retryDelay: 60, expireInSeconds: 300, notify: true },
  [QUEUES.remindersDaily]: { retryLimit: 2, retryDelay: 600, expireInSeconds: 3600 },
  [QUEUES.eventsDaily]: { retryLimit: 2, retryDelay: 600, expireInSeconds: 1800 },
  [QUEUES.quotesExpire]: { retryLimit: 2, retryDelay: 600, expireInSeconds: 300 },
  // A retry is safe: every car asked is claimed in the transaction that queues its message.
  [QUEUES.mileageRequests]: { retryLimit: 2, retryDelay: 600, expireInSeconds: 1800 },
  [QUEUES.campaignRun]: { retryLimit: 2, retryDelay: 120, expireInSeconds: 1800, notify: true },
  // One backup at a time: a second "Zrób kopię teraz" while one is waiting or running is dropped.
  // A failed backup is recorded in system_state ("backup.last"), not retried.
  [QUEUES.systemBackup]: { policy: "exclusive", retryLimit: 0, expireInSeconds: 4 * 3600, notify: true },
};

/** The definitions as pg-boss createQueue/updateQueue arguments. */
export function queueDefinitions(): Array<{ name: QueueName } & Omit<Queue, "name">> {
  return (Object.keys(QUEUE_DEFINITIONS) as QueueName[]).map((name) => ({ name, ...QUEUE_DEFINITIONS[name] }));
}
