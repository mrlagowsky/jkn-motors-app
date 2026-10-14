import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { inboxFor } from "@/server/customers/queries";
import { closeDb, db } from "@/server/db/client";
import { auditLog, outboundMessages } from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import { deliverMessage, MAX_RETRIES } from "@/server/messaging/deliver";
import { queueMessage } from "@/server/messaging/outbound";
import { fakeControl } from "@/server/messaging/providers";
import { createCustomerRow, dbErrorOf, resetDb } from "../helpers/db";

beforeEach(async () => {
  fakeControl.failNext = { sms: 0, email: 0, push: 0 };
  await resetDb();
});
afterAll(async () => {
  await stopProducer();
  await closeDb();
});

async function queueSms(userId: string, to: string) {
  return queueMessage({
    userId,
    channel: "sms",
    to,
    templateKey: "visit_ready",
    vars: { pojazd: "Porsche 911", godziny: "pon.–pt." },
  });
}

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
    const rows = await db.select().from(outboundMessages).where(eq(outboundMessages.userId, c.id));
    expect(rows.find((r) => r.id === id)).toMatchObject({ status: "failed", attempts: 4 });
    expect(rows.find((r) => r.channel === "email")).toMatchObject({ status: "sent", to: "fallback@example.test", inInbox: false });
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
