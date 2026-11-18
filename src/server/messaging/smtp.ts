import type { SendMailOptions, SMTPTransportOptions } from "nodemailer";
import type { Env } from "../env";
import type { EmailProvider } from "./providers";

/**
 * E-mail over SMTP (EMAIL_PROVIDER=smtp): any mailbox that allows SMTP
 * sending, e.g. the workshop's own address. Every message goes as plain text
 * plus the branded HTML built from it (email-html.ts).
 */

/** Connection settings from the environment. */
export function smtpOptions(e: Pick<Env, "SMTP_HOST" | "SMTP_PORT" | "SMTP_SECURE" | "SMTP_USER" | "SMTP_PASSWORD">): SMTPTransportOptions {
  const secure = e.SMTP_SECURE === "on";
  return {
    host: e.SMTP_HOST,
    port: e.SMTP_PORT,
    secure,
    // Port 587: upgrade with STARTTLS and never log in over plain text.
    requireTLS: !secure,
    auth: e.SMTP_USER ? { user: e.SMTP_USER, pass: e.SMTP_PASSWORD ?? "" } : undefined,
    // A server that stops answering fails the attempt (and pg-boss retries)
    // well before the delivery job expires (2 minutes).
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
    dnsTimeout: 10_000,
  };
}

/** What the provider needs from a nodemailer transport (a stub in tests). */
export type Mailer = { sendMail(mail: SendMailOptions): Promise<{ messageId?: string }> };

export function smtpProvider(mailer: Mailer, sender: { from: string; replyTo: string | null }): EmailProvider {
  return {
    async send(m) {
      const info = await mailer.sendMail({
        from: sender.from,
        to: m.to,
        ...(sender.replyTo ? { replyTo: sender.replyTo } : {}),
        subject: m.subject,
        text: m.text,
        ...(m.html ? { html: m.html } : {}),
      });
      return { providerMessageId: info.messageId || `smtp-${Date.now()}` };
    },
  };
}
