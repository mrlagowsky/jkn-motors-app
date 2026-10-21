"use server";

import { getActor } from "@/server/auth/next";
import { savePushSubscription, type BrowserSubscription } from "@/server/notify/push";

/** Store this browser's push subscription for the signed-in user. */
export async function savePushSubscriptionAction(sub: BrowserSubscription) {
  const actor = await getActor();
  if (!actor) return { ok: false };
  await savePushSubscription(actor, sub);
  return { ok: true };
}
