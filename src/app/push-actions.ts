"use server";

import { getActor } from "@/server/auth/next";
import { isDomainError } from "@/server/errors";
import { savePushSubscription, type BrowserSubscription } from "@/server/notify/push";

/**
 * Store this browser's push subscription for the signed-in user. Also called
 * on every visit to a screen with the push toggle, so a device always belongs
 * to whoever is signed in on it now. ok: false when the browser's push service
 * isn't one we send to.
 */
export async function savePushSubscriptionAction(sub: BrowserSubscription) {
  const actor = await getActor();
  if (!actor) return { ok: false };
  try {
    await savePushSubscription(actor, sub);
  } catch (err) {
    if (isDomainError(err)) return { ok: false };
    throw err;
  }
  return { ok: true };
}
