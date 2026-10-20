import { and, eq } from "drizzle-orm";
import type { Actor } from "../authz/actor";
import { db } from "../db/client";
import { pushSubscriptions } from "../db/schema";
import { validationError } from "../errors";

export type BrowserSubscription = { endpoint: string; keys: { p256dh: string; auth: string } };

/** Store this device's push subscription for the signed-in user. */
export async function savePushSubscription(actor: Actor, sub: BrowserSubscription) {
  if (
    typeof sub?.endpoint !== "string" ||
    !/^https:\/\//.test(sub.endpoint) ||
    sub.endpoint.length > 1000 ||
    typeof sub.keys?.p256dh !== "string" ||
    typeof sub.keys?.auth !== "string"
  ) {
    throw validationError([{ field: "subscription", code: "invalid" }]);
  }
  await db
    .insert(pushSubscriptions)
    .values({
      userId: actor.user.id,
      endpoint: sub.endpoint,
      p256dh: sub.keys.p256dh,
      auth: sub.keys.auth,
      userAgent: actor.userAgent?.slice(0, 300) ?? null,
      createdBy: actor.user.id,
    })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: { userId: actor.user.id, p256dh: sub.keys.p256dh, auth: sub.keys.auth, failedAt: null },
    });
}

export async function removePushSubscription(actor: Actor, endpoint: string) {
  await db
    .delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.userId, actor.user.id), eq(pushSubscriptions.endpoint, endpoint)));
}
