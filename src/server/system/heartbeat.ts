import { hostname } from "node:os";
import pkg from "../../../package.json";
import { now } from "../clock";
import type { DbOrTx } from "../db/client";
import { getSystemState, setSystemState, type WorkerHeartbeat } from "./state";

/** The version of this code (package.json), shown on Stan systemu and sent in the heartbeat. */
export const APP_VERSION: string = pkg.version;

/** The worker writes its heartbeat this often… */
export const HEARTBEAT_INTERVAL_MS = 60_000;
/** …and counts as down after this long without one (banner, Stan systemu, /api/health). */
export const HEARTBEAT_STALE_MS = 5 * 60_000;

/** Called by the worker every minute: it is alive, since when, where, and whether it can convert videos. */
export async function writeHeartbeat(info: { startedAt: Date; ffmpeg: boolean }) {
  await setSystemState("worker.heartbeat", {
    at: now().toISOString(),
    startedAt: info.startedAt.toISOString(),
    pid: process.pid,
    host: hostname(),
    version: APP_VERSION,
    ffmpeg: info.ffmpeg,
  });
}

export type HeartbeatView = {
  heartbeat: WorkerHeartbeat | null;
  /** Milliseconds since the last heartbeat; null when the worker never wrote one. */
  ageMs: number | null;
  alive: boolean;
};

export async function workerHeartbeat(conn?: DbOrTx): Promise<HeartbeatView> {
  const heartbeat = await getSystemState("worker.heartbeat", conn);
  const ageMs = heartbeat ? Math.max(0, now().getTime() - new Date(heartbeat.at).getTime()) : null;
  return { heartbeat, ageMs, alive: ageMs !== null && ageMs < HEARTBEAT_STALE_MS };
}
