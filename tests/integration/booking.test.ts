import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { warsawTime } from "@/lib/calendar";
import {
  addClosure,
  bookAppointment,
  bookingOptions,
  cancelAppointment,
  customerAppointments,
  dayBoard,
  markNoShow,
  plannedArrivals,
  rescheduleAppointment,
  saveBay,
} from "@/server/booking/service";
import { setClock } from "@/server/clock";
import { closeDb, db } from "@/server/db/client";
import { appointments, bays, outboundMessages, reminders, settings } from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import { createManualReminder } from "@/server/reminders/service";
import { confirmAppointment, createAppointmentRequest } from "@/server/requests/service";
import { createVehicle } from "@/server/vehicles/service";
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

/** Booking open Mon–Fri, drop-off 8:00 / 13:00. */
const OPEN = { days: [1, 2, 3, 4, 5], morningAt: "08:00", afternoonAt: "13:00" };

/** Monday 1 Feb 2027, 10:00. */
async function world(opts: { open?: boolean } = { open: true }) {
  setClock(() => warsawTime("2027-02-01", "10:00"));
  if (opts.open) await db.insert(settings).values({ key: "booking", value: OPEN });
  const admin = await createStaff({ email: "kuba@t.test", role: "admin", firstName: "Kuba" });
  const people = [];
  for (let i = 0; i < 6; i++) {
    const c = await createCustomerRow({ phone: `+4860020030${i}`, email: `k${i}@t.test`, firstName: `Klient${i}` });
    const { vehicle } = await createVehicle(actorFor(admin), c.id, { make: "Porsche", model: `911-${i}`, origin: "eu" });
    people.push({ user: c, C: actorFor(c), vehicle });
  }
  return { admin, S: actorFor(admin), people };
}

const thu = { day: "2027-02-04", part: "morning" as const };
const book = (who: { C: ReturnType<typeof actorFor>; vehicle: { id: string } }, slot = thu, categoryId = "mechanika") =>
  bookAppointment(who.C, { vehicleId: who.vehicle.id, categoryId, what: "Serwis olejowy", slot });

describe("online booking (phase 3, US-C03, US-S01)", () => {
  it("off until the booking days and drop-off times are set ([BRAK])", async () => {
    const { people } = await world({ open: false });
    expect((await bookingOptions()).enabled).toBe(false);
    await expect(book(people[0])).rejects.toMatchObject({ code: "booking_disabled" });
  });

  it("offers open half-days after the notice period; a booking takes the first free lift for its length", async () => {
    const { people } = await world();
    const opts = await bookingOptions();
    if (!opts.enabled) throw new Error("booking should be on");
    // 24 h notice from Monday 10:00: Tuesday morning (8:00) is too soon, the afternoon is fine.
    expect(opts.free.mechanika).not.toContain("2027-02-02:0");
    expect(opts.free.mechanika).toContain("2027-02-02:1");
    expect(opts.days).not.toContain("2027-02-06"); // Saturday

    const a = await book(people[0]);
    expect(a).toMatchObject({ day: "2027-02-04", part: "morning", endDay: "2027-02-04", endPart: "afternoon", halfDays: 2, source: "online", status: "scheduled" });
    const [bay] = await db.select().from(bays).where(eq(bays.id, a.bayId!));
    expect(bay.name).toBe("Stanowisko 1");

    // Confirmation now, the SMS reminder on Wednesday at 10:00.
    const msgs = await db.select().from(outboundMessages).where(eq(outboundMessages.userId, people[0].user.id));
    expect(msgs.map((m) => m.templateKey).sort()).toEqual(["appointment_confirmed", "appointment_reminder"].sort());
    expect(msgs.find((m) => m.templateKey === "appointment_reminder")!.sendAfter).toEqual(warsawTime("2027-02-03", "10:00"));
    expect(msgs.find((m) => m.templateKey === "appointment_confirmed")!.bodyRendered).toContain("godz. 08:00");
  });

  it("four lifts full: the fifth mechanical booking is refused, bodywork still free; nobody books another's car", async () => {
    const { people } = await world();
    for (let i = 0; i < 4; i++) await book(people[i]);
    await expect(book(people[4])).rejects.toMatchObject({ code: "slot_unavailable" });
    const opts = await bookingOptions();
    if (!opts.enabled) throw new Error();
    expect(opts.free.mechanika).not.toContain("2027-02-04:0");
    // A renovation (10 half-days) goes on the bodywork bay.
    expect(opts.free.renowacje).toContain("2027-02-04:0");
    const reno = await book(people[4], thu, "renowacje");
    expect(reno).toMatchObject({ endDay: "2027-02-10", endPart: "afternoon", halfDays: 10 });

    await expect(bookAppointment(people[5].C, { vehicleId: people[0].vehicle.id, categoryId: "mechanika", what: "x", slot: thu })).rejects.toMatchObject({ code: "not_found" });
    const [first] = await customerAppointments(people[0].C);
    await expect(cancelAppointment(people[5].C, first.appointment.id)).rejects.toMatchObject({ code: "not_found" });
  });

  it("change and cancel up to 24 h before; later only staff; a staff cancellation tells the customer", async () => {
    const { S, people } = await world();
    const a = await book(people[0]);
    const moved = await rescheduleAppointment(people[0].C, a.id, { slot: { day: "2027-02-05", part: "afternoon" } });
    expect(moved).toMatchObject({ day: "2027-02-05", part: "afternoon", endDay: "2027-02-08", endPart: "morning" });
    // The old reminder is cancelled, the new one queued.
    const reminders1 = await db
      .select()
      .from(outboundMessages)
      .where(and(eq(outboundMessages.userId, people[0].user.id), eq(outboundMessages.templateKey, "appointment_reminder")));
    expect(reminders1.map((m) => m.status).sort()).toEqual(["cancelled", "queued"]);

    setClock(() => warsawTime("2027-02-04", "14:00")); // 23 h before Friday 13:00
    const [mine] = await customerAppointments(people[0].C);
    expect(mine.canChange).toBe(false);
    await expect(cancelAppointment(people[0].C, a.id)).rejects.toMatchObject({ code: "too_late_to_change" });
    await expect(rescheduleAppointment(people[0].C, a.id, { slot: { day: "2027-02-09", part: "morning" } })).rejects.toMatchObject({ code: "too_late_to_change" });

    await cancelAppointment(S, a.id, "Awaria podnośnika");
    const [row] = await db.select().from(appointments).where(eq(appointments.id, a.id));
    expect(row.status).toBe("cancelled");
    const [notice] = await db
      .select()
      .from(outboundMessages)
      .where(and(eq(outboundMessages.userId, people[0].user.id), eq(outboundMessages.templateKey, "appointment_cancelled")));
    expect(notice.bodyRendered).toContain("Awaria podnośnika");
  });

  it("staff book on a chosen bay or without one; closures take capacity and report clashing bookings", async () => {
    const { S, people } = await world();
    const [s1] = await db.select().from(bays).where(eq(bays.name, "Stanowisko 1"));
    await bookAppointment(S, { vehicleId: people[0].vehicle.id, categoryId: "mechanika", what: "Hamulce", slot: thu, bay: s1.id });
    await expect(bookAppointment(S, { vehicleId: people[1].vehicle.id, categoryId: "mechanika", what: "Hamulce", slot: thu, bay: s1.id })).rejects.toMatchObject({ code: "slot_unavailable" });
    const off = await bookAppointment(S, { vehicleId: people[1].vehicle.id, categoryId: "mechanika", what: "Diagnoza", slot: thu, bay: "none" });
    expect(off.bayId).toBeNull();
    expect(off.source).toBe("staff");

    // The whole workshop closed on Thursday: nothing offered that day; one booking clashes.
    const { clashing } = await addClosure(S, { bayId: null, fromDay: "2027-02-04", toDay: "2027-02-04", part: null, reason: "Szkolenie" });
    expect(clashing).toBe(2);
    const opts = await bookingOptions();
    if (!opts.enabled) throw new Error();
    expect(opts.free.mechanika.filter((k) => k.startsWith("2027-02-04"))).toEqual([]);
    // Wednesday afternoon would run into Thursday morning.
    expect(opts.free.mechanika).not.toContain("2027-02-03:1");

    const board = await dayBoard(S, "2027-02-04");
    expect(board.bookings).toHaveLength(2);
    expect(board.closures).toHaveLength(1);

    // A bay switched off is no longer offered.
    for (const b of await db.select().from(bays).where(eq(bays.type, "bodywork"))) {
      await saveBay(S, { id: b.id, name: b.name, type: b.type, active: false, sortOrder: b.sortOrder });
    }
    const after = await bookingOptions();
    if (!after.enabled) throw new Error();
    expect(after.free.renowacje).toEqual([]);
  });

  it("the booked reminder: covered while booked, open again after a no-show; check-in marks the booking", async () => {
    const { S, people } = await world();
    const r = await createManualReminder(S, { vehicleId: people[0].vehicle.id, title: "Wymiana opon", dueDate: "2027-02-10", dueKm: null });
    const a = await bookAppointment(people[0].C, { vehicleId: people[0].vehicle.id, categoryId: "mechanika", what: "Wymiana opon", slot: thu, reminderId: r.id });
    expect((await db.select().from(reminders).where(eq(reminders.id, r.id)))[0].state).toBe("booked");

    setClock(() => warsawTime("2027-02-04", "12:00"));
    await markNoShow(S, a.id);
    expect((await db.select().from(reminders).where(eq(reminders.id, r.id)))[0]).toMatchObject({ state: "upcoming", closedReason: null });

    // Booked again, the car arrives: the visit links the booking.
    const b = await bookAppointment(S, { vehicleId: people[0].vehicle.id, categoryId: "mechanika", what: "Wymiana opon", slot: { day: "2027-02-05", part: "morning" } });
    setClock(() => warsawTime("2027-02-05", "08:05"));
    const visit = await checkIn(S, people[0].vehicle.id, { mileage: { value: 50000, unit: "km" }, appointmentId: b.id });
    expect((await db.select().from(appointments).where(eq(appointments.id, b.id)))[0]).toMatchObject({ status: "checked_in", visitId: visit.id });
  });

  it("planned arrivals: dates confirmed on requests while booking is off, until the car comes in", async () => {
    const { S, people } = await world({ open: false });
    const req = await createAppointmentRequest(people[0].C, { vehicleId: people[0].vehicle.id, what: "Wymiana opon", slots: [{ date: "2027-02-03", part: "morning" }] });
    await confirmAppointment(S, req.id, { day: "2027-02-03", time: "09:30" });
    let list = await plannedArrivals(S);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ kind: "request", id: req.id, day: "2027-02-03", what: "Wymiana opon", part: null, missed: false });
    expect(list[0].at).toEqual(warsawTime("2027-02-03", "09:30"));
    // The car arrives: no longer expected.
    setClock(() => warsawTime("2027-02-03", "09:40"));
    await checkIn(S, people[0].vehicle.id, { mileage: { value: 40000, unit: "km" } });
    list = await plannedArrivals(S);
    expect(list).toHaveLength(0);
  });

  it("planned arrivals: bookings with the job and bay; a passed day without the car is flagged", async () => {
    const { S, people } = await world();
    await book(people[0]);
    const later = await bookAppointment(people[1].C, { vehicleId: people[1].vehicle.id, categoryId: "renowacje", what: "Progi", slot: { day: "2027-02-08", part: "afternoon" } });
    let list = await plannedArrivals(S);
    expect(list.map((p) => [p.kind, p.day, p.part, p.what, p.category, p.bayName])).toEqual(
      expect.arrayContaining([
        ["booking", "2027-02-04", "morning", "Serwis olejowy", "mechanika", "Stanowisko 1"],
        ["booking", "2027-02-08", "afternoon", "Progi", "renowacje", "Blacharnia"],
      ]),
    );
    expect(list.find((p) => p.id === later.id)?.at).toEqual(warsawTime("2027-02-08", "13:00"));
    setClock(() => warsawTime("2027-02-05", "09:00"));
    list = await plannedArrivals(S);
    expect(list.find((p) => p.day === "2027-02-04")?.missed).toBe(true);
    expect(list.find((p) => p.id === later.id)?.missed).toBe(false);
  });

  it("with booking on, a request confirmed by staff also takes a lift", async () => {
    const { S, people } = await world();
    const req = await createAppointmentRequest(people[0].C, { vehicleId: people[0].vehicle.id, what: "Klocki", slots: [{ date: "2027-02-04", part: "afternoon" }] });
    await confirmAppointment(S, req.id, { day: "2027-02-04", time: "13:00" });
    const [a] = await db.select().from(appointments).where(eq(appointments.requestId, req.id));
    expect(a).toMatchObject({ day: "2027-02-04", part: "afternoon", source: "request", status: "scheduled" });
    expect(a.bayId).not.toBeNull();
  });
});
