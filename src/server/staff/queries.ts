import { count, eq } from "drizzle-orm";
import { assertStaff, type Actor } from "../authz/actor";
import { db } from "../db/client";
import { outboundMessages } from "../db/schema";

/** Today's counts on the staff home screen. Visits and requests join in phases 1–2. */
export async function todayCounts(actor: Actor) {
  assertStaff(actor);
  const [failed] = await db
    .select({ n: count() })
    .from(outboundMessages)
    .where(eq(outboundMessages.status, "failed"));
  return { inWorkshop: 0, ready: 0, requests: 0, failedMessages: failed?.n ?? 0 };
}
