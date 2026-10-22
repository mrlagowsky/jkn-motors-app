import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { warsawTime } from "@/lib/calendar";
import { setClock } from "@/server/clock";
import { recordConsents } from "@/server/consents/service";
import { closeDb, db } from "@/server/db/client";
import { auditLog, consents, customerProfiles, customerRequests, outboundMessages, users, vehicles } from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import { requestDeletion } from "@/server/requests/service";
import { anonymiseCustomer, applyRetention, exportCustomerData } from "@/server/rodo/service";
import { createVehicle } from "@/server/vehicles/service";
import { actorFor, createCustomerRow, createStaff, resetDb } from "../helpers/db";

beforeEach(async () => {
  setClock(null);
  await resetDb();
});
afterAll(async () => {
  setClock(null);
  await stopProducer();
  await closeDb();
});

async function world() {
  const kuba = await createStaff({ email: "kuba@t.test", role: "admin", firstName: "Kuba" });
  const bartek = await createStaff({ email: "bartek@t.test", firstName: "Bartek" });
  const ewa = await createCustomerRow({ phone: "+48600900100", email: "ewa@t.test", firstName: "Ewa" });
  const bogdan = await createCustomerRow({ phone: "+48600900101", firstName: "Bogdan" });
  await db.update(customerProfiles).set({ staffNotes: "Płaci zawsze gotówką" }).where(eq(customerProfiles.userId, ewa.id));
  await recordConsents(db, ewa.id, { service_reminders: true, marketing_email: true }, { method: "app" }, { actorId: ewa.id });
  const { vehicle } = await createVehicle(actorFor(kuba), ewa.id, { make: "Porsche", model: "911", origin: "eu", plate: "WX 911EW", vin: "WP0ZZZ99ZTS392124" });
  await db.insert(outboundMessages).values([
    { userId: ewa.id, channel: "sms", kind: "operational", templateKey: "sign_in_code", to: "+48600900100", bodyRendered: "Kod: 123456", status: "sent" },
    { userId: ewa.id, channel: "email", kind: "operational", templateKey: "visit_ready", to: "ewa@t.test", bodyRendered: "Porsche czeka", status: "queued" },
  ]);
  return { kuba, bartek, ewa, bogdan, vehicle };
}

describe("RODO tools (spec §10, §14)", () => {
  it("the customer's own export has no staff notes or sign-in codes; nobody else's export is open to them; staff exports need an admin", async () => {
    const { kuba, bartek, ewa, bogdan } = await world();
    const own = await exportCustomerData(actorFor(ewa), ewa.id);
    expect(own.profile?.staffNotes).toBeUndefined();
    expect("contactLogs" in own).toBe(false);
    expect(own.messages.find((m) => m.templateKey === "sign_in_code")?.body).toBeNull();
    expect(own.messages.find((m) => m.templateKey === "visit_ready")?.body).toBe("Porsche czeka");
    expect(JSON.stringify(own)).not.toMatch(/passwordHash|totpSecretEnc/);

    await expect(exportCustomerData(actorFor(bogdan), ewa.id)).rejects.toMatchObject({ code: "forbidden" });
    await expect(exportCustomerData(actorFor(bartek), ewa.id)).rejects.toMatchObject({ code: "forbidden" });
    const full = await exportCustomerData(actorFor(kuba), ewa.id);
    expect(full.profile?.staffNotes).toBe("Płaci zawsze gotówką");
  });

  it("anonymising needs a fresh 2FA, removes personal data, keeps visit, consent and audit records, and closes the deletion request", async () => {
    const { kuba, ewa, vehicle } = await world();
    const request = await requestDeletion(actorFor(ewa));
    const consentRows = (await db.select().from(consents).where(eq(consents.userId, ewa.id))).length;

    await expect(anonymiseCustomer(actorFor(kuba, { mfaAt: new Date(Date.now() - 60 * 60_000) }), ewa.id, "Prośba klienta")).rejects.toMatchObject({ code: "step_up_required" });
    await anonymiseCustomer(actorFor(kuba), ewa.id, "Prośba klienta");

    const [u] = await db.select().from(users).where(eq(users.id, ewa.id));
    expect(u).toMatchObject({ firstName: "Klient", lastName: "usunięty", email: null, phone: null, status: "deactivated" });
    const [car] = await db.select().from(vehicles).where(eq(vehicles.id, vehicle.id));
    expect(car).toMatchObject({ plate: null, vin: null, make: "Porsche" });
    const messages = await db.select().from(outboundMessages).where(eq(outboundMessages.userId, ewa.id));
    expect(messages.every((m) => m.to === "[usunięto]" && m.bodyRendered === "[usunięto]")).toBe(true);
    expect(messages.find((m) => m.templateKey === "visit_ready")?.status).toBe("cancelled");
    expect((await db.select().from(consents).where(eq(consents.userId, ewa.id))).length).toBe(consentRows);
    expect((await db.select().from(auditLog).where(and(eq(auditLog.entityId, ewa.id), eq(auditLog.action, "anonymise")))).length).toBe(1);
    expect((await db.select().from(customerRequests).where(eq(customerRequests.id, request.id)))[0]).toMatchObject({ status: "closed", outcome: "anonymised" });
    // Done once.
    await expect(anonymiseCustomer(actorFor(kuba), ewa.id, "Jeszcze raz")).rejects.toMatchObject({ code: "invalid_state" });
  });

  it("retention anonymises customers with no visit for the set number of years, including e-mail-only ones", async () => {
    const { ewa } = await world();
    const emailOnly = await createCustomerRow({ phone: "+48600900102", email: "stary@t.test", firstName: "Stary" });
    await db.update(users).set({ phone: null }).where(eq(users.id, emailOnly.id));
    setClock(() => warsawTime("2033-01-10", "03:15"));
    const stats = await applyRetention();
    expect(stats.customers).toBeGreaterThanOrEqual(2);
    for (const id of [ewa.id, emailOnly.id]) {
      const [u] = await db.select().from(users).where(eq(users.id, id));
      expect(u).toMatchObject({ email: null, phone: null, lastName: "usunięty" });
    }
  });
});
