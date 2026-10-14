"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { recordAudit } from "@/server/audit/log";
import { clearSessionCookie, getActor } from "@/server/auth/next";
import { revokeSession, SESSION_COOKIE } from "@/server/auth/sessions";
import { db } from "@/server/db/client";

/** Sign out this device: the server-side session is revoked, not just the cookie dropped. */
export async function signOutAction() {
  const actor = await getActor();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (actor && token) {
    await revokeSession(actor.sessionId);
    await recordAudit(db, { actorId: actor.user.id, ip: actor.ip, userAgent: actor.userAgent }, {
      entity: "session",
      entityId: actor.sessionId,
      action: "sign_out",
    });
  }
  await clearSessionCookie();
  redirect(actor && actor.user.role !== "customer" ? "/zespol/logowanie" : "/logowanie");
}
