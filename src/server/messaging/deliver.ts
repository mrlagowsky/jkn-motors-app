import { and, eq } from "drizzle-orm";
import { smsCost, smsInfo } from "@/lib/sms";
import { now } from "../clock";
import { db } from "../db/client";
import { outboundMessages, users } from "../db/schema";
import { getSettings } from "../settings/service";
import { renderEmailHtml } from "./email-html";
import { emailProvider, pushProvider, smsProvider } from "./providers";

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
      ({ providerMessageId } = await pushProvider().send({
        endpoint: msg.to,
        title: msg.subject ?? "JKN Motors",
        body: msg.bodyRendered,
      }));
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
    await fallbackToEmail(msg);
    return "failed";
  }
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
