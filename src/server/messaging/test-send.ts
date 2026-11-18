import { eq } from "drizzle-orm";
import { recordAudit } from "../audit/log";
import { assertAdmin, auditContext, type Actor } from "../authz/actor";
import { db } from "../db/client";
import { users } from "../db/schema";
import { getSettings } from "../settings/service";
import { channelLive } from "./channels";
import { renderEmailHtml } from "./email-html";
import { footerLines } from "./outbound";
import { emailProvider, smsProvider } from "./providers";

const SMS_TEXT = "JKN Motors: test SMS z aplikacji. Wysyłka SMS działa.";
const EMAIL_SUBJECT = "Test wysyłki e-mail";
const EMAIL_TEXT = "To wiadomość testowa z aplikacji JKN Motors. Skoro ją czytasz, wysyłka e-maili działa.";

export type TestSendResult = {
  ok: boolean;
  /** The admin's own phone or e-mail it went to. */
  to: string | null;
  /** "no_contact", "provider_not_configured", or the provider's own message (e.g. a rejected password). */
  error: string | null;
};

/**
 * Stan systemu → test: one short message to the admin's own phone or e-mail,
 * straight through the configured provider, so a wrong password, token or
 * sender name shows up here and now — not in the first customer's message.
 * The one send that bypasses the queue on purpose; nothing is stored but the
 * audit entry.
 */
export async function sendTestMessage(actor: Actor, channel: "sms" | "email"): Promise<TestSendResult> {
  assertAdmin(actor);
  const [me] = await db.select({ phone: users.phone, email: users.email }).from(users).where(eq(users.id, actor.user.id)).limit(1);
  const to = (channel === "sms" ? me?.phone : me?.email) ?? null;
  let error: string | null = null;
  if (!to) error = "no_contact";
  else if (!channelLive(channel)) error = "provider_not_configured";
  else {
    try {
      if (channel === "sms") {
        const sms = await getSettings("sms");
        await smsProvider().send({ to, body: SMS_TEXT, senderName: sms.senderName });
      } else {
        const html = renderEmailHtml({ subject: EMAIL_SUBJECT, text: EMAIL_TEXT, footerLines: await footerLines(db) });
        await emailProvider().send({ to, subject: EMAIL_SUBJECT, text: EMAIL_TEXT, html });
      }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }
  await recordAudit(db, auditContext(actor), { entity: "messaging", action: "test_send", after: { channel, ok: !error, error } });
  return { ok: !error, to, error };
}
