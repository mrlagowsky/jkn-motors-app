import type { Queue } from "pg-boss";

/** Every background queue in one place. The worker (src/worker) consumes them. */
export const QUEUES = {
  /** Deliver one OutboundMessage row through its channel's provider. */
  outboundSend: "outbound.send",
  /** Housekeeping: expired tokens, old rate-limit hits, stale sessions. */
  maintenance: "maintenance.daily",
  /** Resize photos / transcode videos after upload. */
  mediaProcess: "media.process",
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export const QUEUE_DEFINITIONS: Array<{ name: QueueName } & Omit<Queue, "name">> = [
  {
    name: QUEUES.outboundSend,
    // Spec §6: failed sends retry 3 times with back-off.
    retryLimit: 3,
    retryDelay: 20,
    retryBackoff: true,
    expireInSeconds: 120,
    // Sign-in codes must arrive immediately, not on the next poll.
    notify: true,
  },
  { name: QUEUES.maintenance, retryLimit: 1, expireInSeconds: 600 },
  // Video transcoding can take minutes; photos are quick.
  { name: QUEUES.mediaProcess, retryLimit: 2, retryDelay: 30, expireInSeconds: 1800, notify: true },
];

export type OutboundSendJob = { outboundMessageId: string };
export type MediaProcessJob = { assetId: string };
