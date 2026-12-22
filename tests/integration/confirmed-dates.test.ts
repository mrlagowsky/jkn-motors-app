import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { warsawDay, warsawTime } from "@/lib/calendar";
import { plannedArrivals } from "@/server/booking/service";
import { setClock } from "@/server/clock";
import { recordConsents } from "@/server/consents/service";
import { closeDb, db } from "@/server/db/client";
import { appointments, auditLog, customerRequests, outboundMessages, reminders, settings } from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import { createManualReminder } from "@/server/reminders/service";
import { confirmedDates } from "@/server/requests/queries";
import {
  acceptProposedDate,
  askForNewDate,
  bookDateForCustomer,
  canCustomerChangeDate,
  cancelConfirmedDate,
  closeRequest,
  confirmAppointment,
  createAppointmentRequest,
  nextConfirmedDateForVehicle,
} from "@/server/requests/service";
import { createVehicle } from "@/server/vehicles/service";
import { addItem } from "@/server/visits/items";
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

/** Wednesday 3 Feb 2027, 10:00: Ewa's Porsche has a tyre reminder; Bogdan has his own car. Online booking off unless asked. */
async function world(opts: { booking?: boolean } = {}) {
  setClock(() => warsawTime("2027-02-03", "10:00"));
  if (opts.booking) await db.insert(settings).values({ key: "booking", value: { days: [1, 2, 3, 4, 5] } });
  const kuba = await createStaff({ email: "kuba@t.test", role: "admin", firstName: "Kuba" });
  const ewa = await createCustomerRow({ phone: "+48600900100", email: "ewa@t.test", firstName: "Ewa" });
  const bogdan = await createCustomerRow({ phone: "+48600900101", firstName: "Bogdan" });
  await recordConsents(db, ewa.id, { service_reminders: true }, { method: "app" }, { actorId: ewa.id });
  const S = actorFor(kuba);
  const { vehicle: porsche } = await createVehicle(S, ewa.id, { make: "Porsche", model: "911", origin: "eu" });
  const { vehicle: bmw } = await createVehicle(S, bogdan.id, { make: "BMW", model: "M3", origin: "eu" });
  const reminder = await createManualReminder(S, { vehicleId: porsche.id, title: "Wymiana opon na letnie", dueDate: "2027-02-20", dueKm: null });
  const request = await createAppointmentRequest(actorFor(ewa), {
    vehicleId: porsche.id,
    what: "Wymiana opon na letnie",
    reminderId: reminder.id,
    slots: [{ date: "2027-02-10", time: "09:00" }],
  });
  return { kuba, S, ewa, E: actorFor(ewa), bogdan, B: actorFor(bogdan), porsche, bmw, reminder, request };
}

const messagesOf = (userId: string, templateKey: string) =>
  db.select().from(outboundMessages).where(and(eq(outboundMessages.userId, userId), eq(outboundMessages.templateKey, templateKey)));
const requestRow = async (id: string) => (await db.select().from(customerRequests).where(eq(customerRequests.id, id)))[0];
const reminderRow = async (id: string) => (await db.select().from(reminders).where(eq(reminders.id, id)))[0];
const queuedDayBefore = async (userId: string) =>
  (await db.select().from(outboundMessages).where(eq(outboundMessages.userId, userId))).filter(
    (m) => (m.templateKey === "appointment_reminder" || m.templateKey === "appointment_reminder_ahead") && m.status === "queued",
  );

describe("confirmed dates (audit: confirmed-request-no-cancel)", () => {
  it("staff move a confirmed date; the same date again (a second click, a colleague) changes and sends nothing", async () => {
    const { S, ewa, request } = await world();
    expect(await confirmAppointment(S, request.id, { day: "2027-02-10", time: "09:00" })).toBe("confirmed");
    const confirmations = (await messagesOf(ewa.id, "appointment_confirmed")).length;
    expect(await confirmAppointment(S, request.id, { day: "2027-02-10", time: "09:00" })).toBe("unchanged");
    expect((await messagesOf(ewa.id, "appointment_confirmed")).length).toBe(confirmations);
    expect(await queuedDayBefore(ewa.id)).toHaveLength(1);

    expect(await confirmAppointment(S, request.id, { day: "2027-02-12", time: "14:00" })).toBe("moved");
    expect((await requestRow(request.id)).appointmentAt).toEqual(warsawTime("2027-02-12", "14:00"));
    // One day-before SMS, for the new date.
    const [dayBefore] = await queuedDayBefore(ewa.id);
    expect(await queuedDayBefore(ewa.id)).toHaveLength(1);
    expect(dayBefore.sendAfter).toEqual(warsawTime("2027-02-11", "10:00"));
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.entity, "request"), eq(auditLog.entityId, request.id)));
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(["confirm", "reschedule"]));
  });

  it("none of the customer's days: they're told theirs is taken and can agree to the workshop's date or refuse it (owner 22.12.2026)", async () => {
    const { S, E, B, ewa, request } = await world();
    // Ewa asked for Wed 10.02 at 9:00; the workshop answers Thu 11.02 at 8:00.
    expect(await confirmAppointment(S, request.id, { day: "2027-02-11", time: "08:00" })).toBe("confirmed");
    expect(await messagesOf(ewa.id, "appointment_confirmed")).toHaveLength(0);
    const told = await messagesOf(ewa.id, "appointment_proposed");
    expect(told.length).toBeGreaterThan(0);
    expect(told[0].bodyRendered).toContain("10.02");
    expect(told[0].bodyRendered).toContain("11.02.2027");
    expect((await requestRow(request.id)).payload.proposal).toEqual({ requested: "10.02", acceptedAt: null });
    // The day before is still announced, as for any date.
    expect(await queuedDayBefore(ewa.id)).toHaveLength(1);

    // A date they never agreed to stays theirs to refuse, even inside the change deadline.
    setClock(() => warsawTime("2027-02-10", "18:00"));
    expect(canCustomerChangeDate(await requestRow(request.id), 24)).toBe(true);
    await expect(acceptProposedDate(B, request.id)).rejects.toMatchObject({ code: "not_found" });
    await acceptProposedDate(E, request.id);
    await acceptProposedDate(E, request.id);
    expect((await requestRow(request.id)).payload.proposal).toMatchObject({ requested: "10.02", acceptedAt: expect.any(String) });
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.entity, "request"), eq(auditLog.entityId, request.id), eq(auditLog.action, "accept_date")));
    expect(audits).toHaveLength(1);
    // Agreed: the usual deadline again.
    await expect(askForNewDate(E, request.id, { slots: [{ date: "2027-02-15" }] })).rejects.toMatchObject({ code: "too_late_to_change" });

    // A date staff move later is just the new date.
    expect(await confirmAppointment(S, request.id, { day: "2027-02-12", time: "09:00" })).toBe("moved");
    expect((await requestRow(request.id)).payload.proposal).toBeNull();
    expect((await messagesOf(ewa.id, "appointment_confirmed")).length).toBeGreaterThan(0);
  });

  it("the office books a customer who called, without the Terminarz: a confirmed date in their name, never a proposal (owner 22.12.2026)", async () => {
    const { S, E, kuba, ewa, porsche } = await world();
    await expect(bookDateForCustomer(E, { vehicleId: porsche.id, services: ["serwis"], day: "2027-02-11", time: "10:00" })).rejects.toMatchObject({ code: "forbidden" });
    await expect(bookDateForCustomer(S, { vehicleId: porsche.id, services: [], what: " ", day: "2027-02-11", time: "10:00" })).rejects.toMatchObject({ code: "validation" });
    await expect(bookDateForCustomer(S, { vehicleId: porsche.id, services: ["serwis"], day: "2027-02-01", time: "10:00" })).rejects.toMatchObject({ code: "validation" });

    const row = await bookDateForCustomer(S, { vehicleId: porsche.id, services: ["antykorozja", "nonsense"], note: "Dzwoniła rano", day: "2027-02-11", time: "10:00" });
    expect(await requestRow(row.id)).toMatchObject({
      customerId: ewa.id,
      vehicleId: porsche.id,
      source: "staff",
      status: "closed",
      outcome: "booked",
      createdBy: kuba.id,
      appointmentAt: warsawTime("2027-02-11", "10:00"),
      payload: { services: ["antykorozja"], note: "Dzwoniła rano", proposal: null },
    });
    expect((await messagesOf(ewa.id, "appointment_confirmed")).length).toBeGreaterThan(0);
    expect(await messagesOf(ewa.id, "appointment_proposed")).toHaveLength(0);
    expect((await nextConfirmedDateForVehicle(S, porsche.id))?.id).toBe(row.id);
    await expect(nextConfirmedDateForVehicle(E, porsche.id)).rejects.toMatchObject({ code: "forbidden" });
    expect((await confirmedDates(S)).map((d) => d.request.id)).toEqual([row.id]);
  });

  it("a request closed another way stays closed", async () => {
    const { S, request } = await world();
    await closeRequest(S, request.id, "Klient zrezygnował");
    await expect(confirmAppointment(S, request.id, { day: "2027-02-10", time: "09:00" })).rejects.toMatchObject({ code: "invalid_state" });
  });

  it("staff cancel: the day-before SMS is withdrawn, the reminder opens again, the customer is told; a new date can follow", async () => {
    const { S, ewa, request, reminder } = await world();
    await confirmAppointment(S, request.id, { day: "2027-02-10", time: "09:00" });
    expect((await reminderRow(reminder.id)).state).toBe("booked");
    const [dayBefore] = await queuedDayBefore(ewa.id);

    await cancelConfirmedDate(S, request.id, { reason: "Choroba mechanika", notify: true });
    expect(await requestRow(request.id)).toMatchObject({ status: "closed", outcome: "cancelled" });
    expect(await reminderRow(reminder.id)).toMatchObject({ state: "upcoming", closedReason: null });
    expect((await db.select().from(outboundMessages).where(eq(outboundMessages.id, dayBefore.id)))[0].status).toBe("cancelled");
    const told = await messagesOf(ewa.id, "appointment_cancelled");
    expect(told.length).toBeGreaterThan(0);
    expect(told[0].bodyRendered).toContain("10.02.2027");
    expect(told[0].bodyRendered).toContain("Choroba mechanika");
    // No longer expected, nor offered in the calendar.
    expect(await plannedArrivals(S)).toHaveLength(0);
    await expect(cancelConfirmedDate(S, request.id)).rejects.toMatchObject({ code: "invalid_state" });

    // The customer calls back: a new date on the same request.
    expect(await confirmAppointment(S, request.id, { day: "2027-02-15", time: "08:00" })).toBe("confirmed");
    expect(await requestRow(request.id)).toMatchObject({ outcome: "booked" });
    expect((await reminderRow(reminder.id)).state).toBe("booked");
    // The customer called to cancel: staff record it without a message to them.
    await cancelConfirmedDate(S, request.id, { notify: false });
    expect((await messagesOf(ewa.id, "appointment_cancelled")).length).toBe(told.length);
    expect(await queuedDayBefore(ewa.id)).toHaveLength(0);
  });

  it("the customer cancels their own date, or asks for another, until the change deadline", async () => {
    const { S, E, B, ewa, request, reminder } = await world();
    await confirmAppointment(S, request.id, { day: "2027-02-10", time: "09:00" });
    // Someone else's request: not found.
    await expect(cancelConfirmedDate(B, request.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(askForNewDate(B, request.id, { slots: [{ date: "2027-02-12" }] })).rejects.toMatchObject({ code: "not_found" });
    await expect(askForNewDate(E, request.id, { slots: [] })).rejects.toMatchObject({ code: "validation" });

    await askForNewDate(E, request.id, { slots: [{ date: "2027-02-12", time: "14:00" }], note: "Wolę piątek" });
    const reopened = await requestRow(request.id);
    // Back in "Do kontaktu" with the new days; the released date stays for staff.
    expect(reopened).toMatchObject({ status: "new", outcome: null, closedAt: null });
    expect(reopened.appointmentAt).toEqual(warsawTime("2027-02-10", "09:00"));
    expect(reopened.payload).toMatchObject({ slots: [{ date: "2027-02-12", time: "14:00" }], note: "Wolę piątek" });
    expect((await reminderRow(reminder.id)).state).toBe("upcoming");
    expect(await queuedDayBefore(ewa.id)).toHaveLength(0);
    expect(await messagesOf(ewa.id, "appointment_cancelled")).toHaveLength(0);
    // Nothing confirmed to cancel now.
    await expect(cancelConfirmedDate(E, request.id)).rejects.toMatchObject({ code: "invalid_state" });

    expect(await confirmAppointment(S, request.id, { day: "2027-02-12", time: "14:00" })).toBe("confirmed");
    // Less than 24 hours before: too late for the app (they call instead).
    setClock(() => warsawTime("2027-02-11", "15:00"));
    await expect(cancelConfirmedDate(E, request.id)).rejects.toMatchObject({ code: "too_late_to_change" });
    await expect(askForNewDate(E, request.id, { slots: [{ date: "2027-02-15" }] })).rejects.toMatchObject({ code: "too_late_to_change" });

    setClock(() => warsawTime("2027-02-09", "12:00"));
    await cancelConfirmedDate(E, request.id);
    expect(await requestRow(request.id)).toMatchObject({ status: "closed", outcome: "cancelled", closedBy: ewa.id });
    expect((await reminderRow(reminder.id)).state).toBe("upcoming");
    // They cancelled it themselves: no "we have to cancel" message.
    expect(await messagesOf(ewa.id, "appointment_cancelled")).toHaveLength(0);
  });

  it("with online booking on: moving replaces the booking (one bay, not two); cancelling frees it", async () => {
    const { S, request } = await world({ booking: true });
    await confirmAppointment(S, request.id, { day: "2027-02-04", time: "13:00" });
    await confirmAppointment(S, request.id, { day: "2027-02-04", time: "13:00" });
    const scheduled = () => db.select().from(appointments).where(and(eq(appointments.requestId, request.id), eq(appointments.status, "scheduled")));
    expect(await scheduled()).toHaveLength(1);

    await confirmAppointment(S, request.id, { day: "2027-02-05", time: "09:00" });
    const now = await scheduled();
    expect(now).toHaveLength(1);
    expect(now[0]).toMatchObject({ day: "2027-02-05", arrivalTime: "09:00" });
    expect(await db.select().from(appointments).where(eq(appointments.requestId, request.id))).toHaveLength(2);

    await cancelConfirmedDate(S, request.id, { notify: false });
    expect(await scheduled()).toHaveLength(0);
  });

  it("'Do kontaktu' lists dates ahead and lately missed ones — not those the car came for, or cancelled", async () => {
    const { S, E, ewa, porsche, request } = await world();
    const celina = await createCustomerRow({ phone: "+48600900102", firstName: "Celina" });
    const { vehicle: mini } = await createVehicle(S, celina.id, { make: "Mini", model: "Cooper", origin: "eu" });
    const missed = await createAppointmentRequest(actorFor(celina), { vehicleId: mini.id, what: "Hamulce", slots: [{ date: "2027-02-04", time: "09:00" }] });

    await confirmAppointment(S, request.id, { day: "2027-02-10", time: "09:00" });
    await confirmAppointment(S, missed.id, { day: "2027-02-04", time: "09:00" });
    setClock(() => warsawTime("2027-02-06", "10:00"));
    const list = await confirmedDates(S);
    expect(list.map((d) => [d.request.id, d.missed])).toEqual([
      [missed.id, true],
      [request.id, false],
    ]);
    expect(list[1]).toMatchObject({ customer: { id: ewa.id }, vehicle: { id: porsche.id } });
    expect(await confirmedDates(S, { mine: true })).toHaveLength(0);

    // Cancelled by the customer, or the car came in: off the list.
    await cancelConfirmedDate(E, request.id);
    await checkIn(S, mini.id, { mileage: { value: 50_000, unit: "km" } });
    expect(await confirmedDates(S)).toHaveLength(0);
  });
});

describe("past records (audit: backfill-items-dated-today)", () => {
  it("an item posted without a performer or date is the visit's date, done by nobody known — never the typist", async () => {
    const { S, porsche } = await world();
    const visit = await checkIn(S, porsche.id, { backfill: { date: "2023-05-10", externalWorkshopName: "Auto-Serwis Kowalski" }, mileage: { value: 120_000, unit: "km" } });
    // What the item form posts for a past record left at its defaults: an empty performer.
    const item = await addItem(S, visit.id, { name: "Olej silnikowy", kind: "replaced", performedBy: null, performedAt: null, nextDueDate: "2024-05-10" });
    expect(item.performedBy).toBeNull();
    expect(warsawDay(item.performedAt!)).toBe("2023-05-10");
    expect(item.nextDueDate).toBe("2024-05-10");
  });
});
