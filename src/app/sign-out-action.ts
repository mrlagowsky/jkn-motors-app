"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { recordAudit } from "@/server/audit/log";
import { clearSessionCookie, getActor } from "@/server/auth/next";
import { revokeSession, SESSION_COOKIE } from "@/server/auth/sessions";
import { db } from "@/server/db/client";
import { removePushSubscription } from "@/server/notify/push";

/**
 * Sign out this device: the server-side session is revoked, not just the
 * cookie dropped. This device's push subscription (sent along by the button)
 * stops belonging to the account, so on a shared phone the next person
 * doesn't get the previous one's notifications.
 */
export async function signOutAction(form?: FormData) {
  const actor = await getActor();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (actor && token) {
    const endpoint = form?.get("pushEndpoint");
    if (typeof endpoint === "string" && endpoint) await removePushSubscription(actor, endpoint);
    await db.transaction(async (tx) => {
      await revokeSession(actor.sessionId, tx);
      await recordAudit(tx, { actorId: actor.user.id, ip: actor.ip, userAgent: actor.userAgent }, {
        entity: "session",
        entityId: actor.sessionId,
        action: "sign_out",
      });
    });
  }
  await clearSessionCookie();
  redirect(actor && actor.user.role !== "customer" ? "/zespol/logowanie" : "/logowanie");
}
