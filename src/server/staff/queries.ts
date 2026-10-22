import { and, count, eq, inArray, isNull } from "drizzle-orm";
import { assertStaff, type Actor } from "../authz/actor";
import { db } from "../db/client";
import { customerRequests, outboundMessages } from "../db/schema";

/** Today's counts on the staff home screen (spec §9): requests waiting, failed sends nobody has dealt with. */
export async function todayCounts(actor: Actor) {
  assertStaff(actor);
  const [[failed], [requests]] = await Promise.all([
    db
      .select({ n: count() })
      .from(outboundMessages)
      .where(and(eq(outboundMessages.status, "failed"), isNull(outboundMessages.handledAt))),
    db.select({ n: count() }).from(customerRequests).where(inArray(customerRequests.status, ["new", "in_progress"])),
  ]);
  return { requests: requests?.n ?? 0, failedMessages: failed?.n ?? 0 };
}
