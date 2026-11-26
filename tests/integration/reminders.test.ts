import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, like } from "drizzle-orm";
import { warsawTime } from "@/lib/calendar";
import { setClock } from "@/server/clock";
import { recordConsents } from "@/server/consents/service";
import { closeDb, db } from "@/server/db/client";
import { customerProfiles, outboundMessages, reminderNotifications, reminders, vehicles } from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import { runDailyReminders, runRemindersForVehicle } from "@/server/reminders/engine";
import { callList } from "@/server/requests/queries";
import { logContact, snoozeReminder } from "@/server/requests/service";
import { createVehicle, customerUpdateMileage } from "@/server/vehicles/service";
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

/** An oil change on Wed 4 March 2026 at 50 000 km: next due 4 March 2027 or 65 000 km (first notice Tue 2 Feb 2027). */
async function oilChange(opts: { consent?: boolean; vip?: boolean; contactPerson?: boolean } = {}) {
  const action = await seedCatalog();
  const mechanic = await createStaff({ email: "bartek@t.test", firstName: "Bartek" });
  const kuba = await createStaff({ email: "kuba@t.test", role: "admin", firstName: "Kuba" });
  const customer = await createCustomerRow({ phone: "+48600900100", email: "ewa@t.test", firstName: "Ewa" });
  if (opts.consent !== false) await recordConsents(db, customer.id, { service_reminders: true }, { method: "app" }, { actorId: customer.id });
  if (opts.vip) await db.update(customerProfiles).set({ vip: true, contactPersonId: opts.contactPerson ? kuba.id : null }).where(eq(customerProfiles.userId, customer.id));
  setClock(at("2026-03-04"));
  const { vehicle } = await createVehicle(actorFor(kuba), customer.id, { make: "Porsche", model: "911", origin: "eu" });
  const visit = await checkIn(actorFor(mechanic), vehicle.id, { mileage: { value: 50000, unit: "km" } });
  await addItem(actorFor(mechanic), visit.id, { name: "Olej silnikowy i filtr", kind: "replaced", serviceActionId: action("Olej silnikowy i filtr").id });
  // Agreed work only: the reminder starts when the customer approves the scope.
  await recordScopeApproval(actorFor(mechanic), visit.id, { method: "phone" });
  const [reminder] = await db.select().from(reminders).where(eq(reminders.vehicleId, vehicle.id));
  return { customer, vehicle, reminder, mechanic, kuba };
}

const reminderMessages = (userId: string) =>
  db.select().from(outboundMessages).where(and(eq(outboundMessages.userId, userId), like(outboundMessages.templateKey, "reminder\\_%")));

describe("reminder engine (spec §5, scenario 4)", () => {
  it("an oil item creates a reminder; the first notice goes once at T−30 by SMS and e-mail; re-running sends nothing", async () => {
    const { customer, vehicle, reminder } = await oilChange();
    expect(reminder).toMatchObject({ title: "Olej silnikowy i filtr", dueDate: "2027-03-04", dueKm: 65000, state: "upcoming" });

    setClock(at("2027-02-01"));
    await runRemindersForVehicle(vehicle.id);
    expect(await reminderMessages(customer.id)).toHaveLength(0);

    setClock(at("2027-02-02"));
    await runRemindersForVehicle(vehicle.id);
    const sent = await reminderMessages(customer.id);
    expect(sent.map((m) => m.channel).sort()).toEqual(["email", "sms"]);
    expect(sent.find((m) => m.channel === "sms")!.bodyRendered).toMatch(/^JKN Motors: Ewa, w Porsche 911 zbliża się termin: Olej silnikowy i filtr \(do 04\.03\.2027\)\. Umów wizytę: http/);
    const [r] = await db.select().from(reminders).where(eq(reminders.id, reminder.id));
    expect(r.state).toBe("due_soon");

    await runRemindersForVehicle(vehicle.id);
    setClock(at("2027-02-03"));
    await runRemindersForVehicle(vehicle.id);
    expect(await reminderMessages(customer.id)).toHaveLength(2);
    const notes = await db.select().from(reminderNotifications).where(eq(reminderNotifications.reminderId, reminder.id));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ step: "first", decision: "sent" });
  });

  it("a car without an owner: states move on, no notice is decided or sent; once attached, the owner gets the current step", async () => {
    const { customer, vehicle, reminder } = await oilChange();
    await db.update(vehicles).set({ currentOwnerId: null }).where(eq(vehicles.id, vehicle.id));
    setClock(at("2027-02-02"));
    expect((await runDailyReminders()).vehicles).toBe(0);
    await runRemindersForVehicle(vehicle.id);
    const [r] = await db.select().from(reminders).where(eq(reminders.id, reminder.id));
    expect(r.state).toBe("due_soon");
    expect(await db.select().from(reminderNotifications)).toEqual([]);
    expect(await reminderMessages(customer.id)).toHaveLength(0);

    await db.update(vehicles).set({ currentOwnerId: customer.id }).where(eq(vehicles.id, vehicle.id));
    await runRemindersForVehicle(vehicle.id);
    expect((await reminderMessages(customer.id)).map((m) => m.channel).sort()).toEqual(["email", "sms"]);
  });

  it("without consent the customer is skipped with a reason and appears on the call list", async () => {
    const { customer, vehicle, reminder, kuba } = await oilChange({ consent: false });
    // Already at the first notice, when a message would have gone out.
    setClock(at("2027-02-02"));
    await runRemindersForVehicle(vehicle.id);
    expect((await callList(actorFor(kuba))).find((x) => x.id === reminder.id)).toMatchObject({ state: "due_soon", skippedReason: "no_consent" });

    setClock(at("2027-03-05"));
    await runRemindersForVehicle(vehicle.id);
    expect(await reminderMessages(customer.id)).toHaveLength(0);
    const notes = await db.select().from(reminderNotifications).where(eq(reminderNotifications.reminderId, reminder.id));
    expect(notes.find((n) => n.step === "second")).toMatchObject({ decision: "skipped", reason: "no_consent" });
    expect(notes.find((n) => n.step === "first")).toMatchObject({ decision: "skipped", reason: "no_consent" });
    const rows = await callList(actorFor(kuba));
    expect(rows.find((x) => x.id === reminder.id)).toMatchObject({ kind: "reminder", state: "due", skippedReason: "no_consent", consents: { service_reminders: false } });
  });

  it("a VIP lands on the call list first (assigned to their contact person) and gets the SMS after 3 working days", async () => {
    const { customer, vehicle, reminder, kuba } = await oilChange({ vip: true, contactPerson: true });
    setClock(at("2027-02-02")); // Tuesday
    await runRemindersForVehicle(vehicle.id);
    expect(await reminderMessages(customer.id)).toHaveLength(0);
    const list = await callList(actorFor(kuba), { mine: true });
    expect(list.find((x) => x.id === reminder.id)).toMatchObject({ vip: true, vipCall: true });

    setClock(at("2027-02-04")); // Thursday: 2 working days
    await runRemindersForVehicle(vehicle.id);
    expect(await reminderMessages(customer.id)).toHaveLength(0);
    setClock(at("2027-02-05")); // Friday: 3 working days
    await runRemindersForVehicle(vehicle.id);
    expect((await reminderMessages(customer.id)).map((m) => m.channel).sort()).toEqual(["email", "sms"]);
  });

  it("a VIP call with an outcome replaces the automatic message", async () => {
    const { customer, vehicle, reminder, kuba } = await oilChange({ vip: true });
    setClock(at("2027-02-02"));
    await runRemindersForVehicle(vehicle.id);
    setClock(at("2027-02-03"));
    await logContact(actorFor(kuba), { customerId: customer.id, reminderId: reminder.id, outcome: "booked", note: "Umówiony na 3.03" });
    setClock(at("2027-02-10"));
    await runRemindersForVehicle(vehicle.id);
    expect(await reminderMessages(customer.id)).toHaveLength(0);
    const [r] = await db.select().from(reminders).where(eq(reminders.id, reminder.id));
    expect(r.state).toBe("booked");
  });

  it("a job at 20:00 queues the sends for 9:00 next day", async () => {
    const { customer, vehicle } = await oilChange();
    setClock(at("2027-02-02", "20:00"));
    await runRemindersForVehicle(vehicle.id);
    const sent = await reminderMessages(customer.id);
    expect(sent).toHaveLength(2);
    for (const m of sent) expect(m.sendAfter?.toISOString()).toBe(warsawTime("2027-02-03", "09:00").toISOString());
  });

  it("a customer mileage update moves the projected due date (and the notice uses the mileage text)", async () => {
    const { customer, vehicle, reminder } = await oilChange();
    setClock(at("2026-06-12"));
    await customerUpdateMileage(actorFor(customer), vehicle.id, 60000); // 100 km/day
    await runRemindersForVehicle(vehicle.id);
    const [r] = await db.select().from(reminders).where(eq(reminders.id, reminder.id));
    expect(r.projectedDueDate).toBe("2026-08-01");
    setClock(at("2026-07-03")); // first notice when 64 000 km is projected
    await runRemindersForVehicle(vehicle.id);
    const [sms] = (await reminderMessages(customer.id)).filter((m) => m.channel === "sms");
    expect(sms.templateKey).toBe("reminder_by_mileage");
    expect(sms.bodyRendered).toMatch(/zbliża się do 65\s000 km, czas na: Olej silnikowy i filtr/);
  });

  it("bundles a car's reminders due within 30 days and caps one reminder message per customer per 7 days", async () => {
    const { customer, vehicle, kuba } = await oilChange();
    // A second car of the same customer, due the same week.
    setClock(at("2026-03-04"));
    const { vehicle: second } = await createVehicle(actorFor(kuba), customer.id, { make: "Mazda", model: "MX-5", origin: "eu", inspectionValidUntil: "2027-03-08" });
    // A brake-fluid check on the first car, due ten days after the oil.
    await db.insert(reminders).values({ vehicleId: vehicle.id, sourceType: "manual", title: "Płyn hamulcowy", dueDate: "2027-03-14" });
    setClock(at("2027-02-02"));
    await runRemindersForVehicle(vehicle.id);
    const sms = (await reminderMessages(customer.id)).filter((m) => m.channel === "sms");
    expect(sms).toHaveLength(1);
    expect(sms[0].bodyRendered).toContain("2 pozycje do sprawdzenia: Olej silnikowy i filtr, Płyn hamulcowy");

    setClock(at("2027-02-06"));
    await runRemindersForVehicle(second.id);
    const inspection = (await reminderMessages(customer.id)).filter((m) => m.templateKey === "reminder_inspection");
    expect(inspection.length).toBeGreaterThan(0);
    // 7 days after the first message (Tue 2 Feb, 10:00) → Tue 9 Feb, 10:00.
    for (const m of inspection) expect(m.sendAfter?.toISOString()).toBe(warsawTime("2027-02-09", "10:00").toISOString());
  });

  it("a snoozed reminder sends nothing until the snooze ends", async () => {
    const { customer, vehicle, reminder } = await oilChange();
    setClock(at("2027-01-30"));
    await snoozeReminder(actorFor(customer), reminder.id);
    setClock(at("2027-02-02"));
    await runRemindersForVehicle(vehicle.id);
    expect(await reminderMessages(customer.id)).toHaveLength(0);
    setClock(at("2027-03-01"));
    await runRemindersForVehicle(vehicle.id);
    const sent = await reminderMessages(customer.id);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((m) => m.channel === "email" || m.channel === "push" || m.channel === "sms")).toBe(true);
  });
});
