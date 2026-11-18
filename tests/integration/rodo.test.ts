import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { warsawTime } from "@/lib/calendar";
import { setClock } from "@/server/clock";
import { recordConsents } from "@/server/consents/service";
import { closeDb, db } from "@/server/db/client";
import {
  appointments,
  auditLog,
  campaigns,
  consents,
  customerProfiles,
  customerRequests,
  mediaAssets,
  outboundMessages,
  quotes,
  recommendations,
  reminders,
  settings,
  users,
  vehicles,
  visits,
} from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import { requestDeletion } from "@/server/requests/service";
import { PERSONAL_DATA } from "@/server/rodo/personal-data";
import { anonymiseCustomer, applyRetention, exportCustomerData } from "@/server/rodo/service";
import { createVehicle } from "@/server/vehicles/service";
import { checkIn, closeBackfill } from "@/server/visits/service";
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

/** Retention is a [PROPOZYCJA]/[BRAK] setting: tests set it explicitly. */
const retention = (value: { mediaMonthsAfterClose: number | null; recordsAnonymiseYears: number | null }) =>
  db.insert(settings).values({ key: "retention", value });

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

/** Ewa's history with everything staff note down about her, a quote she accepted in the app and a booking ahead. */
async function history(w: Awaited<ReturnType<typeof world>>) {
  const [visit] = await db
    .insert(visits)
    .values({
      number: "JKN-2026-0001",
      vehicleId: w.vehicle.id,
      customerId: w.ewa.id,
      status: "in_progress",
      customerRequest: "Stuki z przodu",
      diagnosisNoVideoReason: "Klientka nie chce nagrań",
      scopeApproval: { method: "phone", at: new Date().toISOString(), employeeId: w.kuba.id, note: "Dzwoniłem dwa razy" },
      qualityCheck: { checkedBy: w.bartek.id, at: new Date().toISOString(), items: [], passed: false, comment: "Wyciek spod miski" },
    })
    .returning();
  const [quote] = await db
    .insert(quotes)
    .values({
      visitId: visit.id,
      version: 1,
      type: "initial",
      status: "accepted",
      lines: [{ itemId: visit.id, name: "Klocki", kind: "replaced", component: null, description: null, parts: [], labourHours: 1.5, labourNetGrosze: 10000, partsNetGrosze: 20000, vatRate: 23, grossGrosze: 36900 }],
      netGrosze: 30000,
      grossGrosze: 36900,
      message: "Pani Ewo, klocki do wymiany.",
      validUntil: "2030-01-01",
      sentAt: new Date(),
      sentBy: w.kuba.id,
      decision: { by: w.ewa.id, at: new Date().toISOString(), method: "app", note: "Proszę o oryginalne części", ip: "10.1.2.3", userAgent: "Safari iPhone" },
      decidedAt: new Date(),
    })
    .returning();
  const [booked] = await db
    .insert(reminders)
    .values({ vehicleId: w.vehicle.id, sourceType: "manual", title: "Wymiana opon", dueDate: "2030-01-10", state: "booked", note: "Nie stać jej teraz" })
    .returning();
  const [declined] = await db
    .insert(reminders)
    .values({ vehicleId: w.vehicle.id, sourceType: "manual", title: "Klimatyzacja", dueDate: "2030-02-10", state: "dismissed", closedReason: "declined: Mąż serwisuje sam" })
    .returning();
  const [rec] = await db
    .insert(recommendations)
    .values({ vehicleId: w.vehicle.id, visitId: visit.id, title: "Amortyzatory", status: "declined", declinedReason: "Odmówiła przez telefon" })
    .returning();
  const [booking] = await db
    .insert(appointments)
    .values({
      customerId: w.ewa.id,
      vehicleId: w.vehicle.id,
      day: "2030-01-07",
      part: "morning",
      endDay: "2030-01-07",
      endPart: "afternoon",
      halfDays: 2,
      services: ["wulkanizacja"],
      what: "Opony zimowe z piwnicy sąsiada",
      note: "Proszę dzwonić do męża",
      source: "online",
      reminderIds: [booked.id],
    })
    .returning();
  await db.update(reminders).set({ closedReason: `appointment:${booking.id}` }).where(eq(reminders.id, booked.id));
  await db.insert(customerRequests).values({ customerId: w.ewa.id, type: "question", payload: { question: "Ile kosztuje geometria?" }, status: "closed", outcome: "Klientka marudzi, oddzwonić po 15" });
  return { visit, quote, booked, declined, rec, booking };
}

/** Notes staff keep about the person: gone after anonymisation. */
const CALL_NOTES = ["Płaci zawsze gotówką", "Nie stać jej teraz", "Mąż serwisuje sam", "Odmówiła przez telefon", "Klientka marudzi"];
/** Staff-only, never in the customer's own copy; the visit's rule records (R1, R3, R4) stay after anonymisation. */
const STAFF_ONLY = [...CALL_NOTES, "Klientka nie chce nagrań", "Dzwoniłem dwa razy", "Wyciek spod miski"];

describe("RODO tools (spec §10, §14)", () => {
  it("the customer's own export has no staff notes or sign-in codes; nobody else's export is open to them; staff exports need an admin", async () => {
    const { kuba, bartek, ewa, bogdan } = await world();
    const own = await exportCustomerData(actorFor(ewa), ewa.id);
    expect(own.profile).not.toHaveProperty("staffNotes");
    expect("contactLogs" in own).toBe(false);
    expect(own.messages.find((m) => m.templateKey === "sign_in_code")?.body).toBeNull();
    expect(own.messages.find((m) => m.templateKey === "visit_ready")?.body).toBe("Porsche czeka");
    expect(JSON.stringify(own)).not.toMatch(/passwordHash|totpSecretEnc/);

    await expect(exportCustomerData(actorFor(bogdan), ewa.id)).rejects.toMatchObject({ code: "forbidden" });
    await expect(exportCustomerData(actorFor(bartek), ewa.id)).rejects.toMatchObject({ code: "forbidden" });
    const full = await exportCustomerData(actorFor(kuba), ewa.id);
    expect(full.profile).toMatchObject({ staffNotes: "Płaci zawsze gotówką" });
  });

  it("the customer's copy is built from allow-lists: bookings and quote decisions in, call notes and internal checks out", async () => {
    const w = await world();
    const h = await history(w);
    const own = await exportCustomerData(actorFor(w.ewa), w.ewa.id);
    const text = JSON.stringify(own);
    for (const note of STAFF_ONLY) expect(text).not.toContain(note);
    expect(own.appointments).toEqual([expect.objectContaining({ id: h.booking.id, what: "Opony zimowe z piwnicy sąsiada", note: "Proszę dzwonić do męża", status: "scheduled" })]);
    expect(own.quotes).toEqual([
      expect.objectContaining({ id: h.quote.id, grossGrosze: 36900, decision: expect.objectContaining({ method: "app", note: "Proszę o oryginalne części", ip: "10.1.2.3" }) }),
    ]);
    expect(own.visits[0]).toMatchObject({ customerRequest: "Stuki z przodu", scopeApproval: { method: "phone" } });
    expect(own.visits[0]).not.toHaveProperty("qualityCheck");
    expect(own.reminders[0]).not.toHaveProperty("note");
    expect(own.requests[0]).toMatchObject({ payload: { question: "Ile kosztuje geometria?" } });
    expect(own.requests[0]).not.toHaveProperty("outcome");

    // Every table holding personal data has its section in both copies (contact logs: the admin's only).
    const full = await exportCustomerData(actorFor(w.kuba), w.ewa.id);
    for (const [table, p] of Object.entries(PERSONAL_DATA)) {
      if (typeof p.export !== "string") continue;
      expect(full, table).toHaveProperty(p.export);
      if (p.export !== "contactLogs") expect(own, table).toHaveProperty(p.export);
    }
    expect(full.quotes[0].decision).toMatchObject({ ip: "10.1.2.3", userAgent: "Safari iPhone" });
  });

  it("the admin's full export asks for 2FA again (A-46)", async () => {
    const { kuba, ewa } = await world();
    await expect(exportCustomerData(actorFor(kuba, { mfaAt: new Date(Date.now() - 60 * 60_000) }), ewa.id)).rejects.toMatchObject({ code: "step_up_required" });
    await expect(exportCustomerData(actorFor(kuba, { mfaAt: null }), ewa.id)).rejects.toMatchObject({ code: "step_up_required" });
    await exportCustomerData(actorFor(kuba), ewa.id);
    expect(await db.select().from(auditLog).where(and(eq(auditLog.entityId, ewa.id), eq(auditLog.action, "data_export")))).toHaveLength(1);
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

  it("anonymising also clears bookings and quote decisions: the booking ahead is cancelled and its reminder opens again; approval proof stays", async () => {
    const w = await world();
    const h = await history(w);
    // Her last queued campaign message: the campaign finishes instead of hanging in "sending".
    const [campaign] = await db.insert(campaigns).values({ name: "Opony", type: "seasonal", status: "sending", createdBy: w.kuba.id }).returning();
    await db.insert(outboundMessages).values({ userId: w.ewa.id, channel: "email", kind: "marketing", to: "ewa@t.test", bodyRendered: "Opony zimowe -10%", status: "queued", campaignId: campaign.id });

    await anonymiseCustomer(actorFor(w.kuba), w.ewa.id, "Prośba klienta");

    const [booking] = await db.select().from(appointments).where(eq(appointments.id, h.booking.id));
    expect(booking).toMatchObject({ status: "cancelled", what: "", note: null, cancelReason: "anonymised" });
    expect((await db.select().from(reminders).where(eq(reminders.id, h.booked.id)))[0]).toMatchObject({ state: "upcoming", closedReason: null, note: null });
    expect((await db.select().from(reminders).where(eq(reminders.id, h.declined.id)))[0].closedReason).toBe("declined");
    expect((await db.select().from(recommendations).where(eq(recommendations.id, h.rec.id)))[0].declinedReason).toBeNull();
    const [quote] = await db.select().from(quotes).where(eq(quotes.id, h.quote.id));
    expect(quote.message).toBeNull();
    expect(quote.decision).toEqual({ by: w.ewa.id, at: h.quote.decision!.at, method: "app" });
    expect((await db.select().from(campaigns).where(eq(campaigns.id, campaign.id)))[0].status).toBe("sent");
    const full = JSON.stringify(await exportCustomerData(actorFor(w.kuba), w.ewa.id));
    for (const note of [...CALL_NOTES, "Opony zimowe z piwnicy", "Proszę dzwonić do męża", "Proszę o oryginalne części", "10.1.2.3", "Pani Ewo"]) expect(full).not.toContain(note);
  });

  it("retention anonymises customers with no visit for the set number of years, including e-mail-only ones", async () => {
    const { ewa } = await world();
    await retention({ mediaMonthsAfterClose: null, recordsAnonymiseYears: 5 });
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

  it("retention keeps scans added today to a past record from a paper card; media age counts from when they entered the system", async () => {
    const { kuba, vehicle } = await world();
    await retention({ mediaMonthsAfterClose: 24, recordsAnonymiseYears: null });
    const today = warsawTime("2026-11-18", "12:00");
    setClock(() => today);
    const photo = async (visitId: string, createdAt: Date) =>
      (await db.insert(mediaAssets).values({ type: "photo", vehicleId: vehicle.id, visitId, storageKey: `uploads/${crypto.randomUUID()}`, status: "ready", createdAt }).returning())[0];

    // A 2023 service entered from the paper card today, with the card photographed.
    const past = await checkIn(actorFor(kuba), vehicle.id, { backfill: { date: "2023-05-10" } });
    const scan = await photo(past.id, today);
    await closeBackfill(actorFor(kuba), past.id);
    // A visit really handed over in this system three years ago, its photos as old.
    const [old] = await db
      .insert(visits)
      .values({ number: "JKN-2023-0900", vehicleId: vehicle.id, customerId: vehicle.currentOwnerId, status: "delivered", checkedInAt: warsawTime("2023-11-02", "08:00"), deliveredAt: warsawTime("2023-11-03", "16:00"), lockedAt: warsawTime("2023-11-03", "16:00") })
      .returning();
    const oldPhoto = await photo(old.id, warsawTime("2023-11-02", "09:00"));

    setClock(() => warsawTime("2026-11-19", "03:15"));
    expect(await applyRetention()).toMatchObject({ media: 1 });
    const left = (await db.select({ id: mediaAssets.id }).from(mediaAssets)).map((m) => m.id);
    expect(left).toEqual([scan.id]);
    expect(left).not.toContain(oldPhoto.id);

    // 24 months after the scan was added, it goes too.
    setClock(() => warsawTime("2028-11-20", "03:15"));
    expect(await applyRetention()).toMatchObject({ media: 1 });
    expect(await db.select().from(mediaAssets)).toHaveLength(0);
  });

  it("retention switched off ([BRAK] until the owner decides) deletes nothing", async () => {
    const { kuba, vehicle } = await world();
    await retention({ mediaMonthsAfterClose: null, recordsAnonymiseYears: null });
    const past = await checkIn(actorFor(kuba), vehicle.id, { backfill: { date: "2020-03-01" } });
    await db.insert(mediaAssets).values({ type: "photo", vehicleId: vehicle.id, visitId: past.id, storageKey: `uploads/${crypto.randomUUID()}`, status: "ready", createdAt: warsawTime("2020-03-01", "10:00") });
    setClock(() => warsawTime("2035-01-10", "03:15"));
    expect(await applyRetention()).toEqual({ media: 0, customers: 0 });
    expect(await db.select().from(mediaAssets)).toHaveLength(1);
  });
});
