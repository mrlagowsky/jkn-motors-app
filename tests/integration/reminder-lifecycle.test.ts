import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, like, sql } from "drizzle-orm";
import { warsawTime } from "@/lib/calendar";
import { setClock } from "@/server/clock";
import { recordConsents } from "@/server/consents/service";
import { closeDb, db } from "@/server/db/client";
import {
  customerProfiles,
  customerRequests,
  jobRuns,
  messageTemplates,
  outboundMessages,
  recommendations,
  reminderNotifications,
  reminders,
} from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import { TEMPLATE_DEFAULTS } from "@/server/messaging/template-defaults";
import { decideQuote, sendQuote } from "@/server/quotes/service";
import { projectDay, projectionFrom, runDailyReminders, runRemindersForVehicle } from "@/server/reminders/engine";
import { createManualReminder } from "@/server/reminders/service";
import { callList } from "@/server/requests/queries";
import { closeRequest, confirmAppointment, createAppointmentRequest, dismissReminder, logContact, reportDoneElsewhere } from "@/server/requests/service";
import { getSettings } from "@/server/settings/service";
import { createVehicle, customerUpdateMileage, updateVehicle } from "@/server/vehicles/service";
import { addItem, addRecommendation, deleteItem, updateItem } from "@/server/visits/items";
import { changeStatus, checkIn, handOver, recordQualityCheck, recordScopeApproval, setIntakeChecklist } from "@/server/visits/service";
import { actorFor, createCustomerRow, createStaff, dbErrorOf, resetDb, seedCatalog } from "../helpers/db";

/** Lets a test play a live install whose SMS, e-mail and push providers are fake. */
const live = vi.hoisted(() => ({ providers: true }));
vi.mock("@/server/messaging/channels", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/server/messaging/channels")>();
  return { ...real, channelLive: (c: Parameters<typeof real.channelLive>[0]) => live.providers && real.channelLive(c) };
});

beforeEach(async () => {
  setClock(null);
  live.providers = true;
  await resetDb();
});
afterAll(async () => {
  setClock(null);
  await stopProducer();
  await closeDb();
});

const at = (day: string, time = "10:00") => () => warsawTime(day, time);

async function world(opts: { vip?: boolean; inspection?: string } = {}) {
  const action = await seedCatalog();
  const kuba = await createStaff({ email: "kuba@t.test", role: "admin", firstName: "Kuba" });
  const ewa = await createCustomerRow({ phone: "+48600900100", email: "ewa@t.test", firstName: "Ewa" });
  await recordConsents(db, ewa.id, { service_reminders: true }, { method: "app" }, { actorId: ewa.id });
  if (opts.vip) await db.update(customerProfiles).set({ vip: true }).where(eq(customerProfiles.userId, ewa.id));
  setClock(at("2024-01-10"));
  const { vehicle } = await createVehicle(actorFor(kuba), ewa.id, { make: "Porsche", model: "911", origin: "eu", inspectionValidUntil: opts.inspection ?? null });
  return { K: actorFor(kuba), ewa, vehicle, oil: action("Olej silnikowy i filtr"), action };
}
type World = Awaited<ReturnType<typeof world>>;

/** A paper card typed in: an oil change done that day at that mileage. */
async function pastOil(w: World, day: string, km: number) {
  const visit = await checkIn(w.K, w.vehicle.id, { backfill: { date: day }, mileage: { value: km, unit: "km" } });
  const item = await addItem(w.K, visit.id, { name: "Olej silnikowy i filtr", kind: "replaced", serviceActionId: w.oil.id, performedAt: day });
  return { visit, item };
}

/** Today's visit with an oil change; `agreed`: the customer approved the scope. */
async function oilVisit(w: World, km: number, agreed = true) {
  const visit = await checkIn(w.K, w.vehicle.id, { mileage: { value: km, unit: "km" } });
  const item = await addItem(w.K, visit.id, { name: "Olej silnikowy i filtr", kind: "replaced", serviceActionId: w.oil.id });
  if (agreed) await recordScopeApproval(w.K, visit.id, { method: "phone" });
  return { visit, item };
}

/** Through the workshop to the handover. */
async function deliver(w: World, visitId: string, km: number) {
  const { intake, quality } = await getSettings("checklists");
  await setIntakeChecklist(w.K, visitId, intake);
  await changeStatus(w.K, visitId, "in_progress");
  await changeStatus(w.K, visitId, "quality_check");
  await recordQualityCheck(w.K, visitId, { checked: quality });
  await handOver(w.K, visitId, { mileageOut: { value: km, unit: "km" }, partsShown: true });
}

const itemReminder = async (itemId: string) =>
  (await db.select().from(reminders).where(and(eq(reminders.sourceType, "item"), eq(reminders.sourceId, itemId))))[0];
const recReminder = async (recId: string) =>
  (await db.select().from(reminders).where(and(eq(reminders.sourceType, "recommendation"), eq(reminders.sourceId, recId))))[0];
const reminderById = async (id: string) => (await db.select().from(reminders).where(eq(reminders.id, id)))[0];
const recById = async (id: string) => (await db.select().from(recommendations).where(eq(recommendations.id, id)))[0];
const notesOf = (reminderId: string) => db.select().from(reminderNotifications).where(eq(reminderNotifications.reminderId, reminderId));
const reminderMessages = (userId: string) =>
  db.select().from(outboundMessages).where(and(eq(outboundMessages.userId, userId), like(outboundMessages.templateKey, "reminder\\_%")));
const OPEN = ["upcoming", "due_soon", "due", "overdue"];

describe("item reminders follow the record by date, not by typing order", () => {
  it("a paper card typed in after today's oil change never takes its reminder, even when edited later", async () => {
    const w = await world();
    setClock(at("2026-11-18"));
    const today = await oilVisit(w, 80000);
    const current = await itemReminder(today.item.id);
    expect(current).toMatchObject({ state: "upcoming", closedReason: null, dueDate: "2027-11-18", dueKm: 95000, cycle: 1 });

    // The 2024 paper card, typed in afterwards: older work, so no reminder of its own.
    const card = await pastOil(w, "2024-05-10", 50000);
    expect(await reminderById(current.id)).toMatchObject({ state: "upcoming", closedReason: null, cycle: 1 });
    expect(await itemReminder(card.item.id)).toBeUndefined();
    // A correction on the old card changes nothing.
    await updateItem(w.K, card.item.id, { name: "Olej silnikowy i filtr (karta)", kind: "replaced", labourNetGrosze: 9900 });
    expect(await reminderById(current.id)).toMatchObject({ state: "upcoming", closedReason: null, cycle: 1 });
    // Nothing "overdue" goes out for the old card.
    await runRemindersForVehicle(w.vehicle.id);
    expect(await reminderMessages(w.ewa.id)).toHaveLength(0);
  });

  it("a paper card saved with today's date and then corrected to its real date gives the reminder back to last week's visit", async () => {
    const w = await world();
    setClock(at("2026-11-10"));
    const real = await oilVisit(w, 80000);
    const r = await itemReminder(real.item.id);
    setClock(at("2026-11-18"));
    const visit = await checkIn(w.K, w.vehicle.id, { backfill: { date: "2023-05-10" } });
    const card = await addItem(w.K, visit.id, { name: "Olej silnikowy i filtr", kind: "replaced", serviceActionId: w.oil.id, performedAt: "2026-11-18", nextDueDate: "2027-11-18" });
    expect(await reminderById(r.id)).toMatchObject({ state: "done", closedReason: `superseded_by_item:${card.id}` });

    await updateItem(w.K, card.id, { name: "Olej silnikowy i filtr", kind: "replaced", performedAt: "2023-05-10", nextDueDate: "2024-05-10" });
    expect(await reminderById(r.id)).toMatchObject({ state: "upcoming", closedReason: null });
    expect(await itemReminder(card.id)).toMatchObject({ state: "done", closedReason: `superseded_by_item:${real.item.id}`, dueDate: "2024-05-10" });
  });

  it("a later visit supersedes an earlier one; correcting the earlier closed record doesn't flip them back", async () => {
    const w = await world();
    setClock(at("2026-01-15"));
    const january = await oilVisit(w, 60000);
    await deliver(w, january.visit.id, 60010);
    setClock(at("2026-11-10"));
    const november = await oilVisit(w, 70000);
    const a = await itemReminder(january.item.id);
    const b = await itemReminder(november.item.id);
    expect(a).toMatchObject({ state: "done", closedReason: `superseded_by_item:${november.item.id}` });
    expect(b).toMatchObject({ state: "upcoming", closedReason: null });

    await updateItem(w.K, january.item.id, { name: "Olej silnikowy i filtr", kind: "replaced", labourNetGrosze: 12300, editReason: "Korekta ceny" });
    expect(await reminderById(a.id)).toMatchObject({ state: "done", closedReason: `superseded_by_item:${november.item.id}` });
    expect(await reminderById(b.id)).toMatchObject({ state: "upcoming", closedReason: null, cycle: 1 });
  });

  it("a passed season keeps its own reminder: an older paper card doesn't reopen it, newer work covers it", async () => {
    const w = await world();
    const wash = w.action("Mycie podwozia po zimie"); // season 15.03–30.04
    const card = async (day: string) => {
      const visit = await checkIn(w.K, w.vehicle.id, { backfill: { date: day } });
      return addItem(w.K, visit.id, { name: wash.namePl, kind: "cleaned_protected", serviceActionId: wash.id, performedAt: day });
    };
    setClock(at("2026-04-02"));
    const spring = await card("2026-04-02");
    expect(await itemReminder(spring.id)).toMatchObject({ dueDate: "2027-03-15", state: "upcoming" });
    // The 2027 season passes without a visit: the engine starts next season's reminder.
    setClock(at("2027-05-03"));
    await runRemindersForVehicle(w.vehicle.id);
    expect(await itemReminder(spring.id)).toMatchObject({ state: "dismissed", closedReason: "season_passed" });
    const [season] = await db.select().from(reminders).where(and(eq(reminders.vehicleId, w.vehicle.id), eq(reminders.sourceType, "seasonal")));
    expect(season).toMatchObject({ dueDate: "2028-03-15", state: "upcoming" });

    // An October 2026 card typed in now: its season is gone too.
    const autumn = await card("2026-10-05");
    expect(await itemReminder(autumn.id)).toBeUndefined();
    expect(await reminderById(season.id)).toMatchObject({ state: "upcoming", closedReason: null });

    // Work done after the season started covers it.
    setClock(at("2028-03-20"));
    const visit = await checkIn(w.K, w.vehicle.id, { mileage: { value: 70000, unit: "km" } });
    const fresh = await addItem(w.K, visit.id, { name: wash.namePl, kind: "cleaned_protected", serviceActionId: wash.id });
    await recordScopeApproval(w.K, visit.id, { method: "in_person" });
    expect(await reminderById(season.id)).toMatchObject({ state: "done", closedReason: `superseded_by_item:${fresh.id}` });
    expect(await itemReminder(fresh.id)).toMatchObject({ state: "upcoming", dueDate: "2029-03-15" });
  });

  it("an edit keeps a dismissed reminder dismissed; a new due date starts a new cycle", async () => {
    const w = await world();
    setClock(at("2026-11-18"));
    const { item } = await oilVisit(w, 80000);
    const r = await itemReminder(item.id);
    await dismissReminder(w.K, r.id, "Klient sprzedaje auto");
    await updateItem(w.K, item.id, { name: "Olej silnikowy i filtr", kind: "replaced", labourNetGrosze: 15000 });
    expect(await reminderById(r.id)).toMatchObject({ state: "dismissed", closedReason: "Klient sprzedaje auto", cycle: 1 });
    await updateItem(w.K, item.id, { name: "Olej silnikowy i filtr", kind: "replaced", nextDueDate: "2027-06-01" });
    expect(await reminderById(r.id)).toMatchObject({ state: "upcoming", closedReason: null, cycle: 2, dueDate: "2027-06-01" });
  });
});

describe("only agreed work moves reminders", () => {
  /** An overdue oil change (from a 2025 card) and an open recommendation; today the car is in with both proposed. */
  async function inForBoth() {
    const w = await world();
    setClock(at("2025-06-02"));
    const old = await pastOil(w, "2025-06-02", 50000);
    const rec = await addRecommendation(w.K, w.vehicle.id, null, { title: "Klocki hamulcowe tył", severity: "soon", dueDate: "2026-12-01" });
    setClock(at("2026-11-18"));
    const overdue = await itemReminder(old.item.id);
    const visit = await checkIn(w.K, w.vehicle.id, { mileage: { value: 64000, unit: "km" } });
    // Priced: a quote with no amount at all can't be sent (F4, quote_no_price).
    const oil = await addItem(w.K, visit.id, { name: "Olej silnikowy i filtr", kind: "replaced", serviceActionId: w.oil.id, labourNetGrosze: 10000 });
    const brakes = await addItem(w.K, visit.id, { name: "Klocki hamulcowe tył", kind: "replaced", resolvesRecommendationId: rec.id });
    return { w, overdue, rec, visit, oil, brakes };
  }

  it("proposed work leaves the overdue reminder open and only schedules the recommendation; a cancelled visit leaves both as they were", async () => {
    const { w, overdue, rec, visit, oil } = await inForBoth();
    expect(OPEN).toContain((await reminderById(overdue.id)).state);
    expect(await itemReminder(oil.id)).toBeUndefined();
    expect(await recById(rec.id)).toMatchObject({ status: "scheduled" });
    expect(OPEN).toContain((await recReminder(rec.id)).state);

    await changeStatus(w.K, visit.id, "cancelled", { comment: "Klient zrezygnował" });
    expect(await reminderById(overdue.id)).toMatchObject({ closedReason: null });
    expect(OPEN).toContain((await reminderById(overdue.id)).state);
    expect(await itemReminder(oil.id)).toBeUndefined();
    expect(await recById(rec.id)).toMatchObject({ status: "open", resolvedByItemId: null });
    expect(OPEN).toContain((await recReminder(rec.id)).state);
  });

  it("approving the scope closes the old reminder and resolves the recommendation; cancelling the visit opens them again", async () => {
    const { w, overdue, rec, visit, oil, brakes } = await inForBoth();
    await recordScopeApproval(w.K, visit.id, { method: "phone" });
    expect(await reminderById(overdue.id)).toMatchObject({ state: "done", closedReason: `superseded_by_item:${oil.id}` });
    const fresh = await itemReminder(oil.id);
    expect(fresh).toMatchObject({ state: "upcoming", dueDate: "2027-11-18" });
    expect(await recById(rec.id)).toMatchObject({ status: "done", resolvedByItemId: brakes.id });
    expect(await recReminder(rec.id)).toMatchObject({ state: "done", closedReason: "source_resolved" });

    await changeStatus(w.K, visit.id, "cancelled", { comment: "Klient zrezygnował" });
    expect(await reminderById(overdue.id)).toMatchObject({ state: "upcoming", closedReason: null });
    expect(await reminderById(fresh.id)).toMatchObject({ state: "dismissed", closedReason: "source_removed" });
    expect(await recById(rec.id)).toMatchObject({ status: "open", resolvedByItemId: null });
    expect(await recReminder(rec.id)).toMatchObject({ state: "upcoming", closedReason: null });
  });

  it("accepting the initial quote in the app starts its items' reminders", async () => {
    const { w, overdue, visit, oil } = await inForBoth();
    await setIntakeChecklist(w.K, visit.id, (await getSettings("checklists")).intake);
    const quote = await sendQuote(w.K, visit.id, { type: "initial" });
    expect(await itemReminder(oil.id)).toBeUndefined();
    await decideQuote(actorFor(w.ewa), quote.id, { accept: true });
    expect(await itemReminder(oil.id)).toMatchObject({ state: "upcoming" });
    expect(await reminderById(overdue.id)).toMatchObject({ state: "done", closedReason: `superseded_by_item:${oil.id}` });
  });

  it("deleting the newer item opens the reminder it superseded again, with its engine log kept", async () => {
    const w = await world();
    setClock(at("2025-06-02"));
    const old = await pastOil(w, "2025-06-02", 50000);
    const r = await itemReminder(old.item.id);
    setClock(at("2026-05-04")); // the first notice, 30 days before 2 June 2026
    await runRemindersForVehicle(w.vehicle.id);
    expect(await notesOf(r.id)).toHaveLength(1);

    setClock(at("2026-11-18"));
    const { item } = await oilVisit(w, 64000);
    expect(await reminderById(r.id)).toMatchObject({ state: "done", closedReason: `superseded_by_item:${item.id}` });
    await deleteItem(w.K, item.id);
    expect(await reminderById(r.id)).toMatchObject({ state: "upcoming", closedReason: null });
    expect(await itemReminder(item.id)).toMatchObject({ state: "dismissed", closedReason: "source_removed" });
    expect(await notesOf(r.id)).toHaveLength(1);
  });

  it("a reminder with an engine log can't be deleted by accident (closed, never deleted)", async () => {
    const w = await world();
    setClock(at("2027-01-04"));
    const r = await createManualReminder(w.K, { vehicleId: w.vehicle.id, title: "Płyn hamulcowy", dueDate: "2027-01-20", dueKm: null });
    await runRemindersForVehicle(w.vehicle.id);
    expect(await notesOf(r.id)).toHaveLength(1);
    expect(await dbErrorOf(db.delete(reminders).where(eq(reminders.id, r.id)))).toMatch(/reminder_notifications_reminder_id_reminders_id_fk/);
  });
});

describe("a renewed due date starts a new cycle of notices", () => {
  it("after 'To już zrobione' and a new inspection date, next year's notices go out again", async () => {
    const w = await world({ inspection: "2027-03-08" });
    const [insp] = await db.select().from(reminders).where(and(eq(reminders.vehicleId, w.vehicle.id), eq(reminders.sourceType, "inspection")));
    setClock(at("2027-02-08"));
    await runRemindersForVehicle(w.vehicle.id);
    const firstYear = (await reminderMessages(w.ewa.id)).filter((m) => m.templateKey === "reminder_inspection");
    expect(firstYear.length).toBeGreaterThan(0);
    await reportDoneElsewhere(actorFor(w.ewa), insp.id, "Badanie zrobione na stacji");

    // Staff enter the new date first, then close the customer's request.
    setClock(at("2027-02-10"));
    await updateVehicle(w.K, w.vehicle.id, { make: "Porsche", model: "911", origin: "eu", inspectionValidUntil: "2028-03-08" });
    expect(await reminderById(insp.id)).toMatchObject({ cycle: 2, state: "upcoming", closedReason: null, customerReportedDoneAt: null, dueDate: "2028-03-08" });
    const [request] = await db.select().from(customerRequests).where(eq(customerRequests.type, "done_elsewhere"));
    await closeRequest(w.K, request.id, "Nowa data badania wpisana");
    expect(await reminderById(insp.id)).toMatchObject({ state: "upcoming", cycle: 2 });

    setClock(at("2028-02-08"));
    await runRemindersForVehicle(w.vehicle.id);
    const all = (await reminderMessages(w.ewa.id)).filter((m) => m.templateKey === "reminder_inspection");
    expect(all.length).toBe(firstYear.length * 2);
    const firsts = (await notesOf(insp.id)).filter((n) => n.step === "first" && n.decision === "sent");
    expect(firsts.map((n) => n.cycle).sort()).toEqual([1, 2]);
  });

  it("a VIP's renewed inspection is on the call list again: only this cycle's decisions count", async () => {
    const w = await world({ vip: true, inspection: "2027-03-08" });
    const [insp] = await db.select().from(reminders).where(and(eq(reminders.vehicleId, w.vehicle.id), eq(reminders.sourceType, "inspection")));
    const row = async () => (await callList(w.K)).find((x) => x.id === insp.id);
    setClock(at("2027-02-08")); // Monday
    await runRemindersForVehicle(w.vehicle.id);
    expect(await row()).toMatchObject({ vipCall: true });
    setClock(at("2027-02-11")); // three working days later the automatic message goes
    await runRemindersForVehicle(w.vehicle.id);
    expect(await row()).toBeUndefined();

    setClock(at("2027-02-15"));
    await updateVehicle(w.K, w.vehicle.id, { make: "Porsche", model: "911", origin: "eu", inspectionValidUntil: "2028-03-08" });
    setClock(at("2028-02-08"));
    await runRemindersForVehicle(w.vehicle.id);
    expect(await row()).toMatchObject({ vipCall: true, state: "due_soon" });
  });
});

describe("booked reminders end", () => {
  /** A tyre reminder the customer asked to book from; staff confirm 12 January 09:00 (online booking off). */
  async function bookedByRequest() {
    const w = await world();
    setClock(at("2027-01-04"));
    const r = await createManualReminder(w.K, { vehicleId: w.vehicle.id, title: "Wymiana opon na letnie", dueDate: "2027-02-20", dueKm: null });
    const request = await createAppointmentRequest(actorFor(w.ewa), { vehicleId: w.vehicle.id, what: "Opony", reminderId: r.id, slots: [{ date: "2027-01-12", time: "09:00" }] });
    await confirmAppointment(w.K, request.id, { day: "2027-01-12", time: "09:00" });
    expect(await reminderById(r.id)).toMatchObject({ state: "booked", closedReason: `request:${request.id}` });
    return { w, r, request };
  }

  it("a reminder booked on a confirmed request is done when the visit is handed over", async () => {
    const { w, r } = await bookedByRequest();
    setClock(at("2027-01-12", "09:05"));
    const visit = await checkIn(w.K, w.vehicle.id, { mileage: { value: 61000, unit: "km" } });
    await addItem(w.K, visit.id, { name: "Wymiana opon", kind: "replaced" });
    await recordScopeApproval(w.K, visit.id, { method: "in_person" });
    await deliver(w, visit.id, 61005);
    expect(await reminderById(r.id)).toMatchObject({ state: "done", closedReason: `visit:${visit.id}` });
  });

  it("a confirmed date the car never came for opens the reminder again a few days later", async () => {
    const { r } = await bookedByRequest();
    setClock(at("2027-01-14"));
    await runDailyReminders();
    expect((await reminderById(r.id)).state).toBe("booked");
    setClock(at("2027-01-16"));
    const stats = await runDailyReminders();
    expect(stats.released).toBe(1);
    expect(await reminderById(r.id)).toMatchObject({ state: "upcoming", closedReason: null });
  });

  it("a phone booking the car never came for opens again after 30 days, and the run picks it up", async () => {
    const w = await world();
    setClock(at("2027-01-04"));
    const r = await createManualReminder(w.K, { vehicleId: w.vehicle.id, title: "Płyn hamulcowy", dueDate: "2027-01-20", dueKm: null });
    await logContact(w.K, { customerId: w.ewa.id, reminderId: r.id, outcome: "booked", note: "Przyjedzie w przyszłym tygodniu" });
    expect(await reminderById(r.id)).toMatchObject({ state: "booked", closedReason: "contact:booked" });
    setClock(at("2027-01-25"));
    expect((await runDailyReminders()).released).toBe(0);
    setClock(at("2027-02-04"));
    expect((await runDailyReminders()).released).toBe(1);
    expect(await reminderById(r.id)).toMatchObject({ state: "overdue", closedReason: null });
  });

  it("newer work closes a booked reminder too", async () => {
    const w = await world();
    setClock(at("2025-06-02"));
    const old = await pastOil(w, "2025-06-02", 50000);
    const r = await itemReminder(old.item.id);
    setClock(at("2026-11-02"));
    await logContact(w.K, { customerId: w.ewa.id, reminderId: r.id, outcome: "booked" });
    setClock(at("2026-11-18"));
    const { item } = await oilVisit(w, 64000);
    expect(await reminderById(r.id)).toMatchObject({ state: "done", closedReason: `superseded_by_item:${item.id}` });
  });
});

describe("the daily run", () => {
  it("can't project the mileage of a car that barely moves: the date counts instead", () => {
    const p = projectionFrom(
      [
        { valueKm: 50000, readAt: warsawTime("2025-11-18", "10:00") },
        { valueKm: 50001, readAt: warsawTime("2026-11-18", "10:00") },
      ],
      "2026-11-18",
      15000,
    );
    expect(p.measured).toBe(true);
    expect(projectDay(65000, p)).toBeNull();
    expect(projectDay(50001, p)).toBe("2026-11-18");
  });

  it("a car that barely moves, or one that fails, doesn't stop the others", async () => {
    const w = await world();
    // Renovation: one kilometre in a year; the reminder is due by date in two weeks or at 65 000 km.
    setClock(at("2025-11-18"));
    await customerUpdateMileage(actorFor(w.ewa), w.vehicle.id, 50000);
    setClock(at("2026-11-18"));
    await customerUpdateMileage(actorFor(w.ewa), w.vehicle.id, 50001);
    await createManualReminder(w.K, { vehicleId: w.vehicle.id, title: "Olej po zimie", dueDate: "2026-12-01", dueKm: 65000 });
    // Another customer's car whose processing fails.
    const ola = await createCustomerRow({ phone: "+48600900200", email: "ola@t.test", firstName: "Ola" });
    await recordConsents(db, ola.id, { service_reminders: true }, { method: "app" }, { actorId: ola.id });
    const { vehicle: broken } = await createVehicle(w.K, ola.id, { make: "Ford", model: "Mustang", origin: "usa" });
    await createManualReminder(w.K, { vehicleId: broken.id, title: "Boom", dueDate: "2026-12-01", dueKm: null });

    await db.execute(sql.raw(`CREATE OR REPLACE FUNCTION test_reminder_boom() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$ LANGUAGE plpgsql`));
    await db.execute(sql.raw(`CREATE TRIGGER test_reminder_boom BEFORE UPDATE ON reminders FOR EACH ROW WHEN (NEW.title = 'Boom') EXECUTE FUNCTION test_reminder_boom()`));
    try {
      const stats = await runDailyReminders();
      expect(stats).toMatchObject({ vehicles: 1, errors: 1 });
    } finally {
      await db.execute(sql.raw(`DROP TRIGGER IF EXISTS test_reminder_boom ON reminders`));
      await db.execute(sql.raw(`DROP FUNCTION IF EXISTS test_reminder_boom()`));
    }
    const sent = await reminderMessages(w.ewa.id);
    expect(sent.find((m) => m.channel === "sms")?.templateKey).toBe("reminder_by_date");
    expect(await reminderMessages(ola.id)).toHaveLength(0);
    const [run] = await db.select().from(jobRuns).where(eq(jobRuns.name, "reminders.daily"));
    expect(run.finishedAt).not.toBeNull();
    expect(run.error).toMatch(/1 car\(s\) failed/);
  });
});

describe("messages that can't go out", () => {
  async function dueSoon() {
    const w = await world();
    setClock(at("2027-01-04"));
    const r = await createManualReminder(w.K, { vehicleId: w.vehicle.id, title: "Płyn hamulcowy", dueDate: "2027-01-20", dueKm: null });
    return { w, r };
  }
  async function switchOff(key: string, channel: "sms" | "email") {
    const d = TEMPLATE_DEFAULTS.find((t) => t.key === key && t.channel === channel)!;
    await db.insert(messageTemplates).values({ key: d.key, channel: d.channel, kind: d.kind, labelPl: d.labelPl, subject: d.subject ?? null, bodyPl: d.bodyPl, active: false });
  }

  it("a switched-off template records the step as skipped (template_off), not sent", async () => {
    const { w, r } = await dueSoon();
    await switchOff("reminder_by_date", "sms");
    await switchOff("reminder_by_date", "email");
    await runRemindersForVehicle(w.vehicle.id);
    expect(await reminderMessages(w.ewa.id)).toHaveLength(0);
    expect((await notesOf(r.id)).find((n) => n.step === "first")).toMatchObject({ decision: "skipped", reason: "template_off" });
  });

  it("with only the SMS template off the e-mail still goes, as the inbox copy", async () => {
    const { w, r } = await dueSoon();
    await switchOff("reminder_by_date", "sms");
    await runRemindersForVehicle(w.vehicle.id);
    const sent = await reminderMessages(w.ewa.id);
    expect(sent.map((m) => [m.channel, m.inInbox])).toEqual([["email", true]]);
    expect((await notesOf(r.id)).find((n) => n.step === "first")).toMatchObject({ decision: "sent", outboundMessageIds: [sent[0].id] });
  });

  it("on a live install without real providers nothing counts as sent: the customer is on the call list", async () => {
    const { w, r } = await dueSoon();
    live.providers = false;
    await runRemindersForVehicle(w.vehicle.id);
    expect(await reminderMessages(w.ewa.id)).toHaveLength(0);
    expect((await notesOf(r.id)).find((n) => n.step === "first")).toMatchObject({ decision: "skipped", reason: "no_channel" });
    expect((await callList(w.K)).find((x) => x.id === r.id)).toMatchObject({ skippedReason: "no_channel" });
  });
});
