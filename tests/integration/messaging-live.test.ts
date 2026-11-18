import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { inboxFor } from "@/server/customers/queries";
import { createCustomer, resendInvite } from "@/server/customers/service";
import { closeDb, db } from "@/server/db/client";
import { authTokens, customerProfiles, outboundMessages, users } from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import { sendCustomSms } from "@/server/messaging/custom-sms";
import { deliverMessage, REDACTED_BODY } from "@/server/messaging/deliver";
import { queueMessage } from "@/server/messaging/outbound";
import { sendTestMessage } from "@/server/messaging/test-send";
import { notifyCustomer } from "@/server/notify/service";
import { actorFor, createCustomerRow, createStaff, resetDb } from "../helpers/db";

/**
 * A live install (production, DEMO_MODE off) with SMSAPI and SMTP set up and
 * push still fake. Which channels deliver is switched per test; SMSAPI is a
 * stubbed fetch, SMTP nodemailer's JSON transport (nothing leaves).
 */
const live = vi.hoisted(() => {
  process.env.SMS_PROVIDER = "smsapi";
  process.env.SMSAPI_TOKEN = "test-token";
  process.env.EMAIL_PROVIDER = "smtp";
  process.env.SMTP_HOST = "smtp.example.test";
  process.env.EMAIL_FROM = "JKN Motors <biuro@example.test>";
  process.env.PUSH_PROVIDER = "fake";
  return { sms: true, email: false, push: false } as Record<"sms" | "email" | "push", boolean>;
});
vi.mock("@/server/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/env")>()),
  isLive: () => true,
  outboxEnabled: () => false,
}));
vi.mock("@/server/messaging/channels", () => ({ channelLive: (c: "sms" | "email" | "push") => live[c] }));
vi.mock("nodemailer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("nodemailer")>();
  return { ...actual, createTransport: () => actual.createTransport({ jsonTransport: true }) };
});

const smsapi = vi.fn(async (_url: string, init: RequestInit) => {
  const form = init.body as URLSearchParams;
  return Response.json({ count: 1, list: [{ id: `smsapi-${form.get("to")}`, points: 0.16, status: "QUEUE", error: null }] });
});

beforeEach(async () => {
  Object.assign(live, { sms: true, email: false, push: false });
  smsapi.mockClear();
  vi.stubGlobal("fetch", smsapi);
  await resetDb();
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await stopProducer();
  await closeDb();
});

const messagesOf = (userId: string) => db.select().from(outboundMessages).where(eq(outboundMessages.userId, userId));

describe("a live install never records a fake send as sent", () => {
  it("a message on a channel without a provider fails at once (no retries, no cost) and stays in the inbox", async () => {
    const c = await createCustomerRow({ phone: "+48600000101", email: "k1@example.test" });
    const id = await queueMessage({ userId: c.id, channel: "email", to: c.email!, templateKey: "visit_ready", vars: { pojazd: "Porsche 911", link: "L" } });
    expect(await deliverMessage(id!, 0)).toBe("failed");
    const [m] = await db.select().from(outboundMessages).where(eq(outboundMessages.id, id!));
    expect(m).toMatchObject({ status: "failed", error: "provider_not_configured", cost: null, sentAt: null });
    expect(await inboxFor(c.id)).toHaveLength(1);
    // Its e-mail copy can't fall back to anything; a failed SMS would go by e-mail only if e-mail worked.
    expect(await messagesOf(c.id)).toHaveLength(1);
  });

  it("goes out through SMSAPI with the right request, and a sign-in code is then hidden in the database", async () => {
    const c = await createCustomerRow({ phone: "+48600000102" });
    const id = await queueMessage({ userId: c.id, channel: "sms", to: c.phone!, templateKey: "sign_in_code", vars: { kod: "246810" }, inInbox: false });
    expect(await deliverMessage(id!, 0)).toBe("sent");
    expect(smsapi).toHaveBeenCalledTimes(1);
    const [url, init] = smsapi.mock.calls[0];
    expect(url).toBe("https://api.smsapi.pl/sms.do");
    expect(init.headers).toMatchObject({ Authorization: "Bearer test-token" });
    const form = init.body as URLSearchParams;
    expect(form.get("to")).toBe("48600000102");
    expect(form.get("message")).toContain("246810");
    expect(form.get("encoding")).toBe("utf-8");
    expect(form.get("format")).toBe("json");
    const [m] = await db.select().from(outboundMessages).where(eq(outboundMessages.id, id!));
    expect(m).toMatchObject({ status: "sent", providerMessageId: "smsapi-48600000102", bodyRendered: REDACTED_BODY, htmlRendered: null });
  });

  it("a sign-in e-mail that finally fails is hidden too", async () => {
    const c = await createCustomerRow({ phone: "+48600000103", email: "k3@example.test" });
    const id = await queueMessage({ userId: c.id, channel: "email", to: c.email!, templateKey: "sign_in_code", vars: { kod: "135790", link: "https://jkn.test/logowanie/link?t=secret" }, inInbox: false });
    expect(await deliverMessage(id!, 0)).toBe("failed");
    const [m] = await db.select().from(outboundMessages).where(eq(outboundMessages.id, id!));
    expect(m).toMatchObject({ status: "failed", bodyRendered: REDACTED_BODY, htmlRendered: null });
  });

  it("notifications use the channels that deliver, else keep one inbox copy that shows as not sent", async () => {
    const both = await createCustomerRow({ phone: "+48600000104", email: "k4@example.test" });
    const emailOnly = await createCustomerRow({ phone: "+48600000105", email: "k5@example.test" });
    await db.update(users).set({ phone: null }).where(eq(users.id, emailOnly.id));
    const notify = (customerId: string) =>
      db.transaction((tx) => notifyCustomer(tx, { customerId, templateKey: "visit_ready", vars: { pojazd: "Porsche 911" }, path: "/garaz", scope: { type: "garage" } }));

    // E-mail isn't set up: the customer with a phone gets the SMS.
    await notify(both.id);
    expect((await messagesOf(both.id)).map((m) => [m.channel, m.inInbox])).toEqual([["sms", true]]);

    // Nothing can reach the e-mail-only customer: one inbox copy, failing on the way out.
    const [id] = await notify(emailOnly.id);
    expect(await deliverMessage(id, 0)).toBe("failed");
    expect(await messagesOf(emailOnly.id)).toMatchObject([{ channel: "email", inInbox: true, status: "failed", error: "provider_not_configured" }]);
    expect(await inboxFor(emailOnly.id)).toHaveLength(1);
  });

  it("a push that can't go (push not set up) goes by SMS through SMSAPI, which takes its place", async () => {
    const c = await createCustomerRow({ phone: "+48600000106" });
    const id = await queueMessage({ userId: c.id, channel: "push", to: "push", templateKey: "visit_ready", vars: { pojazd: "Porsche 911" }, url: "/garaz" });
    expect(await deliverMessage(id!, 0)).toBe("failed");
    const rows = await messagesOf(c.id);
    expect(rows.find((m) => m.id === id)).toMatchObject({ status: "cancelled", error: "provider_not_configured" });
    expect(rows.find((m) => m.channel === "sms")).toMatchObject({ status: "sent", providerMessageId: "smsapi-48600000106", inInbox: true });
  });

  it("before SMS is set up, the day-before SMS goes by e-mail (SMTP) instead and nothing waits in Problemy", async () => {
    Object.assign(live, { sms: false, email: true });
    const c = await createCustomerRow({ phone: "+48600000107", email: "k7@example.test" });
    const id = await queueMessage({
      userId: c.id,
      channel: "sms",
      to: c.phone!,
      templateKey: "appointment_reminder",
      vars: { godzina: "09:00", pojazd: "Porsche 911", link: "https://jkn.test/s/abc" },
    });
    expect(await deliverMessage(id!, 0)).toBe("failed");
    const rows = await messagesOf(c.id);
    expect(rows.find((m) => m.id === id)).toMatchObject({ status: "cancelled", error: "provider_not_configured" });
    const email = rows.find((m) => m.channel === "email")!;
    expect(email).toMatchObject({ status: "sent", to: "k7@example.test", inInbox: true, subject: "Wiadomość od JKN Motors" });
    expect(email.providerMessageId).toMatch(/^<.+@.+>$/);
    expect(email.htmlRendered).toContain("https://jkn.test/s/abc");
    expect((await inboxFor(c.id)).map((m) => m.id)).toEqual([email.id]);
    expect(rows.filter((m) => m.status === "failed")).toHaveLength(0);
  });

  it("e-mail goes out through SMTP once it is set up", async () => {
    live.email = true;
    const c = await createCustomerRow({ phone: "+48600000108", email: "k8@example.test" });
    const id = await queueMessage({ userId: c.id, channel: "email", to: c.email!, templateKey: "visit_ready", vars: { pojazd: "Porsche 911", link: "L" } });
    expect(await deliverMessage(id!, 0)).toBe("sent");
    const [m] = await db.select().from(outboundMessages).where(eq(outboundMessages.id, id!));
    expect(m).toMatchObject({ status: "sent", error: null, cost: null });
    expect(m.providerMessageId).toMatch(/^<.+@.+>$/);
  });
});

describe("invites and one-to-one SMS on a live install", () => {
  it("an invite goes only by a channel that delivers; otherwise it stays not sent and no new link is issued", async () => {
    const staff = actorFor(await createStaff({ email: "s@t.test", capabilities: ["customers.create", "sms.send"] }));
    const a = await createCustomer(staff, { firstName: "Anna", lastName: "A", phone: "601 400 001", email: "anna@example.test" });
    expect(a.invite).toEqual({ channel: "sms", to: "+48601400001" });

    live.sms = false;
    const b = await createCustomer(staff, { firstName: "Beata", lastName: "B", phone: "601 400 002", email: "beata@example.test" });
    expect(b.invite).toEqual({ channel: null, to: null });
    const [profile] = await db.select().from(customerProfiles).where(eq(customerProfiles.userId, b.userId));
    expect(profile.inviteStatus).toBe("not_sent");
    expect(await messagesOf(b.userId)).toHaveLength(0);
    expect(await db.select().from(authTokens).where(eq(authTokens.userId, b.userId))).toHaveLength(0);

    // Resending while nothing works keeps Anna's earlier link valid.
    expect(await resendInvite(staff, a.userId)).toEqual({ channel: null, to: null });
    expect(await db.select().from(authTokens).where(and(eq(authTokens.userId, a.userId), eq(authTokens.purpose, "activation")))).toMatchObject([{ usedAt: null }]);

    await expect(sendCustomSms(staff, a.userId, { text: "Prosimy o kontakt.", transliterate: false })).rejects.toMatchObject({
      code: "validation",
      details: { issues: [{ field: "text", code: "sms_not_configured" }] },
    });
  });

  it("a test send reports a channel without a provider", async () => {
    const admin = await createStaff({ email: "admin@example.test", role: "admin" });
    expect(await sendTestMessage(actorFor(admin), "email")).toEqual({ ok: false, to: "admin@example.test", error: "provider_not_configured" });
  });
});
