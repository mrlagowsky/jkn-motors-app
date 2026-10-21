import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { setClock } from "@/server/clock";
import { createCustomerWithVehicle } from "@/server/customers/service";
import { closeDb, db } from "@/server/db/client";
import { auditLog, outboundMessages } from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import { customSmsContext, sendCustomSms } from "@/server/messaging/custom-sms";
import { openShortLink } from "@/server/notify/short-links";
import { actorFor, createStaff, linkIn, resetDb } from "../helpers/db";

beforeEach(async () => {
  setClock(null);
  await resetDb();
});
afterAll(async () => {
  await stopProducer();
  await closeDb();
});

async function setup() {
  const sender = await createStaff({ email: "sms@t.test", firstName: "Kuba", capabilities: ["sms.send", "customers.create"] });
  const plain = await createStaff({ email: "nosms@t.test", capabilities: ["customers.create"] });
  const a = await createCustomerWithVehicle(actorFor(sender), {
    customer: { firstName: "Łukasz", lastName: "A", phone: "601 300 001" },
    vehicle: { make: "Ford", model: "Mustang", origin: "usa" },
  });
  const b = await createCustomerWithVehicle(actorFor(sender), {
    customer: { firstName: "Beata", lastName: "B", phone: "601 300 002" },
    vehicle: { make: "Porsche", model: "911", origin: "eu" },
  });
  return { sender, plain, a, b };
}

describe("custom SMS to one customer (spec §6, scenario 6)", () => {
  it("needs sms.send", async () => {
    const s = await setup();
    await expect(customSmsContext(actorFor(s.plain), s.a.userId)).rejects.toMatchObject({ code: "forbidden" });
    await expect(sendCustomSms(actorFor(s.plain), s.a.userId, { text: "Hej", transliterate: false })).rejects.toMatchObject({ code: "forbidden" });
  });

  it("shows the no-marketing-consent warning flag and offers the custom templates", async () => {
    const s = await setup();
    const ctx = await customSmsContext(actorFor(s.sender), s.a.userId);
    expect(ctx.marketingConsent).toBe(false);
    expect(ctx.templates.map((t) => t.key)).toEqual(expect.arrayContaining(["custom_please_call", "custom_question_answered"]));
    expect(ctx.cars).toHaveLength(1);
  });

  it("fills placeholders, appends a car short link, records the sender and audits", async () => {
    const s = await setup();
    const res = await sendCustomSms(actorFor(s.sender), s.a.userId, {
      text: "{imię}, {pojazd} czeka na odbiór.",
      vehicleId: s.a.vehicleId,
      templateKey: null,
      transliterate: false,
    });
    const [msg] = await db.select().from(outboundMessages).where(eq(outboundMessages.id, res.id));
    expect(msg).toMatchObject({ channel: "sms", kind: "operational", templateKey: "custom_free", senderType: "employee", senderId: s.sender.id, to: "+48601300001" });
    expect(msg.bodyRendered).toMatch(/^Łukasz, Ford Mustang czeka na odbiór\. http:\/\/\S+\/s\/[A-Za-z0-9_-]{22}$/);
    expect(msg.smsParts).toBe(res.parts);

    const token = linkIn(msg.bodyRendered)!.split("/s/")[1];
    const link = await openShortLink(token);
    expect(link).toMatchObject({ customerId: s.a.userId, target: `/garaz/${s.a.vehicleId}`, scope: { type: "vehicle", vehicleId: s.a.vehicleId } });

    const [audit] = await db.select().from(auditLog).where(and(eq(auditLog.entityId, s.a.userId), eq(auditLog.action, "sms_sent")));
    expect(audit.actorId).toBe(s.sender.id);
  });

  it("transliterates on request and never links another customer's car", async () => {
    const s = await setup();
    const res = await sendCustomSms(actorFor(s.sender), s.a.userId, { text: "Dzień dobry, mamy części.", transliterate: true });
    const [msg] = await db.select().from(outboundMessages).where(eq(outboundMessages.id, res.id));
    expect(msg.bodyRendered.startsWith("Dzien dobry, mamy czesci. http")).toBe(true);
    await expect(
      sendCustomSms(actorFor(s.sender), s.a.userId, { text: "Hej {pojazd}", vehicleId: s.b.vehicleId, transliterate: false }),
    ).rejects.toMatchObject({ code: "validation" });
  });

  it("refuses an empty or over-long message", async () => {
    const s = await setup();
    await expect(sendCustomSms(actorFor(s.sender), s.a.userId, { text: "   ", transliterate: false })).rejects.toMatchObject({ code: "validation" });
    await expect(sendCustomSms(actorFor(s.sender), s.a.userId, { text: "ż".repeat(500), transliterate: false })).rejects.toMatchObject({ code: "validation" });
  });
});
