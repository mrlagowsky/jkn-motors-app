import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { warsawTime } from "@/lib/calendar";
import { setClock } from "@/server/clock";
import { recordConsents } from "@/server/consents/service";
import { closeDb, db } from "@/server/db/client";
import {
  appointments,
  auditLog,
  customerProfiles,
  mileageReadings,
  outboundMessages,
  reminders,
  shortLinks,
  users,
  vehicles,
  visits,
} from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import { deliverMessage } from "@/server/messaging/deliver";
import { queueMessage } from "@/server/messaging/outbound";
import { problems } from "@/server/requests/queries";
import { runRemindersForVehicle } from "@/server/reminders/engine";
import { carsPhrase, mileagePath, sendMileageRequests } from "@/server/reminders/mileage-requests";
import { updateSettings } from "@/server/settings/service";
import { mileageByShortLink, mileageLinkCars, mileageQuestionsOff, stopMileageRequestsByShortLink } from "@/server/vehicles/mileage-link";
import { addMileageReading, createVehicle, customerUpdateMileage } from "@/server/vehicles/service";
import { addItem } from "@/server/visits/items";
import { checkIn, recordScopeApproval } from "@/server/visits/service";
import { actorFor, createCustomerRow, createStaff, resetDb, seedCatalog } from "../helpers/db";

beforeEach(async () => {
  setClock(null);
  await resetDb();
});
afterAll(async () => {
  setClock(null);
  await stopProducer();
  await closeDb();
});

const at = (day: string, time = "10:00") => () => warsawTime(day, time);
/** Mon 5 Jan 2026: the cars' readings. Six months later, Mon 6 Jul 2026, they are due for a question. */
const READ_DAY = "2026-01-05";
const ASK_DAY = "2026-07-06";

let phoneSeq = 0;
async function customer(opts: { firstName: string; email?: string | null; consent?: boolean }) {
  phoneSeq += 1;
  // Consents count by their time on the app clock: given well before the questions.
  setClock(at("2026-01-01"));
  const u = await createCustomerRow({ phone: `+4860090${String(phoneSeq).padStart(4, "0")}`, email: opts.email ?? null, firstName: opts.firstName });
  if (opts.consent !== false) await recordConsents(db, u.id, { service_reminders: true }, { method: "app" }, { actorId: u.id });
  return u;
}

async function staff() {
  return actorFor(await createStaff({ email: `kuba${phoneSeq}@t.test`, role: "admin", firstName: "Kuba" }));
}

async function car(K: Awaited<ReturnType<typeof staff>>, ownerId: string, make: string, model: string, km = 40000, day = READ_DAY) {
  setClock(at(day));
  const { vehicle } = await createVehicle(K, ownerId, { make, model, origin: "eu", mileage: { value: km, unit: "km" } });
  return vehicle;
}

async function enable(extra: Record<string, unknown> = {}) {
  await updateSettings(
    "mileageRequests",
    { enabled: true, everyMonths: 6, maxPerDay: 20, channels: { push: true, email: true, sms: true }, ...extra },
    { actorId: null },
  );
}

const questions = (userId?: string) =>
  db
    .select()
    .from(outboundMessages)
    .where(userId ? and(eq(outboundMessages.templateKey, "mileage_request"), eq(outboundMessages.userId, userId)) : eq(outboundMessages.templateKey, "mileage_request"));

const askedAt = async (vehicleId: string) => (await db.select().from(vehicles).where(eq(vehicles.id, vehicleId)))[0].mileageRequestedAt;

const tokenIn = (body: string) => body.match(/\/s\/([A-Za-z0-9_-]+)/)?.[1] ?? null;

describe("periodic mileage question (F8)", () => {
  it("does nothing while switched off (the default)", async () => {
    const K = await staff();
    const ewa = await customer({ firstName: "Ewa", email: "ewa@t.test" });
    const v = await car(K, ewa.id, "Porsche", "911");
    setClock(at(ASK_DAY));
    expect(await sendMileageRequests()).toEqual({ enabled: 0 });
    expect(await questions()).toHaveLength(0);
    expect(await askedAt(v.id)).toBeNull();
  });

  it("asks once per customer, bundling their cars; claims the cars; a second run the same day sends nothing", async () => {
    const K = await staff();
    const ewa = await customer({ firstName: "Ewa", email: "ewa@t.test" });
    const ola = await customer({ firstName: "Ola" }); // phone only
    const porsche = await car(K, ewa.id, "Porsche", "911");
    const mazda = await car(K, ewa.id, "Mazda", "MX-5", 80000, "2026-01-02");
    const bmw = await car(K, ola.id, "BMW", "M3");
    await enable();

    setClock(at(ASK_DAY));
    const stats = await sendMileageRequests();
    expect(stats).toMatchObject({ enabled: 1, candidates: 3, customers: 2, asked: 2, cars: 3, deferredCap: 0, noChannel: 0, limited: 0 });

    // Ewa: push + e-mail, SMS only without both → e-mail; oldest reading first.
    const [toEwa, ...more] = await questions(ewa.id);
    expect(more).toHaveLength(0);
    expect(toEwa).toMatchObject({ channel: "email", kind: "operational", subject: "Jaki przebieg ma Mazda MX-5 i Porsche 911?", url: "/garaz/przebieg" });
    expect(toEwa.bodyRendered).toMatch(/^Cześć Ewa,/);
    const [link] = await db.select().from(shortLinks).where(eq(shortLinks.customerId, ewa.id));
    expect(link.scope).toEqual({ type: "mileage", vehicleIds: [mazda.id, porsche.id] });
    expect(toEwa.bodyRendered).toContain(`/s/`);

    const [toOla] = await questions(ola.id);
    expect(toOla.channel).toBe("sms");
    expect(toOla.bodyRendered).toMatch(/^JKN Motors: Ola, jaki przebieg ma teraz BMW M3\? Wpisz go tutaj, a przypomnimy o serwisie we właściwym momencie: http\S+\/s\//);
    expect(toOla.url).toBe(`/garaz/${bmw.id}?przebieg=1#przebieg`);

    for (const v of [porsche, mazda, bmw]) expect(await askedAt(v.id)).toEqual(warsawTime(ASK_DAY, "10:00"));

    setClock(at(ASK_DAY, "15:00"));
    expect(await sendMileageRequests()).toMatchObject({ candidates: 0, asked: 0 });
    expect(await questions()).toHaveLength(2);
  });

  it("after a few days with the worker down, one run asks exactly once; the next days nothing more", async () => {
    const K = await staff();
    const ewa = await customer({ firstName: "Ewa", email: "ewa@t.test" });
    await car(K, ewa.id, "Porsche", "911");
    await enable();
    setClock(at("2026-07-09"));
    expect(await sendMileageRequests()).toMatchObject({ asked: 1 });
    setClock(at("2026-07-10"));
    expect(await sendMileageRequests()).toMatchObject({ asked: 0 });
    // Not answered: asked again only after another six months.
    setClock(at("2027-01-08"));
    expect(await sendMileageRequests()).toMatchObject({ asked: 0 });
    setClock(at("2027-01-11"));
    expect(await sendMileageRequests()).toMatchObject({ asked: 1 });
    expect(await questions(ewa.id)).toHaveLength(2);
  });

  it("skips: no consent, deactivated owner, archived or ownerless car, in the workshop, booked soon, fresh reading, recent reminder, due reminder; no channel rolls back", async () => {
    const K = await staff();
    const asked = await customer({ firstName: "Asked", email: "asked@t.test" });
    await car(K, asked.id, "Audi", "RS4");

    const noConsent = await customer({ firstName: "NoConsent", email: "nc@t.test", consent: false });
    await car(K, noConsent.id, "Ford", "Focus");
    const gone = await customer({ firstName: "Gone", email: "gone@t.test" });
    await car(K, gone.id, "Ford", "Fiesta");
    await db.update(users).set({ status: "deactivated" }).where(eq(users.id, gone.id));
    const archivedOwner = await customer({ firstName: "Archived", email: "arch@t.test" });
    const archived = await car(K, archivedOwner.id, "Fiat", "126p");
    await db.update(vehicles).set({ status: "archived" }).where(eq(vehicles.id, archived.id));
    const ownerless = await car(K, (await customer({ firstName: "Seller", email: "sell@t.test" })).id, "Opel", "Astra");
    await db.update(vehicles).set({ currentOwnerId: null }).where(eq(vehicles.id, ownerless.id));
    const inside = await customer({ firstName: "Inside", email: "in@t.test" });
    const insideCar = await car(K, inside.id, "VW", "Golf");
    const booked = await customer({ firstName: "Booked", email: "book@t.test" });
    const bookedCar = await car(K, booked.id, "VW", "Passat");
    const fresh = await customer({ firstName: "Fresh", email: "fresh@t.test" });
    const freshCar = await car(K, fresh.id, "Skoda", "Octavia");
    const capped = await customer({ firstName: "Capped", email: "cap@t.test" });
    await car(K, capped.id, "Skoda", "Superb");
    const due = await customer({ firstName: "Due", email: "due@t.test" });
    const dueCar = await car(K, due.id, "Toyota", "GT86");
    const quiet = await customer({ firstName: "Quiet", email: "quiet@t.test" });
    const quietCar = await car(K, quiet.id, "Honda", "S2000");

    setClock(at(ASK_DAY, "08:30"));
    await checkIn(K, insideCar.id, { mileage: { value: 41000, unit: "km" } });
    // The check-in reading is fresh anyway; make it old so only "in the workshop" stops the question.
    await db.update(mileageReadings).set({ readAt: warsawTime(READ_DAY, "10:00") }).where(eq(mileageReadings.vehicleId, insideCar.id));
    await db.insert(appointments).values({
      customerId: booked.id,
      vehicleId: bookedCar.id,
      day: "2026-07-15",
      part: "morning",
      endDay: "2026-07-15",
      endPart: "morning",
      halfDays: 1,
      what: "Olej",
      source: "staff",
    });
    await addMileageReading(db, { vehicleId: freshCar.id, value: 45000, unit: "km", source: "staff", actorId: K.user.id, readAt: warsawTime("2026-05-01", "10:00") });
    await queueMessage({ userId: capped.id, channel: "email", to: "cap@t.test", templateKey: "reminder_by_date", vars: { imię: "C", pojazd: "x", pozycje: "x", data: "x", link: "x" }, sendAfter: warsawTime("2026-07-03", "09:00") });
    await db.insert(reminders).values({ vehicleId: dueCar.id, sourceType: "manual", title: "Olej", dueDate: "2026-07-20", state: "due_soon" });
    await db
      .update(customerProfiles)
      .set({ notificationPrefs: { mileage: { push: false, email: false, sms: false } } })
      .where(eq(customerProfiles.userId, quiet.id));
    await enable();

    setClock(at(ASK_DAY));
    const stats = await sendMileageRequests();
    expect(stats).toMatchObject({ asked: 1, cars: 1, deferredCap: 1, noChannel: 1 });
    const sent = await questions();
    expect(sent.map((m) => m.userId)).toEqual([asked.id]);
    // The customer with every channel off: claim rolled back, no link left behind.
    expect(await askedAt(quietCar.id)).toBeNull();
    expect(await db.select().from(shortLinks).where(eq(shortLinks.customerId, quiet.id))).toHaveLength(0);
    expect(await askedAt(dueCar.id)).toBeNull();
  });

  it("maxPerDay: oldest readings first; the rest the next day (also across runs)", async () => {
    const K = await staff();
    const a = await customer({ firstName: "A", email: "a@t.test" });
    const b = await customer({ firstName: "B", email: "b@t.test" });
    const c = await customer({ firstName: "C", email: "c@t.test" });
    await car(K, c.id, "Car", "C", 40000, "2026-01-03");
    await car(K, a.id, "Car", "A", 40000, "2026-01-01");
    await car(K, b.id, "Car", "B", 40000, "2026-01-02");
    await enable({ maxPerDay: 2 });
    setClock(at(ASK_DAY));
    expect(await sendMileageRequests()).toMatchObject({ asked: 2, limited: 1 });
    expect((await questions()).map((m) => m.userId).sort()).toEqual([a.id, b.id].sort());
    // A second run the same day (a retry or a catch-up) stays within today's limit.
    setClock(at(ASK_DAY, "12:00"));
    expect(await sendMileageRequests()).toMatchObject({ asked: 0, limited: 1 });
    setClock(at("2026-07-07"));
    expect(await sendMileageRequests()).toMatchObject({ asked: 1, limited: 0 });
    expect((await questions(c.id))).toHaveLength(1);
  });

  it("quiet hours: a run at 08:00 queues the question for 09:00; withdrawn consent cancels it at send time", async () => {
    const K = await staff();
    const ewa = await customer({ firstName: "Ewa", email: "ewa@t.test" });
    await car(K, ewa.id, "Porsche", "911");
    await enable();
    setClock(at(ASK_DAY, "08:00"));
    expect(await sendMileageRequests()).toMatchObject({ asked: 1 });
    const [m] = await questions(ewa.id);
    expect(m.sendAfter?.toISOString()).toBe(warsawTime(ASK_DAY, "09:00").toISOString());

    await recordConsents(db, ewa.id, { service_reminders: false }, { method: "app" }, { actorId: ewa.id });
    expect(await deliverMessage(m.id, 0)).toBe("skipped");
    const [after] = await questions(ewa.id);
    expect(after).toMatchObject({ status: "cancelled", error: "consent_withdrawn" });
  });

  it("a failed question stays out of Do kontaktu → Problemy", async () => {
    const K = await staff();
    const ewa = await customer({ firstName: "Ewa", email: "ewa@t.test" });
    await car(K, ewa.id, "Porsche", "911");
    await enable();
    setClock(at(ASK_DAY));
    await sendMileageRequests();
    await db.update(outboundMessages).set({ status: "failed", error: "bounced" }).where(eq(outboundMessages.templateKey, "mileage_request"));
    expect((await problems(K)).failed.filter((p) => p.templateKey === "mileage_request")).toEqual([]);
  });

  it("the link: mileage by the customer for their cars only, audited; below the last reading, other cars, expired links and the daily limit are refused", async () => {
    const K = await staff();
    const ewa = await customer({ firstName: "Ewa", email: "ewa@t.test" });
    const ola = await customer({ firstName: "Ola", email: "ola@t.test" });
    const porsche = await car(K, ewa.id, "Porsche", "911");
    const mazda = await car(K, ewa.id, "Mazda", "MX-5");
    const notAsked = await car(K, ewa.id, "Fiat", "500", 1000, "2026-06-01");
    await enable();
    setClock(at(ASK_DAY));
    await sendMileageRequests();
    const token = tokenIn((await questions(ewa.id))[0].bodyRendered)!;
    const link = (await db.select().from(shortLinks).where(eq(shortLinks.customerId, ewa.id)))[0];

    expect((await mileageLinkCars(link)).map((c) => ({ label: c.label, last: c.last?.valueKm }))).toEqual([
      { label: "Porsche 911", last: 40000 },
      { label: "Mazda MX-5", last: 40000 },
    ]);

    setClock(at(ASK_DAY, "18:00"));
    await mileageByShortLink(token, { vehicleId: porsche.id, value: 47250, unit: "km" });
    const [reading] = await db.select().from(mileageReadings).where(and(eq(mileageReadings.vehicleId, porsche.id), eq(mileageReadings.valueKm, 47250)));
    expect(reading).toMatchObject({ source: "customer", createdBy: ewa.id });
    const [audit] = await db.select().from(auditLog).where(and(eq(auditLog.entityId, porsche.id), eq(auditLog.action, "mileage_by_customer")));
    expect(audit).toMatchObject({ actorId: ewa.id, after: { value: 47250, unit: "km", via: "link" } });

    await expect(mileageByShortLink(token, { vehicleId: porsche.id, value: 47000, unit: "km" })).rejects.toMatchObject({
      code: "validation",
      details: { issues: [{ field: "mileage", code: "mileage_below_last" }] },
    });
    await expect(mileageByShortLink(token, { vehicleId: notAsked.id, value: 2000, unit: "km" })).rejects.toMatchObject({ code: "not_found" });
    // Signed in as another customer: nothing.
    await expect(mileageByShortLink(token, { vehicleId: mazda.id, value: 50000, unit: "km" }, { id: ola.id, role: "customer" })).rejects.toMatchObject({ code: "not_found" });
    await expect(mileageByShortLink("not-a-real-token-value", { vehicleId: mazda.id, value: 50000, unit: "km" })).rejects.toMatchObject({ code: "not_found" });

    // The car moved to another owner: the old link no longer reaches it.
    await db.update(vehicles).set({ currentOwnerId: ola.id }).where(eq(vehicles.id, mazda.id));
    await expect(mileageByShortLink(token, { vehicleId: mazda.id, value: 50000, unit: "km" })).rejects.toMatchObject({ code: "not_found" });
    expect((await mileageLinkCars(link)).map((c) => c.id)).toEqual([porsche.id]);

    // 10 writes per link per day (failures don't count).
    for (let i = 1; i <= 9; i++) await mileageByShortLink(token, { vehicleId: porsche.id, value: 47250 + i, unit: "km" });
    await expect(mileageByShortLink(token, { vehicleId: porsche.id, value: 48000, unit: "km" })).rejects.toMatchObject({ code: "rate_limited" });
    setClock(at("2026-07-07", "18:01"));
    await mileageByShortLink(token, { vehicleId: porsche.id, value: 48000, unit: "km" });

    // Expired after 30 days.
    setClock(at("2026-08-06", "10:01"));
    await expect(mileageByShortLink(token, { vehicleId: porsche.id, value: 49000, unit: "km" })).rejects.toMatchObject({ code: "not_found" });
  });

  it("'Nie pytaj mnie więcej' switches the question off on every channel, withdraws a queued one and is audited", async () => {
    const K = await staff();
    const ewa = await customer({ firstName: "Ewa", email: "ewa@t.test" });
    await car(K, ewa.id, "Porsche", "911");
    await enable();
    setClock(at(ASK_DAY, "08:00"));
    await sendMileageRequests();
    const [m] = await questions(ewa.id);
    const token = tokenIn(m.bodyRendered)!;
    expect(await mileageQuestionsOff(ewa.id)).toBe(false);

    await stopMileageRequestsByShortLink(token);
    expect(await mileageQuestionsOff(ewa.id)).toBe(true);
    const [profile] = await db.select().from(customerProfiles).where(eq(customerProfiles.userId, ewa.id));
    expect(profile.notificationPrefs.mileage).toEqual({ push: false, email: false, sms: false });
    expect((await questions(ewa.id))[0]).toMatchObject({ status: "cancelled", error: "opted_out" });
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, "mileage_requests_off"));
    expect(audit).toMatchObject({ actorId: ewa.id, entityId: ewa.id, reason: "mileage_link" });

    // Six months later: nobody to ask on any channel.
    setClock(at("2027-01-11"));
    expect(await sendMileageRequests()).toMatchObject({ asked: 0, noChannel: 1 });
  });

  it("the answer feeds the projection: a reminder run moves the projected due date", async () => {
    const action = await seedCatalog();
    const K = await staff();
    const ewa = await customer({ firstName: "Ewa", email: "ewa@t.test" });
    setClock(at("2026-03-04"));
    const { vehicle } = await createVehicle(K, ewa.id, { make: "Porsche", model: "911", origin: "eu" });
    const visit = await checkIn(K, vehicle.id, { mileage: { value: 50000, unit: "km" } });
    await addItem(K, visit.id, { name: "Olej silnikowy i filtr", kind: "replaced", serviceActionId: action("Olej silnikowy i filtr").id });
    await recordScopeApproval(K, visit.id, { method: "phone" });
    // The car leaves the workshop (otherwise it is "in the workshop" and isn't asked).
    await db.update(visits).set({ status: "delivered", deliveredAt: warsawTime("2026-03-04", "16:00") }).where(eq(visits.id, visit.id));
    await runRemindersForVehicle(vehicle.id);
    const [before] = await db.select().from(reminders).where(eq(reminders.vehicleId, vehicle.id));
    expect(before.state).toBe("upcoming");

    await enable();
    setClock(at("2026-09-07"));
    expect(await sendMileageRequests()).toMatchObject({ asked: 1 });
    const token = tokenIn((await questions(ewa.id))[0].bodyRendered)!;
    await mileageByShortLink(token, { vehicleId: vehicle.id, value: 64000, unit: "km" });
    await runRemindersForVehicle(vehicle.id);
    const [after] = await db.select().from(reminders).where(eq(reminders.id, before.id));
    expect(after.projectedDueDate).not.toBe(before.projectedDueDate);
    expect(after.projectedDueDate! < before.projectedDueDate!).toBe(true);
    expect(after.state).toBe("due_soon");
  });

  it("in the app: a value below the last reading is refused, and updates are rate limited", async () => {
    const K = await staff();
    const ewa = await customer({ firstName: "Ewa", email: "ewa@t.test" });
    const v = await car(K, ewa.id, "Porsche", "911");
    const E = actorFor(ewa);
    await expect(customerUpdateMileage(E, v.id, 39999)).rejects.toMatchObject({ details: { issues: [{ field: "mileage", code: "mileage_below_last" }] } });
    // Miles are compared in km: 25 000 mi ≈ 40 234 km.
    await customerUpdateMileage(E, v.id, 25000, "mi");
    for (let i = 1; i <= 4; i++) await customerUpdateMileage(E, v.id, 41000 + i);
    await expect(customerUpdateMileage(E, v.id, 42000)).rejects.toMatchObject({ code: "rate_limited" });
  });

  it("names several cars in one phrase and links to the right screen", () => {
    expect(carsPhrase(["Porsche 911"])).toBe("Porsche 911");
    expect(carsPhrase(["A", "B"])).toBe("A i B");
    expect(carsPhrase(["A", "B", "C"])).toBe("A, B i C");
    expect(mileagePath(["x"])).toBe("/garaz/x?przebieg=1#przebieg");
    expect(mileagePath(["x", "y"])).toBe("/garaz/przebieg");
  });
});
