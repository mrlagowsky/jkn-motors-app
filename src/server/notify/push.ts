import { isIP } from "node:net";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { Actor } from "../authz/actor";
import { now } from "../clock";
import { db } from "../db/client";
import { pushSubscriptions } from "../db/schema";
import { validationError } from "../errors";

export type BrowserSubscription = { endpoint: string; keys: { p256dh: string; auth: string } };

/**
 * The push services of the browsers people use (Chrome, Edge, Samsung,
 * Opera: Google FCM or Windows WNS; Firefox: Mozilla; Safari: Apple). The
 * worker posts to whatever endpoint a browser hands over, so nothing else is
 * accepted: no hosts on the workshop network, no slow servers of someone's
 * choosing holding up the message queue.
 */
const PUSH_HOSTS = new Set(["fcm.googleapis.com", "android.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"]);
const PUSH_HOST_SUFFIXES = [".push.apple.com", ".notify.windows.com", ".push.services.mozilla.com"];

/** Devices kept per account; the least recently refreshed go first. */
export const MAX_PUSH_SUBSCRIPTIONS = 10;

export function isPushEndpointAllowed(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) return false;
  const host = url.hostname.toLowerCase();
  if (isIP(host) || host.startsWith("[")) return false;
  return PUSH_HOSTS.has(host) || PUSH_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

const KEY = /^[A-Za-z0-9_+/-]{16,200}={0,2}$/;

/** Store this device's push subscription for the signed-in user (and take it over from whoever had it). */
export async function savePushSubscription(actor: Actor, sub: BrowserSubscription) {
  if (
    typeof sub?.endpoint !== "string" ||
    sub.endpoint.length > 1000 ||
    !isPushEndpointAllowed(sub.endpoint) ||
    typeof sub.keys?.p256dh !== "string" ||
    typeof sub.keys?.auth !== "string" ||
    !KEY.test(sub.keys.p256dh) ||
    !KEY.test(sub.keys.auth)
  ) {
    throw validationError([{ field: "subscription", code: "invalid" }]);
  }
  await db.transaction(async (tx) => {
    await tx
      .insert(pushSubscriptions)
      .values({
        userId: actor.user.id,
        endpoint: sub.endpoint,
        p256dh: sub.keys.p256dh,
        auth: sub.keys.auth,
        userAgent: actor.userAgent?.slice(0, 300) ?? null,
        createdBy: actor.user.id,
        updatedAt: now(),
      })
      .onConflictDoUpdate({
        target: pushSubscriptions.endpoint,
        set: { userId: actor.user.id, p256dh: sub.keys.p256dh, auth: sub.keys.auth, failedAt: null, updatedAt: now() },
      });
    const extra = await tx
      .select({ id: pushSubscriptions.id })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.userId, actor.user.id))
      .orderBy(desc(pushSubscriptions.updatedAt), desc(pushSubscriptions.createdAt))
      .offset(MAX_PUSH_SUBSCRIPTIONS);
    if (extra.length) await tx.delete(pushSubscriptions).where(inArray(pushSubscriptions.id, extra.map((r) => r.id)));
  });
}

/** This device stops getting the account's notifications (sign-out on a shared phone, "Wyłącz"). */
export async function removePushSubscription(actor: Actor, endpoint: string) {
  await db
    .delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.userId, actor.user.id), eq(pushSubscriptions.endpoint, endpoint)));
}
