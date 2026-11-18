import { randomUUID } from "node:crypto";
import webpush from "web-push";
import { env } from "../env";

/**
 * Provider interfaces (spec §12): SMS, email and push swap by configuration,
 * not code changes. Real SMS/e-mail providers (EU-based, with a data
 * processing agreement) are added here once chosen [BRAK]. Web push needs no
 * third-party account: set PUSH_PROVIDER=webpush and the VAPID keys.
 */
export type SendResult = { providerMessageId: string };

export interface SmsProvider {
  send(msg: { to: string; body: string; senderName: string | null }): Promise<SendResult>;
}

export interface EmailProvider {
  send(msg: { to: string; subject: string; text: string; html?: string | null }): Promise<SendResult>;
}

export type PushTarget = { endpoint: string; keys: { p256dh: string; auth: string } };

/** Thrown when the push service says the subscription no longer exists. */
export class PushSubscriptionGone extends Error {}

export interface PushProvider {
  send(msg: { subscription: PushTarget; title: string; body: string; url?: string | null }): Promise<SendResult>;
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

function fake(channel: keyof typeof fakeControl.failNext, describe: () => string) {
  if (fakeControl.failNext[channel] > 0) {
    fakeControl.failNext[channel] -= 1;
    throw new Error(`Fake ${channel} provider: simulated failure`);
  }
  if (fakeControl.log) console.log(`[fake ${channel}] ${describe()}`);
  return { providerMessageId: `fake-${channel}-${randomUUID()}` };
}

const fakeSms: SmsProvider = {
  async send(m) {
    return fake("sms", () => `→ ${m.to}: ${m.body}`);
  },
};
const fakeEmail: EmailProvider = {
  async send(m) {
    return fake("email", () => `→ ${m.to}: ${m.subject}\n${m.text}`);
  },
};
const fakePush: PushProvider = {
  async send(m) {
    return fake("push", () => `→ ${m.subscription.endpoint.slice(0, 40)}…: ${m.title}`);
  },
};

const webPush: PushProvider = {
  async send(m) {
    const e = env();
    if (!e.VAPID_PUBLIC_KEY || !e.VAPID_PRIVATE_KEY) throw new Error("VAPID keys are not configured");
    try {
      const res = await webpush.sendNotification(
        m.subscription,
        JSON.stringify({ title: m.title, body: m.body, url: m.url ?? "/" }),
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

export function smsProvider(): SmsProvider {
  switch (env().SMS_PROVIDER) {
    case "fake":
      return fakeSms;
    default:
      throw new Error(`SMS provider ${env().SMS_PROVIDER} is not implemented yet`);
  }
}

export function emailProvider(): EmailProvider {
  switch (env().EMAIL_PROVIDER) {
    case "fake":
      return fakeEmail;
    default:
      throw new Error(`E-mail provider ${env().EMAIL_PROVIDER} is not implemented yet`);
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
