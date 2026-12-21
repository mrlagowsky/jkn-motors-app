import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { warsawTime } from "@/lib/calendar";
import { setClock } from "@/server/clock";
import { recordConsents } from "@/server/consents/service";
import { closeDb, db } from "@/server/db/client";
import { customerRequests, outboundMessages, reminders } from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import { createManualReminder } from "@/server/reminders/service";
import {
  answerQuestion,
  askQuestion,
  closeRequest,
  confirmAppointment,
  createAppointmentRequest,
  logContact,
  reportDoneElsewhere,
  requestDeletion,
  snoozeReminder,
} from "@/server/requests/service";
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

/** Wednesday 3 Feb 2027: Ewa's Porsche has a tyre reminder; Bogdan has his own car. */
async function world() {
  setClock(() => warsawTime("2027-02-03", "10:00"));
  const kuba = await createStaff({ email: "kuba@t.test", role: "admin", firstName: "Kuba" });
  const ewa = await createCustomerRow({ phone: "+48600900100", email: "ewa@t.test", firstName: "Ewa" });
  const bogdan = await createCustomerRow({ phone: "+48600900101", firstName: "Bogdan" });
  await recordConsents(db, ewa.id, { service_reminders: true }, { method: "app" }, { actorId: ewa.id });
  const admin = actorFor(kuba);
  const { vehicle: porsche } = await createVehicle(admin, ewa.id, { make: "Porsche", model: "911", origin: "eu" });
  const { vehicle: bmw } = await createVehicle(admin, bogdan.id, { make: "BMW", model: "M3", origin: "eu" });
  const reminder = await createManualReminder(admin, { vehicleId: porsche.id, title: "Wymiana opon na letnie", dueDate: "2027-02-20", dueKm: null });
  return { kuba, admin, ewa, bogdan, porsche, bmw, reminder };
}

const messagesOf = (userId: string, templateKey: string) =>
  db.select().from(outboundMessages).where(and(eq(outboundMessages.userId, userId), eq(outboundMessages.templateKey, templateKey)));

describe("appointment requests (spec §8)", () => {
  it("only for the customer's own car and reminder; confirming books the reminder, sends the date and a reminder before the visit", async () => {
    const { admin, ewa, bogdan, porsche, bmw, reminder } = await world();
    // A day without an hour: "jeszcze nie wiem — w godzinach otwarcia" (the day confirmed below, so no "another date" message).
    const slots = [{ date: "2027-02-10", time: null }];

    // Another customer's car, or their reminder on one's own car: not found.
    await expect(createAppointmentRequest(actorFor(bogdan), { vehicleId: porsche.id, what: "Opony", slots })).rejects.toMatchObject({ code: "not_found" });
    await expect(createAppointmentRequest(actorFor(bogdan), { vehicleId: bmw.id, what: "Opony", reminderId: reminder.id, slots })).rejects.toMatchObject({ code: "not_found" });
    await expect(createAppointmentRequest(actorFor(ewa), { vehicleId: porsche.id, what: "Opony", slots: [{ date: "2027-02-01", time: "09:00" }] })).rejects.toMatchObject({ code: "validation" });
    // Nothing said about what for: neither a service nor a description.
    await expect(createAppointmentRequest(actorFor(ewa), { vehicleId: porsche.id, services: [], what: "  ", slots })).rejects.toMatchObject({
      details: { issues: [{ field: "services", code: "services_required" }] },
    });
    const byService = await createAppointmentRequest(actorFor(ewa), { vehicleId: porsche.id, services: ["wulkanizacja", "nonsense"], slots: [{ date: "2027-02-09", time: "14:00" }] });
    expect(byService.payload).toMatchObject({ services: ["wulkanizacja"], what: null, slots: [{ date: "2027-02-09", time: "14:00" }] });

    const request = await createAppointmentRequest(actorFor(ewa), { vehicleId: porsche.id, what: "Wymiana opon na letnie", reminderId: reminder.id, slots });
    expect(request).toMatchObject({ type: "appointment", source: "reminder", status: "new" });

    // Wednesday 10 Feb at 9:00: the day before is a normal sending day.
    await confirmAppointment(admin, request.id, { day: "2027-02-10", time: "09:00" });
    const [booked] = await db.select().from(reminders).where(eq(reminders.id, reminder.id));
    expect(booked.state).toBe("booked");
    const [closed] = await db.select().from(customerRequests).where(eq(customerRequests.id, request.id));
    expect(closed).toMatchObject({ status: "closed", outcome: "booked" });
    expect(closed.appointmentAt?.toISOString()).toBe(warsawTime("2027-02-10", "09:00").toISOString());
    expect((await messagesOf(ewa.id, "appointment_confirmed")).length).toBeGreaterThan(0);
    const [dayBefore] = await messagesOf(ewa.id, "appointment_reminder");
    expect(dayBefore.sendAfter?.toISOString()).toBe(warsawTime("2027-02-09", "10:00").toISOString());
    expect(dayBefore.bodyRendered).toMatch(/^Jutro, godz\. 09:00, przyjmujemy Porsche 911\. .* http/);

    // Moved to Monday 15 Feb: the old reminder is withdrawn; Sunday has no sending, so Saturday names the day.
    await confirmAppointment(admin, request.id, { day: "2027-02-15", time: "09:00" });
    expect((await db.select().from(outboundMessages).where(eq(outboundMessages.id, dayBefore.id)))[0].status).toBe("cancelled");
    const [ahead] = await messagesOf(ewa.id, "appointment_reminder_ahead");
    expect(ahead.sendAfter?.toISOString()).toBe(warsawTime("2027-02-13", "10:00").toISOString());
    expect(ahead.bodyRendered).toMatch(/^W poniedziałek 15\.02, godz\. 09:00, przyjmujemy Porsche 911\./);
  });
});

describe("questions, 'To już zrobione', snooze and deletion (spec §8, §11)", () => {
  it("a question is answered once and the customer is told", async () => {
    const { admin, ewa, porsche } = await world();
    await expect(askQuestion(actorFor(ewa), { question: "   " })).rejects.toMatchObject({ code: "validation" });
    const q = await askQuestion(actorFor(ewa), { question: "Czy sprawdzicie też zapas?", vehicleId: porsche.id });
    await answerQuestion(admin, q.id, "Tak, wszystkie koła.");
    const [row] = await db.select().from(customerRequests).where(eq(customerRequests.id, q.id));
    expect(row).toMatchObject({ status: "closed", outcome: "answered", answer: "Tak, wszystkie koła." });
    expect((await messagesOf(ewa.id, "question_answered")).length).toBeGreaterThan(0);

    const deletion = await requestDeletion(actorFor(ewa));
    await expect(answerQuestion(admin, deletion.id, "?")).rejects.toMatchObject({ code: "invalid_state" });
    // A second tap does not open a second request.
    expect((await requestDeletion(actorFor(ewa))).id).toBe(deletion.id);
  });

  it("'done elsewhere' stops messages and closes the reminder when staff close the request; only the owner can do it", async () => {
    const { admin, ewa, bogdan, reminder } = await world();
    await expect(reportDoneElsewhere(actorFor(bogdan), reminder.id)).rejects.toMatchObject({ code: "not_found" });
    await reportDoneElsewhere(actorFor(ewa), reminder.id, "Wymienione w innym serwisie");
    const [reported] = await db.select().from(reminders).where(eq(reminders.id, reminder.id));
    expect(reported.customerReportedDoneAt).not.toBeNull();
    const [request] = await db.select().from(customerRequests).where(eq(customerRequests.type, "done_elsewhere"));
    await closeRequest(admin, request.id, "Wpisane do historii");
    expect((await db.select().from(reminders).where(eq(reminders.id, reminder.id)))[0].state).toBe("done");
  });

  it("snooze and call outcomes only touch the customer's own reminder", async () => {
    const { admin, ewa, bogdan, reminder } = await world();
    await expect(snoozeReminder(actorFor(bogdan), reminder.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(logContact(admin, { customerId: bogdan.id, reminderId: reminder.id, outcome: "booked" })).rejects.toMatchObject({ code: "not_found" });
    await snoozeReminder(actorFor(ewa), reminder.id);
    expect((await db.select().from(reminders).where(eq(reminders.id, reminder.id)))[0].snoozedUntil).toBe("2027-03-05");
    await logContact(admin, { customerId: ewa.id, reminderId: reminder.id, outcome: "booked" });
    expect((await db.select().from(reminders).where(eq(reminders.id, reminder.id)))[0].state).toBe("booked");
  });
});
