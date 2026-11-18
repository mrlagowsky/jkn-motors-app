import { randomUUID } from "node:crypto";
import { createTransport } from "nodemailer";
import webpush from "web-push";
import { env, isLive, isProduction } from "../env";
import { smsapiProvider } from "./smsapi";
import { smtpOptions, smtpProvider } from "./smtp";

/**
 * Provider interfaces (spec §12): SMS, email and push swap by configuration,
 * not code changes. SMS_PROVIDER=smsapi (SMSAPI.pl) and EMAIL_PROVIDER=smtp
 * (any mailbox that allows SMTP sending) are the real ones; web push needs no
 * third-party account: set PUSH_PROVIDER=webpush and the VAPID keys.
 */
export type SendResult = { providerMessageId: string };

/** Which message this is, for log lines only (never sent to the provider). */
export type MessageRef = { id: string; templateKey: string | null };

export interface SmsProvider {
  send(msg: { to: string; body: string; senderName: string | null; ref?: MessageRef }): Promise<SendResult>;
}

export interface EmailProvider {
  send(msg: { to: string; subject: string; text: string; html?: string | null; ref?: MessageRef }): Promise<SendResult>;
}

export type PushTarget = { endpoint: string; keys: { p256dh: string; auth: string } };

/** Thrown when the push service says the subscription no longer exists. */
export class PushSubscriptionGone extends Error {}

/**
 * A failure that retrying won't fix — no provider set up for the channel, no
 * device to push to: the message fails at once and the fallback runs.
 */
export class Undeliverable extends Error {}

export interface PushProvider {
  send(msg: { subscription: PushTarget; title: string; body: string; url?: string | null }): Promise<SendResult>;
}

/** "+48******101", "j***@example.com": enough to tell messages apart in a log, not to reach anyone. */
export function maskRecipient(to: string): string {
  const at = to.indexOf("@");
  if (at > 0) return `${to[0]}***${to.slice(at)}`;
  if (/^\+?\d{7,}$/.test(to)) return `${to.slice(0, 3)}${"*".repeat(to.length - 6)}${to.slice(-3)}`;
  return to.length > 24 ? `${to.slice(0, 24)}…` : to;
}

/**
 * Fake providers: nothing leaves the machine. Messages are visible in the
 * outbound_messages table (and at /admin/wiadomosci in development). Tests
 * can make them fail to exercise retries and fallbacks.
 */
export const fakeControl = {
  failNext: { sms: 0, email: 0, push: 0 },
  log: process.env.NODE_ENV !== "test",
};

function fake(channel: keyof typeof fakeControl.failNext, to: string, ref: MessageRef | undefined, describe: () => string) {
  // Backstop: on a live install nothing is "sent" through a fake (deliver.ts checks channelLive first).
  if (isLive()) throw new Undeliverable("provider_not_configured");
  if (fakeControl.failNext[channel] > 0) {
    fakeControl.failNext[channel] -= 1;
    throw new Error(`Fake ${channel} provider: simulated failure`);
  }
  // Bodies hold sign-in codes and invite links: only a development machine prints them.
  if (fakeControl.log) {
    console.log(isProduction() ? `[fake ${channel}] ${ref?.templateKey ?? "-"} → ${maskRecipient(to)}` : `[fake ${channel}] ${describe()}`);
  }
  return { providerMessageId: `fake-${channel}-${randomUUID()}` };
}

const fakeSms: SmsProvider = {
  async send(m) {
    return fake("sms", m.to, m.ref, () => `→ ${m.to}: ${m.body}`);
  },
};
const fakeEmail: EmailProvider = {
  async send(m) {
    return fake("email", m.to, m.ref, () => `→ ${m.to}: ${m.subject}\n${m.text}`);
  },
};
const fakePush: PushProvider = {
  async send(m) {
    return fake("push", "push", undefined, () => `→ ${m.subscription.endpoint.slice(0, 40)}…: ${m.title}`);
  },
};

/** Push services reject payloads over ~4 KB; a long staff answer is cut, the app shows it whole. */
function clip(text: string, max: number) {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

const webPush: PushProvider = {
  async send(m) {
    const e = env();
    if (!e.VAPID_PUBLIC_KEY || !e.VAPID_PRIVATE_KEY) throw new Undeliverable("provider_not_configured");
    try {
      const res = await webpush.sendNotification(
        m.subscription,
        JSON.stringify({ title: clip(m.title, 80), body: clip(m.body, 240), url: m.url ?? "/" }),
        {
          TTL: 24 * 3600,
          vapidDetails: { subject: e.VAPID_SUBJECT, publicKey: e.VAPID_PUBLIC_KEY, privateKey: e.VAPID_PRIVATE_KEY },
        },
      );
      return { providerMessageId: res.headers?.location ?? `push-${randomUUID()}` };
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) throw new PushSubscriptionGone(`push subscription gone (${status})`);
      throw err;
    }
  },
};

// One instance per process: env() never changes after the first read.
let smsapi: SmsProvider | undefined;
let smtp: EmailProvider | undefined;

export function smsProvider(): SmsProvider {
  const e = env();
  switch (e.SMS_PROVIDER) {
    case "fake":
      return fakeSms;
    case "smsapi":
      // env() requires SMSAPI_TOKEN with SMS_PROVIDER=smsapi.
      return (smsapi ??= smsapiProvider({ token: e.SMSAPI_TOKEN!, url: e.SMSAPI_URL, test: e.SMSAPI_TEST === "on" }));
  }
}

export function emailProvider(): EmailProvider {
  const e = env();
  switch (e.EMAIL_PROVIDER) {
    case "fake":
      return fakeEmail;
    case "smtp":
      // env() requires SMTP_HOST and EMAIL_FROM with EMAIL_PROVIDER=smtp.
      return (smtp ??= smtpProvider(createTransport(smtpOptions(e)), { from: e.EMAIL_FROM!, replyTo: e.EMAIL_REPLY_TO || null }));
  }
}

export function pushProvider(): PushProvider {
  switch (env().PUSH_PROVIDER) {
    case "fake":
      return fakePush;
    case "webpush":
      return webPush;
  }
}

/** The public key browsers need to subscribe, when web push is configured. */
export function vapidPublicKey(): string | null {
  const e = env();
  return e.PUSH_PROVIDER === "webpush" && e.VAPID_PUBLIC_KEY ? e.VAPID_PUBLIC_KEY : null;
}
