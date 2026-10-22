import type { DbOrTx, Tx } from "../db/client";
import { db } from "../db/client";
import { enqueue } from "../jobs/boss";
import { QUEUES, type RemindersVehicleJob } from "../jobs/queues";

/**
 * Re-run the reminder engine for one car shortly after a change (spec §5).
 * Enqueued in the caller's transaction when there is one; repeated changes
 * within half a minute collapse into one run.
 */
export async function scheduleReminderRun(conn: DbOrTx, vehicleId: string) {
  await enqueue<RemindersVehicleJob>(
    QUEUES.remindersVehicle,
    { vehicleId },
    { ...(conn === db ? {} : { tx: conn as Tx }), singletonKey: vehicleId, singletonSeconds: 30, startAfter: 2 },
  );
}
