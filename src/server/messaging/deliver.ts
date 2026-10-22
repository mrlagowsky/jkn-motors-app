import { and, eq } from "drizzle-orm";
import { smsCost, smsInfo } from "@/lib/sms";
import { refreshCampaignStatus } from "../campaigns/send";
import { now } from "../clock";
import { hasConsent, type ConsentType } from "../consents/service";
import { db } from "../db/client";
import { customerProfiles, outboundMessages, pushSubscriptions, users } from "../db/schema";
import { getSettings } from "../settings/service";
import { renderEmailHtml } from "./email-html";
import { emailProvider, pushProvider, PushSubscriptionGone, smsProvider } from "./providers";

/** Matches the outbound queue's retryLimit (src/server/jobs/queues.ts). */
export const MAX_RETRIES = 3;

export type DeliveryOutcome = "sent" | "skipped" | "retry" | "failed";

/**
 * Deliver one queued message. Idempotent: a message that is no longer
 * "queued" is skipped, so a duplicate job never sends twice.
 * Throws on a retryable failure so pg-boss retries with back-off.
 */
export async function deliverMessage(id: string, retryCount: number): Promise<DeliveryOutcome> {
  const [msg] = await db.select().from(outboundMessages).where(eq(outboundMessages.id, id)).limit(1);
  if (!msg || msg.status !== "queued") return "skipped";

  // Consent is checked again at send time: campaigns spread over days and reminders wait for quiet hours.
  const needed = consentNeeded(msg);
  if (needed && msg.userId && !(await hasConsent(msg.userId, needed))) {
    await db
      .update(outboundMessages)
      .set({ status: "cancelled", error: "consent_withdrawn" })
      .where(and(eq(outboundMessages.id, id), eq(outboundMessages.status, "queued")));
    if (msg.campaignId) await refreshCampaignStatus(msg.campaignId);
    return "skipped";
  }

  const outcome = await send(msg, retryCount);
  if (msg.campaignId && outcome !== "retry") await refreshCampaignStatus(msg.campaignId);
  return outcome;
}

function consentNeeded(msg: typeof outboundMessages.$inferSelect): ConsentType | null {
  if (msg.kind === "marketing") return msg.channel === "sms" ? "marketing_sms" : msg.channel === "email" ? "marketing_email" : "marketing_push";
  if (msg.templateKey?.startsWith("reminder_")) return "service_reminders";
  return null;
}

async function send(msg: typeof outboundMessages.$inferSelect, retryCount: number): Promise<DeliveryOutcome> {
  const id = msg.id;
  try {
    let providerMessageId: string;
    let cost: number | null = null;
    if (msg.channel === "sms") {
      const sms = await getSettings("sms");
      ({ providerMessageId } = await smsProvider().send({
        to: msg.to,
        body: msg.bodyRendered,
        senderName: sms.senderName,
      }));
      cost = smsCost(smsInfo(msg.bodyRendered), sms.pricePerPartGrosze);
    } else if (msg.channel === "email") {
      ({ providerMessageId } = await emailProvider().send({
        to: msg.to,
        subject: msg.subject ?? "JKN Motors",
        text: msg.bodyRendered,
        html: msg.htmlRendered,
      }));
    } else {
      providerMessageId = await deliverPush(msg);
    }
    // Only flip queued → sent, never overwrite a concurrent outcome.
    await db
      .update(outboundMessages)
      .set({ status: "sent", providerMessageId, sentAt: now(), cost, error: null, attempts: msg.attempts + 1 })
      .where(and(eq(outboundMessages.id, id), eq(outboundMessages.status, "queued")));
    return "sent";
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    const final = retryCount >= MAX_RETRIES;
    await db
      .update(outboundMessages)
      .set({ attempts: msg.attempts + 1, error, ...(final ? { status: "failed" as const } : {}) })
      .where(eq(outboundMessages.id, id));
    if (!final) throw err;
    // An invite that never arrived shows on "Do kontaktu" as bounced (spec §9).
    if (msg.templateKey === "account_invite" && msg.userId) {
      await db.update(customerProfiles).set({ inviteStatus: "bounced" }).where(eq(customerProfiles.userId, msg.userId));
    }
    await fallbackToEmail(msg);
    return "failed";
  }
}

/**
 * Push goes to every device the recipient subscribed. Gone subscriptions are
 * removed; the message fails only if no device accepted it.
 */
async function deliverPush(msg: typeof outboundMessages.$inferSelect): Promise<string> {
  if (!msg.userId) throw new Error("push message without recipient");
  const subs = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, msg.userId));
  if (subs.length === 0) throw new Error("no push subscriptions");
  const ids: string[] = [];
  let lastError: unknown = null;
  for (const s of subs) {
    try {
      const { providerMessageId } = await pushProvider().send({
        subscription: { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        title: msg.subject ?? "JKN Motors",
        body: msg.bodyRendered,
        url: msg.url,
      });
      ids.push(providerMessageId);
      await db.update(pushSubscriptions).set({ lastUsedAt: now(), failedAt: null }).where(eq(pushSubscriptions.id, s.id));
    } catch (err) {
      lastError = err;
      if (err instanceof PushSubscriptionGone) await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, s.id));
      else await db.update(pushSubscriptions).set({ failedAt: now() }).where(eq(pushSubscriptions.id, s.id));
    }
  }
  if (ids.length === 0) throw lastError ?? new Error("push failed");
  return ids.join(",");
}

/** Spec §6: a failed operational SMS falls back to email. */
async function fallbackToEmail(msg: typeof outboundMessages.$inferSelect) {
  if (msg.channel !== "sms" || msg.kind !== "operational" || !msg.userId) return;
  const [user] = await db.select({ email: users.email }).from(users).where(eq(users.id, msg.userId)).limit(1);
  if (!user?.email) return;
  const subject = "Wiadomość od JKN Motors";
  try {
    const { providerMessageId } = await emailProvider().send({
      to: user.email,
      subject,
      text: msg.bodyRendered,
      html: renderEmailHtml({ subject, text: msg.bodyRendered, footerLines: ["JKN Motors"] }),
    });
    await db.insert(outboundMessages).values({
      userId: msg.userId,
      channel: "email",
      kind: msg.kind,
      templateKey: msg.templateKey,
      senderType: msg.senderType,
      senderId: msg.senderId,
      to: user.email,
      subject,
      bodyRendered: msg.bodyRendered,
      inInbox: false, // the SMS row already represents this message in the inbox
      status: "sent",
      providerMessageId,
      sentAt: now(),
      attempts: 1,
    });
  } catch (err) {
    console.error("[deliver] email fallback failed", err);
  }
}
