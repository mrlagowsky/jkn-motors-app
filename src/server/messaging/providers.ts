import { randomUUID } from "node:crypto";
import { env } from "../env";

/**
 * Provider interfaces (spec §12): SMS, email and push swap by configuration,
 * not code changes. Real providers (EU-based, with a data processing
 * agreement) are added here once chosen [BRAK].
 */
export type SendResult = { providerMessageId: string };

export interface SmsProvider {
  send(msg: { to: string; body: string; senderName: string | null }): Promise<SendResult>;
}

export interface EmailProvider {
  send(msg: { to: string; subject: string; text: string; html?: string | null }): Promise<SendResult>;
}

export interface PushProvider {
  send(msg: { endpoint: string; title: string; body: string; url?: string | null }): Promise<SendResult>;
}

/**
 * Fake providers: nothing leaves the machine. Messages are visible in the
 * outbound_messages table (and at /dev/outbox in development). Tests can make
 * them fail to exercise retries and fallbacks.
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
    return fake("push", () => `→ ${m.endpoint.slice(0, 40)}…: ${m.title}`);
  },
};

export function smsProvider(): SmsProvider {
  switch (env().SMS_PROVIDER) {
    case "fake":
      return fakeSms;
  }
}

export function emailProvider(): EmailProvider {
  switch (env().EMAIL_PROVIDER) {
    case "fake":
      return fakeEmail;
  }
}

export function pushProvider(): PushProvider {
  switch (env().PUSH_PROVIDER) {
    case "fake":
      return fakePush;
  }
}
