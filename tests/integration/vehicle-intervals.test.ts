import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { warsawTime } from "@/lib/calendar";
import { setClock } from "@/server/clock";
import { closeDb, db } from "@/server/db/client";
import { auditLog, reminders, serviceItems, vehicleServiceIntervals } from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import { clearVehicleInterval, listVehicleIntervals, setVehicleInterval } from "@/server/vehicles/intervals";
import { createVehicle } from "@/server/vehicles/service";
import { addItem, updateItem } from "@/server/visits/items";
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

/** A Porsche with an oil change on 4 March 2026 at 50 000 km (catalogue: 12 months or 15 000 km). */
async function world() {
  const action = await seedCatalog();
  const kuba = await createStaff({ email: "kuba@t.test", role: "admin", firstName: "Kuba" });
  const office = await createStaff({ email: "biuro@t.test", firstName: "Ala", capabilities: ["customers.create"] });
  const mechanic = await createStaff({ email: "bartek@t.test", firstName: "Bartek", capabilities: ["records.close"] });
  const ewa = await createCustomerRow({ phone: "+48600900100", email: "ewa@t.test", firstName: "Ewa" });
  setClock(at("2026-03-04"));
  const K = actorFor(kuba);
  const { vehicle } = await createVehicle(K, ewa.id, { make: "Porsche", model: "911", origin: "eu" });
  const oil = action("Olej silnikowy i filtr");
  return { action, kuba, K, office: actorFor(office), mechanic: actorFor(mechanic), ewa, vehicle, oil };
}

async function oilVisit(w: Awaited<ReturnType<typeof world>>, km: number, input: { nextDueKm?: number | null; nextDueDate?: string | null } = {}) {
  const visit = await checkIn(w.K, w.vehicle.id, { mileage: { value: km, unit: "km" } });
  const item = await addItem(w.K, visit.id, { name: "Olej silnikowy i filtr", kind: "replaced", serviceActionId: w.oil.id, ...input });
  await recordScopeApproval(w.K, visit.id, { method: "phone" });
  return { visit, item };
}

const itemById = async (id: string) => (await db.select().from(serviceItems).where(eq(serviceItems.id, id)))[0];
const reminderOf = async (itemId: string) =>
  (await db.select().from(reminders).where(and(eq(reminders.sourceType, "item"), eq(reminders.sourceId, itemId))))[0];

describe("per-car service intervals (F7)", () => {
  it("a per-car interval is used when an item is added without a typed due", async () => {
    const w = await world();
    await setVehicleInterval(w.K, { vehicleId: w.vehicle.id, serviceActionId: w.oil.id, intervalKm: 10000, intervalMonths: 12, applyToCurrent: true });
    const { item } = await oilVisit(w, 50000);
    expect(item).toMatchObject({ nextDueKm: 60000, nextDueDate: "2027-03-04" });
    expect(await reminderOf(item.id)).toMatchObject({ dueKm: 60000, dueDate: "2027-03-04", state: "upcoming" });
  });

  it("'Przelicz bieżący termin' moves the newest agreed item's derived due, starts a new reminder cycle and keeps it upcoming", async () => {
    const w = await world();
    const { item } = await oilVisit(w, 50000);
    const before = await reminderOf(item.id);
    expect(before).toMatchObject({ dueKm: 65000, dueDate: "2027-03-04", cycle: 1 });

    setClock(at("2026-05-10"));
    const res = await setVehicleInterval(w.office, {
      vehicleId: w.vehicle.id,
      serviceActionId: w.oil.id,
      intervalKm: 10000,
      intervalMonths: 24,
      note: "Zalecenie Porsche",
      applyToCurrent: true,
    });
    expect(res.recompute).toEqual({ applied: true, manual: false, booked: false });
    expect(await itemById(item.id)).toMatchObject({ nextDueKm: 60000, nextDueDate: "2028-03-04" });
    expect(await reminderOf(item.id)).toMatchObject({ dueKm: 60000, dueDate: "2028-03-04", cycle: 2, state: "upcoming" });

    const audits = await db.select().from(auditLog).where(eq(auditLog.entityId, w.vehicle.id));
    expect(audits.find((a) => a.action === "service_interval")).toMatchObject({
      actorId: w.office.user.id,
      before: null,
      after: { serviceActionId: w.oil.id, intervalKm: 10000, intervalMonths: 24, note: "Zalecenie Porsche" },
    });
    const [itemAudit] = await db.select().from(auditLog).where(and(eq(auditLog.entityId, item.id), eq(auditLog.reason, "vehicle_interval")));
    expect(itemAudit).toMatchObject({
      entity: "service_item",
      action: "update",
      before: { nextDueKm: 65000, nextDueDate: "2027-03-04" },
      after: { nextDueKm: 60000, nextDueDate: "2028-03-04" },
    });

    const { rows, canEdit } = await listVehicleIntervals(w.office, w.vehicle.id);
    expect(canEdit).toBe(true);
    expect(rows[0]).toMatchObject({
      action: { id: w.oil.id },
      catalog: { intervalKm: 15000, intervalMonths: 12 },
      vehicle: { intervalKm: 10000, intervalMonths: 24, note: "Zalecenie Porsche" },
      effective: { intervalKm: 10000, intervalMonths: 24, source: "vehicle" },
      current: { itemId: item.id, nextDueKm: 60000, nextDueDate: "2028-03-04", booked: false },
    });
    // Seasonal actions and the inspection have no interval to set.
    const names = rows.map((r) => r.action.namePl);
    expect(names).not.toContain("Mycie podwozia po zimie");
    expect(names).not.toContain("Badanie techniczne");
    expect(names).toContain("Rozrząd (pasek/łańcuch)");
  });

  it("a due typed by hand stays (manual), the other measure still moves; without 'Przelicz' nothing moves", async () => {
    const w = await world();
    const { item } = await oilVisit(w, 50000, { nextDueKm: 62000 });
    expect(item).toMatchObject({ nextDueKm: 62000, nextDueDate: "2027-03-04" });
    const res = await setVehicleInterval(w.K, { vehicleId: w.vehicle.id, serviceActionId: w.oil.id, intervalKm: 10000, intervalMonths: 6, applyToCurrent: true });
    expect(res.recompute).toEqual({ applied: true, manual: true, booked: false });
    expect(await itemById(item.id)).toMatchObject({ nextDueKm: 62000, nextDueDate: "2026-09-04" });

    const res2 = await setVehicleInterval(w.K, { vehicleId: w.vehicle.id, serviceActionId: w.oil.id, intervalKm: 20000, intervalMonths: 18, applyToCurrent: false });
    expect(res2.recompute).toBeNull();
    expect(await itemById(item.id)).toMatchObject({ nextDueKm: 62000, nextDueDate: "2026-09-04" });
  });

  it("older superseded items are untouched; only the newest agreed work moves", async () => {
    const w = await world();
    const old = await checkIn(w.K, w.vehicle.id, { backfill: { date: "2025-03-01" }, mileage: { value: 35000, unit: "km" } });
    const oldItem = await addItem(w.K, old.id, { name: "Olej silnikowy i filtr", kind: "replaced", serviceActionId: w.oil.id, performedAt: "2025-03-01" });
    const { item } = await oilVisit(w, 50000);
    await setVehicleInterval(w.K, { vehicleId: w.vehicle.id, serviceActionId: w.oil.id, intervalKm: 10000, intervalMonths: 12, applyToCurrent: true });
    expect(await itemById(oldItem.id)).toMatchObject({ nextDueKm: 50000, nextDueDate: "2026-03-01" });
    expect(await itemById(item.id)).toMatchObject({ nextDueKm: 60000 });
    expect(await reminderOf(oldItem.id)).toMatchObject({ state: "done" });
  });

  it("a booked reminder is not reopened: nothing changes on the item", async () => {
    const w = await world();
    const { item } = await oilVisit(w, 50000);
    const r = await reminderOf(item.id);
    await db.update(reminders).set({ state: "booked", closedReason: "contact:booked" }).where(eq(reminders.id, r.id));
    const res = await setVehicleInterval(w.K, { vehicleId: w.vehicle.id, serviceActionId: w.oil.id, intervalKm: 10000, intervalMonths: 12, applyToCurrent: true });
    expect(res.recompute).toEqual({ applied: false, manual: false, booked: true });
    expect(await itemById(item.id)).toMatchObject({ nextDueKm: 65000 });
    expect(await reminderOf(item.id)).toMatchObject({ state: "booked", cycle: 1 });
    // The interval itself is saved.
    expect(await db.select().from(vehicleServiceIntervals)).toHaveLength(1);
  });

  it("'Przywróć z katalogu' goes back to the catalogue values", async () => {
    const w = await world();
    const { item } = await oilVisit(w, 50000);
    await setVehicleInterval(w.K, { vehicleId: w.vehicle.id, serviceActionId: w.oil.id, intervalKm: 10000, intervalMonths: null, applyToCurrent: true });
    // km only for this car: no date due.
    expect(await itemById(item.id)).toMatchObject({ nextDueKm: 60000, nextDueDate: null });
    const res = await clearVehicleInterval(w.office, { vehicleId: w.vehicle.id, serviceActionId: w.oil.id, applyToCurrent: true });
    expect(res.recompute).toMatchObject({ applied: true });
    expect(await itemById(item.id)).toMatchObject({ nextDueKm: 65000, nextDueDate: "2027-03-04" });
    expect(await db.select().from(vehicleServiceIntervals)).toHaveLength(0);
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.entityId, w.vehicle.id), eq(auditLog.action, "service_interval")));
    expect(audits).toHaveLength(2);
    expect(audits.find((a) => a.after === null)).toMatchObject({ reason: "catalog", before: { intervalKm: 10000, intervalMonths: null } });
    // A second reset has nothing to do.
    expect((await clearVehicleInterval(w.K, { vehicleId: w.vehicle.id, serviceActionId: w.oil.id, applyToCurrent: true })).recompute).toBeNull();
  });

  it("who may change it, and what is rejected (nothing is written)", async () => {
    const w = await world();
    const { item } = await oilVisit(w, 50000);
    const base = { vehicleId: w.vehicle.id, serviceActionId: w.oil.id, applyToCurrent: true };
    // The workshop view reads, but doesn't change intervals; customers get nothing.
    expect((await listVehicleIntervals(w.mechanic, w.vehicle.id)).canEdit).toBe(false);
    await expect(setVehicleInterval(w.mechanic, { ...base, intervalKm: 10000, intervalMonths: 12 })).rejects.toMatchObject({ code: "forbidden" });
    await expect(clearVehicleInterval(w.mechanic, base)).rejects.toMatchObject({ code: "forbidden" });
    await expect(setVehicleInterval(actorFor(w.ewa), { ...base, intervalKm: 10000, intervalMonths: 12 })).rejects.toMatchObject({ code: "forbidden" });
    await expect(listVehicleIntervals(actorFor(w.ewa), w.vehicle.id)).rejects.toMatchObject({ code: "forbidden" });

    await expect(setVehicleInterval(w.K, { ...base, intervalKm: null, intervalMonths: null })).rejects.toMatchObject({
      code: "validation",
      details: { issues: [{ field: "intervalKm", code: "interval_required" }] },
    });
    await expect(setVehicleInterval(w.K, { ...base, intervalKm: 0, intervalMonths: 12 })).rejects.toMatchObject({ code: "validation" });
    await expect(setVehicleInterval(w.K, { ...base, intervalKm: 1_000_001, intervalMonths: null })).rejects.toMatchObject({ code: "validation" });
    await expect(setVehicleInterval(w.K, { ...base, intervalKm: null, intervalMonths: 241 })).rejects.toMatchObject({ code: "validation" });
    await expect(setVehicleInterval(w.K, { ...base, intervalKm: 1.5, intervalMonths: null })).rejects.toMatchObject({ code: "validation" });
    const wash = w.action("Mycie podwozia po zimie");
    await expect(setVehicleInterval(w.K, { ...base, serviceActionId: wash.id, intervalKm: null, intervalMonths: 12 })).rejects.toMatchObject({ code: "interval_seasonal" });
    const inspection = w.action("Badanie techniczne");
    await expect(setVehicleInterval(w.K, { ...base, serviceActionId: inspection.id, intervalKm: null, intervalMonths: 24 })).rejects.toMatchObject({ code: "not_found" });
    await expect(setVehicleInterval(w.K, { ...base, vehicleId: "00000000-0000-0000-0000-000000000000", intervalKm: 1000, intervalMonths: null })).rejects.toMatchObject({ code: "not_found" });

    expect(await db.select().from(vehicleServiceIntervals)).toHaveLength(0);
    expect(await db.select().from(auditLog).where(eq(auditLog.action, "service_interval"))).toHaveLength(0);
    expect(await itemById(item.id)).toMatchObject({ nextDueKm: 65000, nextDueDate: "2027-03-04" });
  });

  it("an item edited later keeps the per-car interval as a starting point only (no silent rewrites)", async () => {
    const w = await world();
    const { item } = await oilVisit(w, 50000);
    await setVehicleInterval(w.K, { vehicleId: w.vehicle.id, serviceActionId: w.oil.id, intervalKm: 10000, intervalMonths: 12, applyToCurrent: true });
    // Staff type their own due afterwards: a later interval change leaves it.
    await updateItem(w.K, item.id, { name: "Olej silnikowy i filtr", kind: "replaced", nextDueKm: 58000 });
    const res = await setVehicleInterval(w.K, { vehicleId: w.vehicle.id, serviceActionId: w.oil.id, intervalKm: 7000, intervalMonths: 12, applyToCurrent: true });
    expect(res.recompute).toEqual({ applied: false, manual: true, booked: false });
    expect(await itemById(item.id)).toMatchObject({ nextDueKm: 58000 });
  });
});
