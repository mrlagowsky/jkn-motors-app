import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { warsawTime } from "@/lib/calendar";
import { now, setClock } from "@/server/clock";
import { recordConsents } from "@/server/consents/service";
import { getCustomerCard } from "@/server/customers/service";
import { closeDb, db } from "@/server/db/client";
import {
  appointments,
  auditLog,
  contactLogs,
  outboundMessages,
  recommendations,
  reminderNotifications,
  reminders,
  users,
  vehicleOwnerships,
  vehicles,
  visits,
} from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import { QUEUES } from "@/server/jobs/queues";
import { createShortLink, findShortLink } from "@/server/notify/short-links";
import { runDailyReminders, runRemindersForVehicle } from "@/server/reminders/engine";
import { createManualReminder } from "@/server/reminders/service";
import { callList } from "@/server/requests/queries";
import { confirmAppointment, createAppointmentRequest, logContact } from "@/server/requests/service";
import { anonymiseCustomer, exportCustomerData } from "@/server/rodo/service";
import { searchCustomers, searchVehicles } from "@/server/search/service";
import { createVehicle, getVehicleForCustomer, getVehicleForStaff, vehicleOwnershipHistory } from "@/server/vehicles/service";
import { attachVehicle, detachVehicle, transferVehicle } from "@/server/vehicles/transfer";
import { addRecommendation, setRecommendationStatus } from "@/server/visits/items";
import { customerGarage, customerVehiclePage, customerVisitPage, vehicleAsSeenBy, vehicleHistoryForStaff } from "@/server/visits/queries";
import { checkIn } from "@/server/visits/service";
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

const VIN = "JM1NDAD75J0123456";
const at = (day: string, time = "10:00") => () => warsawTime(day, time);
const linkRevoked = async (token: string) => (await findShortLink(token)) === null;
const carRow = async (id: string) => (await db.select().from(vehicles).where(eq(vehicles.id, id)))[0];
const reminderRow = async (id: string) => (await db.select().from(reminders).where(eq(reminders.id, id)))[0];
const recRow = async (id: string) => (await db.select().from(recommendations).where(eq(recommendations.id, id)))[0];
const auditOf = (vehicleId: string, action: string) => db.select().from(auditLog).where(and(eq(auditLog.entityId, vehicleId), eq(auditLog.action, action)));
const scheduledRuns = async (vehicleId: string) => {
  const { rows } = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from pgboss.job where name = ${QUEUES.remindersVehicle} and data->>'vehicleId' = ${vehicleId}`,
  );
  return rows[0].n;
};

/**
 * Marta's MX-5 (2 Nov 2026): a past visit, links in her messages, a booking and a
 * request ahead, an overdue tyre reminder with reminder messages queued to her,
 * a reminder and a recommendation she declined. Piotr is another customer.
 */
async function world() {
  setClock(at("2026-11-02"));
  const kuba = await createStaff({ email: "kuba@t.test", role: "admin", firstName: "Kuba" });
  const bartek = await createStaff({ email: "bartek@t.test", firstName: "Bartek" });
  const marta = await createCustomerRow({ phone: "+48600700100", email: "marta@t.test", firstName: "Marta" });
  const piotr = await createCustomerRow({ phone: "+48600700101", firstName: "Piotr" });
  for (const c of [marta, piotr]) await recordConsents(db, c.id, { service_reminders: true }, { method: "app" }, { actorId: c.id });
  const admin = actorFor(kuba);
  const { vehicle } = await createVehicle(admin, marta.id, { make: "Mazda", model: "MX-5", modelYear: 2018, origin: "eu", vin: VIN, plate: "WX 5MX5" });
  await db.update(vehicles).set({ nickname: "Fioletowa", coverPhotoId: crypto.randomUUID() }).where(eq(vehicles.id, vehicle.id));
  const past = await checkIn(admin, vehicle.id, { backfill: { date: "2025-03-01" } });
  const links = {
    car: await createShortLink(db, { customerId: marta.id, target: `/garaz/${vehicle.id}`, scope: { type: "vehicle", vehicleId: vehicle.id } }),
    visit: await createShortLink(db, { customerId: marta.id, target: `/garaz/${vehicle.id}/wizyty/${past.id}`, scope: { type: "visit", visitId: past.id } }),
    garage: await createShortLink(db, { customerId: marta.id, target: "/garaz", scope: { type: "garage" } }),
  };
  const [booking] = await db
    .insert(appointments)
    .values({ customerId: marta.id, vehicleId: vehicle.id, day: "2026-12-07", part: "morning", endDay: "2026-12-07", endPart: "afternoon", halfDays: 2, services: ["serwis"], what: "", source: "online" })
    .returning();
  const tyres = await createManualReminder(admin, { vehicleId: vehicle.id, title: "Wymiana opon", dueDate: "2026-10-30", dueKm: null, note: "Klientka prosi o telefon" });
  const coolant = await createManualReminder(admin, { vehicleId: vehicle.id, title: "Płyn chłodniczy", dueDate: "2027-01-15", dueKm: null });
  await logContact(admin, { customerId: marta.id, reminderId: coolant.id, outcome: "declined", note: "Nie teraz" });
  const brakes = await addRecommendation(admin, vehicle.id, null, { title: "Tarcze hamulcowe", severity: "soon", dueDate: "2027-02-01" });
  await setRecommendationStatus(admin, brakes.id, "declined", "Za drogo");
  // The engine queues the tyre reminder to Marta (deferred: quiet hours / cap leave it "queued").
  await runRemindersForVehicle(vehicle.id);
  const request = await createAppointmentRequest(actorFor(marta), { vehicleId: vehicle.id, what: "Przegląd", slots: [{ date: "2026-11-20" }] });
  return { kuba, bartek, marta, piotr, admin, vehicle, past, links, booking, tyres, coolant, brakes, request };
}

describe("detach a car from its customer (owner feedback 26.11.2026, F6)", () => {
  it("admin only; a car in the workshop is refused", async () => {
    const w = await world();
    await expect(detachVehicle(actorFor(w.bartek), w.vehicle.id)).rejects.toMatchObject({ code: "forbidden" });
    const live = await checkIn(w.admin, w.vehicle.id, { mileage: { value: 81000, unit: "km" } });
    await expect(detachVehicle(w.admin, w.vehicle.id)).rejects.toMatchObject({
      code: "validation",
      details: { issues: [{ field: "vehicle", code: "vin_car_in_workshop" }], activeVisitId: live.id },
    });
    expect((await carRow(w.vehicle.id)).currentOwnerId).toBe(w.marta.id);
    await expect(detachVehicle(w.admin, "not-a-uuid")).rejects.toMatchObject({ code: "not_found" });
  });

  it("the car keeps its history without an owner; what was Marta's on it ends; audited", async () => {
    const w = await world();
    await db.update(reminders).set({ snoozedUntil: "2026-12-01", assignedTo: w.bartek.id }).where(eq(reminders.id, w.tyres.id));
    await db.update(recommendations).set({ snoozedUntil: "2026-12-01", assignedTo: w.bartek.id }).where(eq(recommendations.id, w.brakes.id));
    const queued = (await db.select().from(outboundMessages).where(eq(outboundMessages.userId, w.marta.id))).filter((m) => m.status === "queued" && m.url === `/garaz/${w.vehicle.id}`);
    expect(queued.length).toBeGreaterThan(0);
    // A message about something else stays.
    const [other] = await db.insert(outboundMessages).values({ userId: w.marta.id, channel: "sms", to: "+48600700100", bodyRendered: "Inna wiadomość", url: "/garaz", templateKey: "custom" }).returning();

    const r = await detachVehicle(w.admin, w.vehicle.id, { reason: "  Sprzedane 15.11.2026  " });
    expect(r).toMatchObject({ vehicleId: w.vehicle.id, fromCustomerId: w.marta.id, cancelledBookings: 1, cancelledMessages: queued.length, reopened: 2 });
    // The car and visit links above, plus the one in the queued reminder.
    expect(r.revokedLinks).toBeGreaterThanOrEqual(2);

    const car = await carRow(w.vehicle.id);
    expect(car).toMatchObject({ currentOwnerId: null, status: "active", nickname: null, coverPhotoId: null, vin: VIN, plate: "WX 5MX5" });
    const [period] = await db.select().from(vehicleOwnerships).where(eq(vehicleOwnerships.vehicleId, w.vehicle.id));
    expect(period).toMatchObject({ customerId: w.marta.id, endReason: "detached" });
    expect(period.to).not.toBeNull();
    expect((await db.select().from(appointments).where(eq(appointments.id, w.booking.id)))[0]).toMatchObject({ status: "cancelled", cancelReason: "vehicle_detached" });
    expect(await linkRevoked(w.links.car.token)).toBe(true);
    expect(await linkRevoked(w.links.visit.token)).toBe(true);
    expect(await linkRevoked(w.links.garage.token)).toBe(false);
    for (const m of await db.select().from(outboundMessages).where(eq(outboundMessages.userId, w.marta.id))) {
      if (m.id === other.id) expect(m.status).toBe("queued");
      else if (queued.some((q) => q.id === m.id)) expect(m).toMatchObject({ status: "cancelled", error: "vehicle_detached" });
    }
    // Her snooze, note and call-list owner are gone; what she declined is open again for the next owner.
    expect(await reminderRow(w.tyres.id)).toMatchObject({ snoozedUntil: null, customerReportedDoneAt: null, assignedTo: null, note: null });
    expect(await reminderRow(w.coolant.id)).toMatchObject({ state: "upcoming", closedReason: null });
    expect(await recRow(w.brakes.id)).toMatchObject({ status: "open", declinedReason: null, snoozedUntil: null, assignedTo: null });
    const [brakesReminder] = await db.select().from(reminders).where(and(eq(reminders.sourceType, "recommendation"), eq(reminders.sourceId, w.brakes.id)));
    expect(["upcoming", "due_soon", "due", "overdue"]).toContain(brakesReminder.state);
    const [audit] = await auditOf(w.vehicle.id, "detach");
    expect(audit).toMatchObject({ actorId: w.kuba.id, reason: "Sprzedane 15.11.2026", before: { ownerId: w.marta.id }, after: { ownerId: null, cancelledBookings: 1 } });

    // Marta: the car is gone from her app; her visits stay hers.
    await expect(getVehicleForCustomer(actorFor(w.marta), w.vehicle.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(customerVehiclePage(actorFor(w.marta), w.vehicle.id)).rejects.toMatchObject({ code: "not_found" });
    expect(await customerGarage(actorFor(w.marta))).toEqual([]);
    expect((await db.select().from(visits).where(eq(visits.id, w.past.id)))[0].customerId).toBe(w.marta.id);
    // Her data: the former car by make, model and period only.
    const own = await exportCustomerData(actorFor(w.marta), w.marta.id);
    expect(own.vehicles).toEqual([]);
    expect(own.formerVehicles).toEqual([{ make: "Mazda", model: "MX-5", modelYear: 2018, from: expect.any(Date), to: expect.any(Date) }]);
    expect(JSON.stringify(own.formerVehicles)).not.toContain(VIN);
    // Staff: "Wcześniejsze auta" on her card, the history on the car.
    expect((await getCustomerCard(w.admin, w.marta.id)).previousCars).toMatchObject([{ id: w.vehicle.id, make: "Mazda", plate: "WX 5MX5" }]);
    expect(await vehicleOwnershipHistory(w.admin, w.vehicle.id)).toMatchObject([{ customerId: w.marta.id, firstName: "Marta", endReason: "detached" }]);

    // Twice: there is no owner to detach.
    await expect(detachVehicle(w.admin, w.vehicle.id)).rejects.toMatchObject({ code: "invalid_state" });
  });

  it("a reason is optional", async () => {
    const w = await world();
    await detachVehicle(w.admin, w.vehicle.id);
    const [audit] = await auditOf(w.vehicle.id, "detach");
    expect(audit.reason).toBeNull();
  });
});

describe("a car without an owner", () => {
  it("stays on staff screens and in the ownerless search, but can't be checked in, booked for, reminded or found by customer", async () => {
    const w = await world();
    await detachVehicle(w.admin, w.vehicle.id);

    await expect(checkIn(w.admin, w.vehicle.id, { mileage: { value: 82000, unit: "km" } })).rejects.toMatchObject({ code: "vehicle_no_owner" });
    await expect(checkIn(w.admin, w.vehicle.id, { backfill: { date: "2025-06-01" } })).rejects.toMatchObject({ code: "vehicle_no_owner" });
    expect((await getVehicleForStaff(w.admin, w.vehicle.id)).owner).toBeNull();
    expect((await vehicleHistoryForStaff(w.admin, w.vehicle.id)).map((v) => v.id)).toEqual([w.past.id]);
    expect((await callList(w.admin)).filter((r) => r.vehicle.id === w.vehicle.id)).toEqual([]);

    // The engine moves states but decides and sends nothing.
    await db.delete(reminderNotifications);
    const before = (await db.select().from(outboundMessages)).length;
    setClock(at("2026-11-20"));
    await runRemindersForVehicle(w.vehicle.id);
    expect(await db.select().from(reminderNotifications)).toEqual([]);
    expect((await db.select().from(outboundMessages)).length).toBe(before);
    expect((await runDailyReminders()).vehicles).toBe(0);

    for (const q of ["WX5MX5", "123456", "mazda mx"]) {
      expect((await searchVehicles(w.admin, q, { ownerless: true })).map((v) => v.id), q).toEqual([w.vehicle.id]);
    }
    expect((await searchVehicles(w.admin, "mazda", { ownerless: true }))[0]).toMatchObject({ owner: null });
    expect(await searchCustomers(w.admin, "WX5MX5")).toEqual([]);

    // The VIN is taken by a car without an owner: attach it instead of adding it again.
    await expect(createVehicle(w.admin, w.piotr.id, { make: "Mazda", model: "MX-5", origin: "eu", vin: VIN })).rejects.toMatchObject({
      code: "vin_ownerless",
      details: { vehicleId: w.vehicle.id },
    });

    // Anonymising the former owner leaves the car (no longer hers) as it is.
    await anonymiseCustomer(w.admin, w.marta.id, "Prośba klientki");
    expect(await carRow(w.vehicle.id)).toMatchObject({ vin: VIN, plate: "WX 5MX5" });
  });

  it("the former owner's request can't be confirmed (nor after the car is someone else's)", async () => {
    const w = await world();
    await detachVehicle(w.admin, w.vehicle.id);
    await expect(confirmAppointment(w.admin, w.request.id, { day: "2026-11-20", time: "09:00" })).rejects.toMatchObject({ code: "vehicle_no_owner" });
    await attachVehicle(w.admin, w.vehicle.id, w.piotr.id);
    await expect(confirmAppointment(w.admin, w.request.id, { day: "2026-11-20", time: "09:00" })).rejects.toMatchObject({ code: "invalid_state" });
  });
});

describe("attach a car to a customer", () => {
  it("admin with 2FA again; not to a deactivated or anonymised customer", async () => {
    const w = await world();
    await detachVehicle(w.admin, w.vehicle.id);
    await expect(attachVehicle(actorFor(w.bartek), w.vehicle.id, w.piotr.id)).rejects.toMatchObject({ code: "forbidden" });
    // 2FA an hour ago on the app clock (default step-up window: 10 minutes).
    const stale = actorFor(w.kuba, { mfaAt: new Date(warsawTime("2026-11-02", "09:00").getTime()) });
    await expect(attachVehicle(stale, w.vehicle.id, w.piotr.id)).rejects.toMatchObject({ code: "step_up_required" });
    await db.update(users).set({ status: "deactivated" }).where(eq(users.id, w.piotr.id));
    await expect(attachVehicle(w.admin, w.vehicle.id, w.piotr.id)).rejects.toMatchObject({ code: "not_found" });
    await anonymiseCustomer(w.admin, w.marta.id, "Prośba klientki");
    await expect(attachVehicle(w.admin, w.vehicle.id, w.marta.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(attachVehicle(w.admin, w.vehicle.id, w.kuba.id)).rejects.toMatchObject({ code: "not_found" });
    expect((await carRow(w.vehicle.id)).currentOwnerId).toBeNull();
  });

  it("opens Piotr's period: active again, reminders start afresh, a run is scheduled; he sees the car without Marta's visits", async () => {
    const w = await world();
    await db.update(vehicles).set({ status: "archived", archivedReason: "sprzedane" }).where(eq(vehicles.id, w.vehicle.id));
    await detachVehicle(w.admin, w.vehicle.id);
    const cycleBefore = (await reminderRow(w.tyres.id)).cycle;
    await db.execute(sql`DELETE FROM pgboss.job`);

    const r = await attachVehicle(w.admin, w.vehicle.id, w.piotr.id, { reason: "Kupił od Marty" });
    expect(r).toMatchObject({ vehicleId: w.vehicle.id, fromCustomerId: null, cancelledBookings: 0 });
    expect(await carRow(w.vehicle.id)).toMatchObject({ currentOwnerId: w.piotr.id, status: "active", archivedReason: null });
    expect((await reminderRow(w.tyres.id)).cycle).toBe(cycleBefore + 1);
    expect(await scheduledRuns(w.vehicle.id)).toBeGreaterThan(0);
    const [audit] = await auditOf(w.vehicle.id, "attach");
    expect(audit).toMatchObject({ reason: "Kupił od Marty", before: { ownerId: null }, after: { ownerId: w.piotr.id } });
    expect(await vehicleOwnershipHistory(w.admin, w.vehicle.id)).toMatchObject([
      { customerId: w.piotr.id, to: null, endReason: null },
      { customerId: w.marta.id, endReason: "detached" },
    ]);

    const page = await customerVehiclePage(actorFor(w.piotr), w.vehicle.id);
    expect(page.history).toHaveLength(0);
    expect(page.reminders.map((x) => x.title)).toContain("Wymiana opon");
    expect(await vehicleHistoryForStaff(w.admin, w.vehicle.id)).toHaveLength(1);

    // Already his.
    await expect(attachVehicle(w.admin, w.vehicle.id, w.piotr.id)).rejects.toMatchObject({ details: { issues: [{ field: "customerId", code: "vin_same_owner" }] } });
  });

  it("the new owner gets the notice the car is due for, under his own consent", async () => {
    const w = await world();
    await detachVehicle(w.admin, w.vehicle.id);
    await attachVehicle(w.admin, w.vehicle.id, w.piotr.id);
    await runRemindersForVehicle(w.vehicle.id);
    const toPiotr = await db.select().from(outboundMessages).where(eq(outboundMessages.userId, w.piotr.id));
    expect(toPiotr.some((m) => m.templateKey?.startsWith("reminder_") && m.url === `/garaz/${w.vehicle.id}`)).toBe(true);
  });

  it("a car without a VIN is attached by its id; back to the earlier owner, her own visits show again", async () => {
    const w = await world();
    const { vehicle: old } = await createVehicle(w.admin, w.marta.id, { make: "Fiat", model: "126p", origin: "eu" });
    const visit = await checkIn(w.admin, old.id, { backfill: { date: "2024-05-01" } });
    await detachVehicle(w.admin, old.id);
    await attachVehicle(w.admin, old.id, w.marta.id);
    const page = await customerVehiclePage(actorFor(w.marta), old.id);
    expect(page.history.map((v) => v.id)).toEqual([visit.id]);
    expect((await getCustomerCard(w.admin, w.marta.id)).previousCars.map((c) => c.id)).not.toContain(old.id);
  });

  it("from one owner straight to another (a transfer), audited as such", async () => {
    const w = await world();
    const r = await attachVehicle(w.admin, w.vehicle.id, w.piotr.id);
    expect(r).toMatchObject({ fromCustomerId: w.marta.id, cancelledBookings: 1 });
    expect(await linkRevoked(w.links.car.token)).toBe(true);
    expect(await auditOf(w.vehicle.id, "transfer")).toHaveLength(1);
    expect((await vehicleOwnershipHistory(w.admin, w.vehicle.id))[1]).toMatchObject({ customerId: w.marta.id, endReason: "transfer" });
  });

  it("call list: the former owner's call notes and call-back neither hide nor annotate the new owner's row", async () => {
    const w = await world();
    await logContact(w.admin, { customerId: w.marta.id, reminderId: w.tyres.id, outcome: "call_back", note: "Oddzwonić po wypłacie", callbackOn: "2026-12-15" });
    expect((await callList(w.admin)).find((r) => r.id === w.tyres.id)).toBeUndefined();
    await detachVehicle(w.admin, w.vehicle.id);
    await attachVehicle(w.admin, w.vehicle.id, w.piotr.id);
    await runRemindersForVehicle(w.vehicle.id);
    // The tyres were due on 30.10: Piotr's row is on the list, with no trace of Marta's call.
    const row = (await callList(w.admin)).find((r) => r.id === w.tyres.id);
    expect(row).toMatchObject({ customer: { id: w.piotr.id }, lastContact: null });
    expect((await db.select().from(contactLogs).where(eq(contactLogs.reminderId, w.tyres.id)))).toHaveLength(1);
  });
});

describe("transfer by VIN (Przypisz auto po VIN)", () => {
  it("works for a car without an owner too: nothing of a previous owner to end", async () => {
    const w = await world();
    await detachVehicle(w.admin, w.vehicle.id);
    const r = await transferVehicle(w.admin, w.piotr.id, { vin: VIN.toLowerCase() });
    expect(r).toEqual({ vehicleId: w.vehicle.id, fromCustomerId: null, cancelledBookings: 0 });
    expect((await carRow(w.vehicle.id)).currentOwnerId).toBe(w.piotr.id);
    expect(await auditOf(w.vehicle.id, "attach")).toHaveLength(1);
  });
});

describe("a historic entry belongs to whoever owned the car on its date", () => {
  it("Marta's period stays hers, Piotr's his; before any recorded period it goes to the current owner", async () => {
    const w = await world();
    // Marta owns the car from 2.11 (10:00; createVehicle takes the database's clock), Piotr from 20.11.
    await db.update(vehicleOwnerships).set({ from: warsawTime("2026-11-02", "10:00") }).where(eq(vehicleOwnerships.vehicleId, w.vehicle.id));
    setClock(at("2026-11-20"));
    await attachVehicle(actorFor(w.kuba, { mfaAt: now() }), w.vehicle.id, w.piotr.id);
    setClock(at("2026-11-24"));
    const inMartas = await checkIn(w.admin, w.vehicle.id, { backfill: { date: "2026-11-10" } });
    const inPiotrs = await checkIn(w.admin, w.vehicle.id, { backfill: { date: "2026-11-21" } });
    const beforeAny = await checkIn(w.admin, w.vehicle.id, { backfill: { date: "2024-04-01" } });
    expect(inMartas.customerId).toBe(w.marta.id);
    expect(inPiotrs.customerId).toBe(w.piotr.id);
    expect(beforeAny.customerId).toBe(w.piotr.id);

    const piotrs = await customerVehiclePage(actorFor(w.piotr), w.vehicle.id);
    expect(piotrs.history.map((v) => v.id).sort()).toEqual([inPiotrs.id, beforeAny.id].sort());
    await expect(customerVisitPage(actorFor(w.piotr), w.vehicle.id, inMartas.id)).rejects.toMatchObject({ code: "not_found" });

    // Back to Marta: her own past visits show on her car page, Piotr's don't.
    setClock(at("2026-11-25"));
    await attachVehicle(actorFor(w.kuba, { mfaAt: now() }), w.vehicle.id, w.marta.id);
    const martas = await customerVehiclePage(actorFor(w.marta), w.vehicle.id);
    expect(martas.history.map((v) => v.id).sort()).toEqual([w.past.id, inMartas.id].sort());

    // A car without an owner: a date inside a former period goes to that former owner.
    await detachVehicle(w.admin, w.vehicle.id);
    const ownerless = await checkIn(w.admin, w.vehicle.id, { backfill: { date: "2026-11-22" } });
    expect(ownerless.customerId).toBe(w.piotr.id);
    await expect(checkIn(w.admin, w.vehicle.id, { backfill: { date: "2025-06-01" } })).rejects.toMatchObject({ code: "vehicle_no_owner" });
  });
});

describe("a mileage question to the former owner (F8)", () => {
  const question = (userId: string, url: string, sendAfter: Date, status: "queued" | "sent" = "queued") =>
    db
      .insert(outboundMessages)
      .values({ userId, channel: "sms", to: "+48600700100", bodyRendered: "Jaki masz przebieg?", url, templateKey: "mileage_request", status, sendAfter })
      .returning()
      .then((r) => r[0]);
  const messageRow = async (id: string) => (await db.select().from(outboundMessages).where(eq(outboundMessages.id, id)))[0];

  it("about this car: cancelled, its link revoked and the car's claim cleared; a question about her other car stays", async () => {
    const w = await world();
    const { vehicle: fiat } = await createVehicle(w.admin, w.marta.id, { make: "Fiat", model: "126p", origin: "eu" });
    const asked = now();
    await db.update(vehicles).set({ mileageRequestedAt: asked }).where(inArray(vehicles.id, [w.vehicle.id, fiat.id]));
    const mx5Question = await question(w.marta.id, `/garaz/${w.vehicle.id}?przebieg=1#przebieg`, asked);
    const fiatQuestion = await question(w.marta.id, `/garaz/${fiat.id}?przebieg=1#przebieg`, asked);
    const link = await createShortLink(db, { customerId: w.marta.id, target: `/garaz/${w.vehicle.id}?przebieg=1#przebieg`, scope: { type: "mileage", vehicleIds: [w.vehicle.id] } });
    const fiatLink = await createShortLink(db, { customerId: w.marta.id, target: `/garaz/${fiat.id}?przebieg=1#przebieg`, scope: { type: "mileage", vehicleIds: [fiat.id] } });

    await detachVehicle(w.admin, w.vehicle.id);
    expect(await messageRow(mx5Question.id)).toMatchObject({ status: "cancelled", error: "vehicle_detached" });
    expect((await messageRow(fiatQuestion.id)).status).toBe("queued");
    expect(await linkRevoked(link.token)).toBe(true);
    expect(await linkRevoked(fiatLink.token)).toBe(false);
    expect((await carRow(w.vehicle.id)).mileageRequestedAt).toBeNull();
    expect((await carRow(fiat.id)).mileageRequestedAt).toEqual(asked);
  });

  it("about several of her cars: cancelled, and her other cars are asked again; a question that went out earlier keeps its claim", async () => {
    const w = await world();
    const { vehicle: fiat } = await createVehicle(w.admin, w.marta.id, { make: "Fiat", model: "126p", origin: "eu" });
    const { vehicle: opel } = await createVehicle(w.admin, w.marta.id, { make: "Opel", model: "Kadett", origin: "eu" });
    // The Opel was asked in May (that question went out); the MX-5 and the Fiat today, still waiting.
    const may = warsawTime("2026-05-04", "09:00");
    await db.update(vehicles).set({ mileageRequestedAt: may }).where(eq(vehicles.id, opel.id));
    await question(w.marta.id, `/garaz/${opel.id}?przebieg=1#przebieg`, may, "sent");
    const asked = now();
    await db.update(vehicles).set({ mileageRequestedAt: asked }).where(inArray(vehicles.id, [w.vehicle.id, fiat.id]));
    const both = await question(w.marta.id, "/garaz/przebieg", warsawTime("2026-11-03", "09:00"));
    const link = await createShortLink(db, { customerId: w.marta.id, target: "/garaz/przebieg", scope: { type: "mileage", vehicleIds: [w.vehicle.id, fiat.id] } });

    setClock(at("2026-11-02", "10:30"));
    await attachVehicle(actorFor(w.kuba, { mfaAt: now() }), w.vehicle.id, w.piotr.id);
    expect(await messageRow(both.id)).toMatchObject({ status: "cancelled", error: "vehicle_transferred" });
    expect(await linkRevoked(link.token)).toBe(true);
    expect((await carRow(w.vehicle.id)).mileageRequestedAt).toBeNull();
    expect((await carRow(fiat.id)).mileageRequestedAt).toBeNull();
    expect((await carRow(opel.id)).mileageRequestedAt).toEqual(may);
  });
});

describe("the former owner's visit page", () => {
  it("shows the car, not the next owner's nickname or plate", async () => {
    const w = await world();
    expect((await customerVisitPage(actorFor(w.marta), w.vehicle.id, w.past.id)).vehicle).toMatchObject({ nickname: "Fioletowa", plate: "WX 5MX5" });
    await attachVehicle(w.admin, w.vehicle.id, w.piotr.id);
    await db.update(vehicles).set({ nickname: "Piotrkowa", plate: "KR 12345" }).where(eq(vehicles.id, w.vehicle.id));

    const view = await customerVisitPage(actorFor(w.marta), w.vehicle.id, w.past.id);
    expect(view.vehicle).toMatchObject({ id: w.vehicle.id, make: "Mazda", model: "MX-5", nickname: null, plate: null });
    // The read-only link view (/s/…) uses the same guard with the link's customer.
    const car = await carRow(w.vehicle.id);
    expect(vehicleAsSeenBy(car, w.marta.id)).toMatchObject({ nickname: null, plate: null });
    expect(vehicleAsSeenBy(car, w.piotr.id)).toMatchObject({ nickname: "Piotrkowa", plate: "KR 12345" });
  });
});
