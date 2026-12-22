import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { warsawTime } from "@/lib/calendar";
import { sendAppointmentMessages } from "@/server/booking/messages";
import { setClock } from "@/server/clock";
import { inboxFor } from "@/server/customers/queries";
import { closeDb, db } from "@/server/db/client";
import { auditLog, customerProfiles, messageTemplates, outboundMessages, pushSubscriptions, shortLinks, users } from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import { deliverMessage, MAX_RETRIES } from "@/server/messaging/deliver";
import { queueMessage, type QueueMessageInput } from "@/server/messaging/outbound";
import { outboxMessages } from "@/server/messaging/outbox";
import { fakeControl } from "@/server/messaging/providers";
import { hasTemplate, renderTemplate } from "@/server/messaging/templates";
import { sendTestMessage } from "@/server/messaging/test-send";
import { notifyCustomer } from "@/server/notify/service";
import { createVehicle } from "@/server/vehicles/service";
import { actorFor, createCustomerRow, createStaff, dbErrorOf, resetDb } from "../helpers/db";

beforeEach(async () => {
  setClock(null);
  fakeControl.failNext = { sms: 0, email: 0, push: 0 };
  await resetDb();
});
afterAll(async () => {
  setClock(null);
  await stopProducer();
  await closeDb();
});

async function queue(input: Omit<QueueMessageInput, "vars"> & { vars?: QueueMessageInput["vars"] }) {
  const id = await queueMessage({ vars: { pojazd: "Porsche 911", godziny: "pon.–pt.", link: "https://jkn.test/s/x" }, ...input });
  if (!id) throw new Error("not queued");
  return id;
}

async function queueSms(userId: string, to: string) {
  return queue({ userId, channel: "sms", to, templateKey: "visit_ready" });
}

/** An admin's copy of a template, switched on or off in Szablony. */
async function storeTemplate(key: string, channel: "sms" | "email" | "push", active: boolean) {
  await db.insert(messageTemplates).values({ key, channel, kind: "operational", labelPl: key, subject: channel === "sms" ? null : "Temat", bodyPl: "Tekst admina {link}", active });
}

const messagesOf = (userId: string) => db.select().from(outboundMessages).where(eq(outboundMessages.userId, userId));

describe("outbound delivery (spec §6)", () => {
  it("sends once: a duplicate job for the same message is skipped", async () => {
    const c = await createCustomerRow({ phone: "+48600000020" });
    const id = await queueSms(c.id, "+48600000020");
    expect(await deliverMessage(id, 0)).toBe("sent");
    expect(await deliverMessage(id, 0)).toBe("skipped");
    const [m] = await db.select().from(outboundMessages).where(eq(outboundMessages.id, id));
    expect(m.status).toBe("sent");
    expect(m.smsParts).toBe(2); // Polish letters → UCS-2, > 70 characters
  });

  it("retries 3 times, then fails and falls back to e-mail for operational SMS", async () => {
    const c = await createCustomerRow({ phone: "+48600000021", email: "fallback@example.test" });
    const id = await queueSms(c.id, "+48600000021");
    fakeControl.failNext.sms = 10;
    for (let retry = 0; retry < MAX_RETRIES; retry++) {
      await expect(deliverMessage(id, retry)).rejects.toThrow(/simulated failure/);
    }
    expect(await deliverMessage(id, MAX_RETRIES)).toBe("failed");
    const rows = await messagesOf(c.id);
    expect(rows.find((r) => r.id === id)).toMatchObject({ status: "failed", attempts: 4 });
    expect(rows.find((r) => r.channel === "email")).toMatchObject({ status: "sent", to: "fallback@example.test", inInbox: false });
  });

  it("an invite that reached nobody shows as bounced; one the e-mail fallback delivered doesn't", async () => {
    const phoneOnly = await createCustomerRow({ phone: "+48600000024", activated: false });
    const withEmail = await createCustomerRow({ phone: "+48600000025", email: "inv@example.test", activated: false });
    fakeControl.failNext.sms = 2;
    for (const c of [phoneOnly, withEmail]) {
      const id = await queue({ userId: c.id, channel: "sms", to: c.phone!, templateKey: "account_invite", vars: { imię: "Jan", pojazd: "auta", link: "L" }, inInbox: false });
      expect(await deliverMessage(id, MAX_RETRIES)).toBe("failed");
    }
    const status = async (userId: string) => (await db.select().from(customerProfiles).where(eq(customerProfiles.userId, userId)))[0].inviteStatus;
    expect(await status(phoneOnly.id)).toBe("bounced");
    expect(await status(withEmail.id)).toBe("sent");
    expect((await messagesOf(withEmail.id)).find((m) => m.channel === "email")).toMatchObject({ status: "sent", to: "inv@example.test" });
  });

  it("the in-app inbox only ever shows the customer's own messages", async () => {
    const a = await createCustomerRow({ phone: "+48600000022" });
    const b = await createCustomerRow({ phone: "+48600000023" });
    await queueSms(a.id, "+48600000022");
    await queueSms(b.id, "+48600000023");
    const inboxA = await inboxFor(a.id);
    expect(inboxA).toHaveLength(1);
    expect((await inboxFor(b.id))).toHaveLength(1);
    const [rowA] = await db.select().from(outboundMessages).where(eq(outboundMessages.userId, a.id));
    expect(inboxA[0].id).toBe(rowA.id);
  });

  it("the audit log is append-only", async () => {
    await db.insert(auditLog).values({ entity: "test", action: "insert" });
    expect(await dbErrorOf(db.update(auditLog).set({ action: "changed" }))).toMatch(/append-only/);
  });
});

describe("push fallback for customers without e-mail (spec §6)", () => {
  it("a push with no device left fails at once and goes by SMS instead, with a link to the same screen", async () => {
    const c = await createCustomerRow({ phone: "+48600000030" });
    const id = await queue({ userId: c.id, channel: "push", to: "push", templateKey: "visit_ready", url: "/garaz" });
    // No retries: no device will appear in the next minutes.
    expect(await deliverMessage(id, 0)).toBe("failed");
    const rows = await messagesOf(c.id);
    // The push never left: the SMS takes its place, in the inbox too, and nothing waits in Problemy.
    expect(rows.find((r) => r.id === id)).toMatchObject({ status: "cancelled", error: "no_push_device" });
    const sms = rows.find((r) => r.channel === "sms")!;
    expect(sms).toMatchObject({ status: "sent", to: "+48600000030", inInbox: true, templateKey: "visit_ready" });
    expect((await inboxFor(c.id)).map((m) => m.id)).toEqual([sms.id]);
    // 1.2.0 text (owner 15.12.2026): no promise to show the parts.
    expect(sms.bodyRendered).toMatch(/^JKN Motors: Twoje auto jest gotowe\. Porsche 911 czeka na Ciebie — możesz je odebrać\..* http:\/\/\S+\/s\/[A-Za-z0-9_-]{22}$/);
    expect(sms.smsParts).toBeGreaterThan(0);
    const [link] = await db.select().from(shortLinks).where(eq(shortLinks.customerId, c.id));
    expect(link).toMatchObject({ target: "/garaz", scope: { type: "garage" } });
  });

  it("no fallback when the same message also went by e-mail, nor to a channel the template is switched off on", async () => {
    const both = await createCustomerRow({ phone: "+48600000031", email: "both@example.test" });
    await db.insert(pushSubscriptions).values({ userId: both.id, endpoint: "https://push.example.test/a", p256dh: "k", auth: "a" });
    const ids = await db.transaction((tx) =>
      notifyCustomer(tx, { customerId: both.id, templateKey: "visit_ready", vars: { pojazd: "Porsche 911" }, path: "/garaz", scope: { type: "garage" } }),
    );
    const sent = await messagesOf(both.id);
    expect(sent.map((m) => m.channel).sort()).toEqual(["email", "push"]);
    const push = sent.find((m) => m.channel === "push")!;
    expect(await deliverMessage(sent.find((m) => m.channel === "email")!.id, 0)).toBe("sent");
    fakeControl.failNext.push = 1;
    expect(await deliverMessage(push.id, MAX_RETRIES)).toBe("failed");
    expect((await messagesOf(both.id)).filter((m) => m.channel === "sms")).toHaveLength(0);
    expect(ids).toHaveLength(2);

    // Phone only, but the SMS version of the template is switched off: nothing goes by SMS.
    await storeTemplate("visit_ready", "sms", false);
    const phoneOnly = await createCustomerRow({ phone: "+48600000032" });
    const id = await queue({ userId: phoneOnly.id, channel: "push", to: "push", templateKey: "visit_ready" });
    expect(await deliverMessage(id, 0)).toBe("failed");
    expect((await messagesOf(phoneOnly.id)).map((m) => m.channel)).toEqual(["push"]);
  });

  it("a failed SMS doesn't also go by e-mail when an e-mail copy of the same message went out", async () => {
    const c = await createCustomerRow({ phone: "+48600000033", email: "copy@example.test" });
    const [smsId, emailId] = await db.transaction(async (tx) => [
      await queueMessage({ userId: c.id, channel: "sms", to: c.phone!, templateKey: "visit_ready", vars: { pojazd: "Porsche 911", link: "L" } }, tx),
      await queueMessage({ userId: c.id, channel: "email", to: c.email!, templateKey: "visit_ready", vars: { pojazd: "Porsche 911", link: "L" } }, tx),
    ]);
    expect(await deliverMessage(emailId!, 0)).toBe("sent");
    fakeControl.failNext.sms = 1;
    expect(await deliverMessage(smsId!, MAX_RETRIES)).toBe("failed");
    expect((await messagesOf(c.id)).filter((m) => m.channel === "email")).toHaveLength(1);
  });
});

describe("templates switched off in Szablony (spec §9)", () => {
  it("are not sent at all — the built-in text never stands in — except sign-in and invite messages", async () => {
    const c = await createCustomerRow({ phone: "+48600000040", email: "off@example.test" });
    await storeTemplate("visit_ready", "sms", false);
    expect(await renderTemplate("visit_ready", "sms", { pojazd: "X" })).toBeNull();
    expect(await hasTemplate("visit_ready", "sms")).toBe(false);
    expect(await queueMessage({ userId: c.id, channel: "sms", to: c.phone!, templateKey: "visit_ready", vars: { pojazd: "X" } })).toBeNull();
    expect(await messagesOf(c.id)).toHaveLength(0);

    // Text an employee wrote goes even if the template it started from is off.
    await storeTemplate("custom_please_call", "sms", false);
    const composed = await queueMessage({ userId: c.id, channel: "sms", to: c.phone!, templateKey: "custom_please_call", vars: {}, composed: { body: "Prosimy o kontakt.", kind: "operational" } });
    expect(typeof composed).toBe("string");

    // Sign-in codes can't be switched off, even by a stray database row.
    await storeTemplate("sign_in_code", "sms", false);
    expect(await queueMessage({ userId: c.id, channel: "sms", to: c.phone!, templateKey: "sign_in_code", vars: { kod: "123456" }, inInbox: false })).toEqual(expect.any(String));
  });

  it("notifications skip that channel; the day-before reminder isn't queued (no link created)", async () => {
    setClock(() => warsawTime("2027-02-01", "10:00"));
    const admin = await createStaff({ email: "kuba@t.test", role: "admin" });
    const c = await createCustomerRow({ phone: "+48600000041", email: "k@t.test" });
    const { vehicle } = await createVehicle(actorFor(admin), c.id, { make: "Porsche", model: "911", origin: "eu" });
    await storeTemplate("visit_ready", "email", false);
    await db.transaction((tx) =>
      notifyCustomer(tx, { customerId: c.id, templateKey: "visit_ready", vars: { pojazd: "Porsche 911" }, path: "/garaz", scope: { type: "garage" } }),
    );
    // E-mail off, no push device: the SMS is the one copy, and it is the inbox copy.
    expect((await messagesOf(c.id)).map((m) => [m.channel, m.inInbox])).toEqual([["sms", true]]);

    await storeTemplate("appointment_reminder", "sms", false);
    await db.transaction((tx) => sendAppointmentMessages(tx, { customerId: c.id, vehicleId: vehicle.id, day: "2027-02-04", time: "09:00", path: "/terminy/1", senderId: null }));
    const keys = (await messagesOf(c.id)).map((m) => m.templateKey);
    expect(keys).toContain("appointment_confirmed");
    expect(keys).not.toContain("appointment_reminder");
    expect(await db.select().from(shortLinks).where(and(eq(shortLinks.customerId, c.id), eq(shortLinks.target, "/terminy")))).toHaveLength(0);
  });
});

describe("development outbox and test sends (admin only)", () => {
  it("the outbox is admin-only and never shows sign-in codes or invite links", async () => {
    const admin = actorFor(await createStaff({ email: "a@t.test", role: "admin" }));
    const employee = actorFor(await createStaff({ email: "e@t.test" }));
    const c = await createCustomerRow({ phone: "+48600000050" });
    await queue({ userId: c.id, channel: "sms", to: c.phone!, templateKey: "sign_in_code", vars: { kod: "654321" }, inInbox: false });
    await queueSms(c.id, c.phone!);
    await expect(outboxMessages(employee)).rejects.toMatchObject({ code: "forbidden" });
    const rows = await outboxMessages(admin);
    expect(rows.find((m) => m.templateKey === "sign_in_code")).toMatchObject({ hidden: true, body: null });
    expect(rows.find((m) => m.templateKey === "visit_ready")).toMatchObject({ hidden: false, body: expect.stringContaining("Porsche 911") });
    // Outside a live install (here: tests) the codes stay in the database for the outbox and demo:code.
    const [code] = await db.select().from(outboundMessages).where(eq(outboundMessages.templateKey, "sign_in_code"));
    expect(await deliverMessage(code.id, 0)).toBe("sent");
    const [after] = await db.select().from(outboundMessages).where(eq(outboundMessages.id, code.id));
    expect(after.bodyRendered).toContain("654321");
  });

  it("a test SMS or e-mail goes to the admin's own contact, is audited, and says what is missing", async () => {
    const admin = await createStaff({ email: "a@t.test", role: "admin" });
    await db.update(users).set({ phone: "+48600000060" }).where(eq(users.id, admin.id));
    expect(await sendTestMessage(actorFor(admin), "sms")).toEqual({ ok: true, to: "+48600000060", error: null });
    expect(await sendTestMessage(actorFor(admin), "email")).toEqual({ ok: true, to: "a@t.test", error: null });
    fakeControl.failNext.email = 1;
    expect(await sendTestMessage(actorFor(admin), "email")).toEqual({ ok: false, to: "a@t.test", error: "Fake email provider: simulated failure" });
    const noPhone = await createStaff({ email: "b@t.test", role: "admin" });
    expect(await sendTestMessage(actorFor(noPhone), "sms")).toEqual({ ok: false, to: null, error: "no_contact" });
    await expect(sendTestMessage(actorFor(await createStaff({ email: "e@t.test" })), "sms")).rejects.toMatchObject({ code: "forbidden" });
    const audits = await db.select().from(auditLog).where(eq(auditLog.action, "test_send"));
    expect(audits).toHaveLength(4);
    // Nothing lands in the message log: a test isn't a message to anyone.
    expect(await db.select().from(outboundMessages)).toHaveLength(0);
  });
});
