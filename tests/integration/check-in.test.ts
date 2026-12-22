import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { warsawTime } from "@/lib/calendar";
import { activeVisitOfVehicle, appointmentForCheckIn, attachBookingToVisit, bookAppointment, plannedArrivals } from "@/server/booking/service";
import { setClock } from "@/server/clock";
import { closeDb, db } from "@/server/db/client";
import { appointments, auditLog, settings } from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import { createVehicle } from "@/server/vehicles/service";
import { checkIn } from "@/server/visits/service";
import { actorFor, createCustomerRow, createStaff, resetDb } from "../helpers/db";

/**
 * Check-in robustness (F9, owner feedback 26.11.2026): errors that name the
 * field, a car already in, and bookings — a missed one is attached at
 * check-in, one whose car is already in is linked from the Terminarz.
 */

beforeEach(async () => {
  setClock(null);
  await resetDb();
});
afterAll(async () => {
  setClock(null);
  await stopProducer();
  await closeDb();
});

const THU = "2027-02-04";
const at = (day: string, time = "10:00") => setClock(() => warsawTime(day, time));

/** Monday 1 Feb 2027, booking open Mon–Fri; two customers with a car each. */
async function world() {
  at("2027-02-01");
  await db.insert(settings).values({ key: "booking", value: { days: [1, 2, 3, 4, 5] } });
  const admin = await createStaff({ email: "kuba@t.test", role: "admin", firstName: "Kuba" });
  const S = actorFor(admin);
  const cars = [];
  for (let i = 0; i < 2; i++) {
    const c = await createCustomerRow({ phone: `+4860020040${i}`, email: `c${i}@t.test`, firstName: `Klient${i}` });
    const { vehicle } = await createVehicle(S, c.id, { make: "Porsche", model: `911-${i}`, origin: "eu" });
    cars.push(vehicle);
  }
  const book = (vehicleId: string, day = THU) => bookAppointment(S, { vehicleId, services: ["serwis"], what: "Serwis", arrival: { day, time: "09:00" } });
  return { admin, S, cars, book };
}

const KM = { value: 152000, unit: "km" as const };

describe("check-in errors name what to fix", () => {
  it("no mileage: mileage_required marks the mileage field", async () => {
    const { S, cars } = await world();
    await expect(checkIn(S, cars[0].id, { mileage: null })).rejects.toMatchObject({
      code: "mileage_required",
      details: { issues: [{ field: "mileage", code: "mileage_required" }] },
    });
  });

  it("the car is already in: invalid_state carries the live zlecenie", async () => {
    const { S, cars } = await world();
    const first = await checkIn(S, cars[0].id, { mileage: KM });
    await expect(checkIn(S, cars[0].id, { mileage: KM })).rejects.toMatchObject({ code: "invalid_state", details: { activeVisitId: first.id } });
    expect(await activeVisitOfVehicle(cars[0].id)).toEqual({ id: first.id, number: first.number });
    expect(await activeVisitOfVehicle(cars[1].id)).toBeNull();
  });
});

describe("appointmentForCheckIn: which booking a check-in is for", () => {
  it("a missed booking (day passed, still scheduled) within booking.checkInAttachDays; another car's never", async () => {
    const { cars, book } = await world();
    const mine = await book(cars[0].id);
    const theirs = await book(cars[1].id);
    // Before the day: the car came early, so its booking ahead is offered (owner 15.12.2026)…
    expect((await appointmentForCheckIn(cars[0].id, null))?.id).toBe(mine.id);
    // …and when opened from the Terminarz (?rezerwacja=).
    expect((await appointmentForCheckIn(cars[0].id, mine.id))?.id).toBe(mine.id);
    // More than booking.checkInAttachDays ahead: only when opened explicitly.
    const far = await book(cars[1].id, "2027-02-26");
    expect((await appointmentForCheckIn(cars[1].id, null))?.id).toBe(theirs.id);
    expect((await appointmentForCheckIn(cars[1].id, far.id))?.id).toBe(far.id);
    // On the day, and a week after it ("Termin minął").
    at(THU);
    expect((await appointmentForCheckIn(cars[0].id, null))?.id).toBe(mine.id);
    at("2027-02-11");
    expect((await appointmentForCheckIn(cars[0].id, null))?.id).toBe(mine.id);
    expect((await appointmentForCheckIn(cars[0].id, theirs.id))?.id).toBe(mine.id);
    expect((await appointmentForCheckIn(cars[0].id, "not-a-uuid"))?.id).toBe(mine.id);
    // Past the window (14 days by default): only when opened explicitly.
    at("2027-02-25");
    expect(await appointmentForCheckIn(cars[0].id, null)).toBeNull();
    expect((await appointmentForCheckIn(cars[0].id, mine.id))?.id).toBe(mine.id);
    // The window is a setting.
    await db.update(settings).set({ value: { days: [1, 2, 3, 4, 5], checkInAttachDays: 30 } }).where(eq(settings.key, "booking"));
    expect((await appointmentForCheckIn(cars[0].id, null))?.id).toBe(mine.id);
    // A booking no longer scheduled is never offered.
    await db.update(appointments).set({ status: "no_show" }).where(eq(appointments.id, mine.id));
    expect(await appointmentForCheckIn(cars[0].id, mine.id)).toBeNull();
    expect(await appointmentForCheckIn(cars[0].id, null)).toBeNull();
  });

  it("checking in with the missed booking marks it as arrived with the zlecenie", async () => {
    const { S, admin, cars, book } = await world();
    const booking = await book(cars[0].id);
    at("2027-02-08");
    expect((await plannedArrivals(actorFor(admin))).find((p) => p.id === booking.id)).toMatchObject({ missed: true, carInside: false, activeVisit: null });
    const found = await appointmentForCheckIn(cars[0].id, null);
    const visit = await checkIn(S, cars[0].id, { mileage: KM, appointmentId: found!.id });
    const [after] = await db.select().from(appointments).where(eq(appointments.id, booking.id));
    expect(after).toMatchObject({ status: "checked_in", visitId: visit.id });
    expect((await plannedArrivals(actorFor(admin))).some((p) => p.id === booking.id)).toBe(false);
  });
});

describe("a booking whose car is already in (checked in without it)", () => {
  it("plannedArrivals flags carInside; attachBookingToVisit links it, audited", async () => {
    const { S, admin, cars, book } = await world();
    const booking = await book(cars[0].id);
    const other = await book(cars[1].id);
    at(THU, "08:30");
    const visit = await checkIn(S, cars[0].id, { mileage: KM });
    const planned = await plannedArrivals(actorFor(admin));
    expect(planned.find((p) => p.id === booking.id)).toMatchObject({ carInside: true, activeVisit: { id: visit.id, number: visit.number } });
    expect(planned.find((p) => p.id === other.id)).toMatchObject({ carInside: false, activeVisit: null });

    // The other car isn't in: nothing to link to.
    await expect(attachBookingToVisit(S, other.id)).rejects.toMatchObject({ code: "invalid_state" });

    expect(await attachBookingToVisit(S, booking.id)).toEqual({ visitId: visit.id, number: visit.number });
    const [after] = await db.select().from(appointments).where(eq(appointments.id, booking.id));
    expect(after).toMatchObject({ status: "checked_in", visitId: visit.id });
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.entity, "appointment"), eq(auditLog.entityId, booking.id), eq(auditLog.action, "attach_visit")));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorId: admin.id, before: { status: "scheduled", visitId: null }, after: { status: "checked_in", visitId: visit.id } });

    // Linked once: a second try is refused, and the booking left the planned arrivals.
    await expect(attachBookingToVisit(S, booking.id)).rejects.toMatchObject({ code: "invalid_state" });
    await expect(attachBookingToVisit(S, "nope")).rejects.toMatchObject({ code: "not_found" });
    expect((await plannedArrivals(actorFor(admin))).some((p) => p.id === booking.id)).toBe(false);
  });

  it("customers can't link bookings", async () => {
    const { cars, book } = await world();
    const booking = await book(cars[0].id);
    const customer = await createCustomerRow({ phone: "+48600200499", firstName: "Obcy" });
    await expect(attachBookingToVisit(actorFor(customer), booking.id)).rejects.toMatchObject({ code: "forbidden" });
  });
});
