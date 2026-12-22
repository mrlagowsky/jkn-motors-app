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
import { appointments, bays, outboundMessages, reminders, settings, vehicles } from "@/server/db/schema";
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

/** Booking open Mon–Fri; drop-off hours 8–18 and the 13:00 split are the defaults. */
const OPEN = { days: [1, 2, 3, 4, 5] };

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

const THU = "2027-02-04";
type Who = { C: ReturnType<typeof actorFor>; vehicle: { id: string } };
/** A customer's online booking: services, a day and an hour (null: "jeszcze nie wiem"). */
const book = (who: Who, services: string[], day = THU, time: string | null = null, what = "") =>
  bookAppointment(who.C, { vehicleId: who.vehicle.id, services, what, arrival: { day, time } });
const SERWIS = ["serwis"];

describe("online booking (phase 3, US-C03, US-S01; owner's changes 02.11.2026)", () => {
  it("off until the booking days are set ([BRAK])", async () => {
    const { people } = await world({ open: false });
    expect((await bookingOptions()).enabled).toBe(false);
    await expect(book(people[0], SERWIS)).rejects.toMatchObject({ code: "booking_disabled" });
  });

  it("offers drop-off hours 8–18 per day after the notice period, or 'jeszcze nie wiem'", async () => {
    await world();
    const opts = await bookingOptions();
    if (!opts.enabled) throw new Error("booking should be on");
    expect(opts.hours).toEqual(["08:00", "09:00", "10:00", "11:00", "12:00", "13:00", "14:00", "15:00", "16:00", "17:00"]);
    const serwis = opts.offers["mechanical:2"];
    // 24 h notice from Monday 10:00: Tuesday from 10:00 only, so "jeszcze nie wiem" (from 8:00) isn't offered.
    expect(serwis["2027-02-02"]).toEqual({ flexible: false, hours: ["10:00", "11:00", "12:00", "13:00", "14:00", "15:00", "16:00", "17:00"] });
    expect(serwis[THU]).toEqual({ flexible: true, hours: opts.hours });
    expect(opts.days).not.toContain("2027-02-06"); // Saturday
    // Monday itself is too soon for the notice: not listed at all, rather than shown as full.
    expect(opts.days[0]).toBe("2027-02-02");
    // Every combination of bay type and length the services can add up to.
    expect(Object.keys(opts.offers).sort()).toEqual(["bodywork:1", "bodywork:2", "bodywork:4", "mechanical:1", "mechanical:2", "mechanical:4"]);
  });

  it("a booking holds a bay for its longest service, the bodywork bay when one needs it; the hour may stay open", async () => {
    const { people } = await world();
    // "Jeszcze nie wiem": held from the morning; a service holds the bay all day.
    const a = await book(people[0], SERWIS);
    expect(a).toMatchObject({ day: THU, part: "morning", arrivalTime: null, endDay: THU, endPart: "afternoon", halfDays: 2, services: ["serwis"], what: "" });
    const [s1] = await db.select().from(bays).where(eq(bays.id, a.bayId!));
    expect(s1.name).toBe("Stanowisko 1");
    // Tyres and tuning at 14:00: the afternoon start, tuning's 4 half-days, over the weekend.
    const b = await book(people[1], ["wulkanizacja", "tuning"], THU, "14:00", "Wydech i opony");
    expect(b).toMatchObject({ part: "afternoon", arrivalTime: "14:00", halfDays: 4, endDay: "2027-02-08", endPart: "morning" });
    // Accident repair goes to the bodywork bay.
    const c = await book(people[2], ["serwis", "powypadkowa"], THU, "09:00");
    const [bay] = await db.select().from(bays).where(eq(bays.id, c.bayId!));
    expect(bay.type).toBe("bodywork");

    // Messages: the opening hours when no hour was given, the reminder the day before at 10:00.
    const msgs = await db.select().from(outboundMessages).where(eq(outboundMessages.userId, people[0].user.id));
    expect(msgs.find((m) => m.templateKey === "appointment_confirmed")!.bodyRendered).toContain("godz. 08:00–18:00");
    const reminder = msgs.find((m) => m.templateKey === "appointment_reminder")!;
    expect(reminder.sendAfter).toEqual(warsawTime("2027-02-03", "10:00"));
    expect(reminder.bodyRendered).toMatch(/^Jutro, godz\. 08:00–18:00, przyjmujemy/);
  });

  it("checks what and when: at least one service, an hour within opening hours, a day still free", async () => {
    const { S, people } = await world();
    await expect(book(people[0], [])).rejects.toMatchObject({ details: { issues: [{ field: "services", code: "services_required" }] } });
    await expect(book(people[0], ["nonsense"])).rejects.toMatchObject({ details: { issues: [{ field: "services", code: "services_required" }] } });
    await expect(book(people[0], SERWIS, THU, "18:30")).rejects.toMatchObject({ details: { issues: [{ field: "time", code: "invalid_time" }] } });
    await expect(book(people[0], SERWIS, THU, "07:00")).rejects.toMatchObject({ details: { issues: [{ field: "time", code: "invalid_time" }] } });
    await expect(book(people[0], SERWIS, "2027-02-06")).rejects.toMatchObject({ code: "slot_unavailable" }); // Saturday
    // Staff may book with a description only.
    const staffBooked = await bookAppointment(S, { vehicleId: people[1].vehicle.id, services: [], what: "Stuki w zawieszeniu", arrival: { day: THU, time: "08:00" } });
    expect(staffBooked).toMatchObject({ services: [], what: "Stuki w zawieszeniu", halfDays: 2, source: "staff" });
    // A car without an owner (owner feedback 26.11.2026) is attached to a customer first.
    await db.update(vehicles).set({ currentOwnerId: null }).where(eq(vehicles.id, people[2].vehicle.id));
    await expect(bookAppointment(S, { vehicleId: people[2].vehicle.id, services: SERWIS, arrival: { day: THU, time: "08:00" } })).rejects.toMatchObject({ code: "vehicle_no_owner" });
  });

  it("four lifts full on Thursday morning: the morning is refused, the afternoon still offered; nobody books another's car", async () => {
    const { people } = await world();
    // Pre-purchase inspections take half a day: four of them fill the morning.
    for (let i = 0; i < 4; i++) await book(people[i], ["ogledziny"], THU, "08:00");
    await expect(book(people[4], ["ogledziny"], THU, "09:00")).rejects.toMatchObject({ code: "slot_unavailable" });
    await expect(book(people[4], ["ogledziny"], THU, null)).rejects.toMatchObject({ code: "slot_unavailable" });
    const opts = await bookingOptions();
    if (!opts.enabled) throw new Error();
    expect(opts.offers["mechanical:1"][THU]).toEqual({ flexible: false, hours: ["13:00", "14:00", "15:00", "16:00", "17:00"] });
    expect(opts.offers["bodywork:1"][THU].flexible).toBe(true);
    expect(await book(people[4], ["ogledziny"], THU, "14:00")).toMatchObject({ part: "afternoon" });

    await expect(bookAppointment(people[5].C, { vehicleId: people[0].vehicle.id, services: SERWIS, arrival: { day: THU, time: null } })).rejects.toMatchObject({ code: "not_found" });
    const [first] = await customerAppointments(people[0].C);
    await expect(cancelAppointment(people[5].C, first.appointment.id)).rejects.toMatchObject({ code: "not_found" });
  });

  it("change and cancel up to 24 h before; later only staff; a staff cancellation tells the customer", async () => {
    const { S, people } = await world();
    const a = await book(people[0], SERWIS, THU, "08:00");
    // Friday 15:00: the afternoon start runs into Monday morning; the hour can be set later too.
    const moved = await rescheduleAppointment(people[0].C, a.id, { arrival: { day: "2027-02-05", time: "15:00" } });
    expect(moved).toMatchObject({ day: "2027-02-05", part: "afternoon", arrivalTime: "15:00", endDay: "2027-02-08", endPart: "morning" });
    const reminders1 = await db
      .select()
      .from(outboundMessages)
      .where(and(eq(outboundMessages.userId, people[0].user.id), eq(outboundMessages.templateKey, "appointment_reminder")));
    expect(reminders1.map((m) => m.status).sort()).toEqual(["cancelled", "queued"]);

    setClock(() => warsawTime("2027-02-04", "16:00")); // 23 h before Friday 15:00
    const [mine] = await customerAppointments(people[0].C);
    expect(mine.canChange).toBe(false);
    await expect(cancelAppointment(people[0].C, a.id)).rejects.toMatchObject({ code: "too_late_to_change" });
    await expect(rescheduleAppointment(people[0].C, a.id, { arrival: { day: "2027-02-09", time: null } })).rejects.toMatchObject({ code: "too_late_to_change" });

    await cancelAppointment(S, a.id, "Awaria podnośnika");
    const [row] = await db.select().from(appointments).where(eq(appointments.id, a.id));
    expect(row.status).toBe("cancelled");
    const [notice] = await db
      .select()
      .from(outboundMessages)
      .where(and(eq(outboundMessages.userId, people[0].user.id), eq(outboundMessages.templateKey, "appointment_cancelled")));
    expect(notice.bodyRendered).toContain("Awaria podnośnika");
  });

  it("staff book on a chosen bay, without one or for longer; closures take capacity and report clashing bookings", async () => {
    const { S, people } = await world();
    const [s1] = await db.select().from(bays).where(eq(bays.name, "Stanowisko 1"));
    const staffBook = (i: number, bay: string, halfDays?: number) =>
      bookAppointment(S, { vehicleId: people[i].vehicle.id, services: SERWIS, what: "", arrival: { day: THU, time: "08:00" }, bay, halfDays });
    await staffBook(0, s1.id);
    await expect(staffBook(1, s1.id)).rejects.toMatchObject({ code: "slot_unavailable" });
    const off = await staffBook(1, "none");
    expect(off.bayId).toBeNull();
    expect(off.source).toBe("staff");
    // A renovation booked by staff: ten half-days on a lift.
    expect(await staffBook(2, "auto", 10)).toMatchObject({ halfDays: 10, endDay: "2027-02-10", endPart: "afternoon" });

    // The whole workshop closed on Thursday: nothing offered that day; three bookings clash.
    const { clashing } = await addClosure(S, { bayId: null, fromDay: THU, toDay: THU, part: null, reason: "Szkolenie" });
    expect(clashing).toBe(3);
    const opts = await bookingOptions();
    if (!opts.enabled) throw new Error();
    expect(opts.offers["mechanical:2"][THU]).toBeUndefined();
    // Wednesday afternoon would run into Thursday morning.
    expect(opts.offers["mechanical:2"]["2027-02-03"].hours).not.toContain("13:00");

    const board = await dayBoard(S, THU);
    expect(board.bookings).toHaveLength(3);
    expect(board.closures).toHaveLength(1);

    // A bay switched off is no longer offered.
    for (const b of await db.select().from(bays).where(eq(bays.type, "bodywork"))) {
      await saveBay(S, { id: b.id, name: b.name, type: b.type, active: false, sortOrder: b.sortOrder });
    }
    const after = await bookingOptions();
    if (!after.enabled) throw new Error();
    expect(after.offers["bodywork:2"]).toEqual({});
  });

  it("the booked reminder: covered while booked, open again after a no-show; check-in marks the booking", async () => {
    const { S, people } = await world();
    const r = await createManualReminder(S, { vehicleId: people[0].vehicle.id, title: "Wymiana opon", dueDate: "2027-02-10", dueKm: null });
    const a = await bookAppointment(people[0].C, { vehicleId: people[0].vehicle.id, services: ["wulkanizacja"], arrival: { day: THU, time: null }, reminderId: r.id });
    expect((await db.select().from(reminders).where(eq(reminders.id, r.id)))[0].state).toBe("booked");

    setClock(() => warsawTime("2027-02-04", "12:00"));
    await markNoShow(S, a.id);
    expect((await db.select().from(reminders).where(eq(reminders.id, r.id)))[0]).toMatchObject({ state: "upcoming", closedReason: null });

    // Booked again, the car arrives: the visit links the booking.
    const b = await bookAppointment(S, { vehicleId: people[0].vehicle.id, services: ["wulkanizacja"], arrival: { day: "2027-02-05", time: "08:00" } });
    setClock(() => warsawTime("2027-02-05", "08:05"));
    const visit = await checkIn(S, people[0].vehicle.id, { mileage: { value: 50000, unit: "km" }, appointmentId: b.id });
    expect((await db.select().from(appointments).where(eq(appointments.id, b.id)))[0]).toMatchObject({ status: "checked_in", visitId: visit.id });
  });

  it("planned arrivals: dates confirmed on requests while booking is off, until the car comes in", async () => {
    const { S, people } = await world({ open: false });
    const req = await createAppointmentRequest(people[0].C, { vehicleId: people[0].vehicle.id, services: ["wulkanizacja"], what: "Opony zimowe", slots: [{ date: "2027-02-03", time: null }] });
    await confirmAppointment(S, req.id, { day: "2027-02-03", time: "09:30" });
    let list = await plannedArrivals(S);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ kind: "request", id: req.id, day: "2027-02-03", time: "09:30", what: "Opony zimowe", services: ["wulkanizacja"], missed: false });
    expect(list[0].at).toEqual(warsawTime("2027-02-03", "09:30"));
    // The car arrives with the date linked at check-in: no longer expected.
    setClock(() => warsawTime("2027-02-03", "09:40"));
    await checkIn(S, people[0].vehicle.id, { mileage: { value: 40000, unit: "km" }, requestId: req.id });
    list = await plannedArrivals(S);
    expect(list).toHaveLength(0);
  });

  it("planned arrivals: a car checked in without its date keeps the date listed with 'Połącz ze zleceniem' (owner 15.12.2026)", async () => {
    const { S, people } = await world({ open: false });
    const req = await createAppointmentRequest(people[0].C, { vehicleId: people[0].vehicle.id, services: ["wulkanizacja"], slots: [{ date: "2027-02-04", time: null }] });
    await confirmAppointment(S, req.id, { day: "2027-02-04", time: "09:30" });
    // A day early, and the date not picked at check-in.
    setClock(() => warsawTime("2027-02-03", "09:40"));
    const visit = await checkIn(S, people[0].vehicle.id, { mileage: { value: 40000, unit: "km" } });
    const list = await plannedArrivals(S);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ kind: "request", id: req.id, carInside: true, activeVisit: { id: visit.id } });
  });

  it("planned arrivals: bookings with the services, hour and bay; a passed day without the car is flagged", async () => {
    const { S, people } = await world();
    await book(people[0], SERWIS, THU, null, "Olej");
    const later = await book(people[1], ["antykorozja"], "2027-02-08", "13:00");
    let list = await plannedArrivals(S);
    expect(list.map((p) => [p.kind, p.day, p.time, p.services, p.what, p.bayName])).toEqual(
      expect.arrayContaining([
        ["booking", THU, null, ["serwis"], "Olej", "Stanowisko 1"],
        ["booking", "2027-02-08", "13:00", ["antykorozja"], "", "Blacharnia"],
      ]),
    );
    expect(list.find((p) => p.id === later.id)?.at).toEqual(warsawTime("2027-02-08", "13:00"));
    setClock(() => warsawTime("2027-02-05", "09:00"));
    list = await plannedArrivals(S);
    expect(list.find((p) => p.day === THU)?.missed).toBe(true);
    expect(list.find((p) => p.id === later.id)?.missed).toBe(false);
  });

  it("one car, one booking for the same days: a second tap, a second device or staff at the same time is refused", async () => {
    const { S, people } = await world();
    const confirmations = async () =>
      (await db.select().from(outboundMessages).where(and(eq(outboundMessages.userId, people[0].user.id), eq(outboundMessages.templateKey, "appointment_confirmed")))).length;
    const first = await book(people[0], SERWIS, THU, "08:00");
    const sent = await confirmations();
    await expect(book(people[0], SERWIS, THU, "08:00")).rejects.toMatchObject({
      code: "validation",
      details: { issues: [{ field: "day", code: "already_booked" }], appointmentId: first.id },
    });
    await expect(book(people[0], ["ogledziny"], THU, "14:00")).rejects.toMatchObject({ details: { issues: [{ field: "day", code: "already_booked" }] } });
    await expect(bookAppointment(S, { vehicleId: people[0].vehicle.id, services: SERWIS, what: "", arrival: { day: THU, time: "09:00" } })).rejects.toMatchObject({
      details: { issues: [{ field: "day", code: "already_booked" }] },
    });
    expect(await db.select().from(appointments).where(eq(appointments.vehicleId, people[0].vehicle.id))).toHaveLength(1);
    // No second confirmation either.
    expect(sent).toBeGreaterThan(0);
    expect(await confirmations()).toBe(sent);

    // Another week is another booking; moving it onto the first one's days is refused.
    const later = await book(people[0], SERWIS, "2027-02-11", "08:00");
    await expect(rescheduleAppointment(people[0].C, later.id, { arrival: { day: THU, time: "13:00" } })).rejects.toMatchObject({
      details: { issues: [{ field: "day", code: "already_booked" }] },
    });
    // Moving within its own days is fine.
    expect(await rescheduleAppointment(people[0].C, later.id, { arrival: { day: "2027-02-11", time: "13:00" } })).toMatchObject({ part: "afternoon" });
    // Once cancelled, that day is free for the car again.
    await cancelAppointment(people[0].C, first.id);
    expect(await book(people[0], SERWIS, THU, "08:00")).toMatchObject({ day: THU, status: "scheduled" });
  });

  it("with booking on, a request confirmed by staff also takes a bay — the bodywork one for an accident repair", async () => {
    const { S, people } = await world();
    const req = await createAppointmentRequest(people[0].C, { vehicleId: people[0].vehicle.id, services: ["powypadkowa"], slots: [{ date: THU, time: null }] });
    await confirmAppointment(S, req.id, { day: THU, time: "13:00" });
    const [a] = await db.select().from(appointments).where(eq(appointments.requestId, req.id));
    expect(a).toMatchObject({ day: THU, part: "afternoon", arrivalTime: "13:00", source: "request", status: "scheduled", services: ["powypadkowa"] });
    const [bay] = await db.select().from(bays).where(eq(bays.id, a.bayId!));
    expect(bay.type).toBe("bodywork");
  });
});
