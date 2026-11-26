import { and, eq, inArray, or } from "drizzle-orm";
import { nextDueFor, type IntervalSource, type VehicleInterval } from "@/lib/intervals";
import { recordAudit, type AuditContext } from "../audit/log";
import { assertCapability, assertStaff, auditContext, type Actor } from "../authz/actor";
import { hasCapability } from "../authz/capabilities";
import { now } from "../clock";
import { db, type DbOrTx, type Tx } from "../db/client";
import { reminders, serviceActions, serviceItems, vehicles, vehicleServiceIntervals } from "../db/schema";
import { DomainError, validationError, type FieldIssue } from "../errors";
import { latestAgreedItem, syncItemReminders } from "../reminders/lifecycle";

/**
 * Per-car service intervals (owner feedback 26.11.2026, F7): a row replaces
 * the catalogue's "co X km / co Y miesięcy" of one action for one car (a
 * Porsche every 10 000 km, a long-life VW every 30 000 km / 24 months). An
 * empty measure means "not by that measure" for this car; no row = the
 * catalogue. Seasonal actions and the inspection reminder have no interval.
 *
 * Changing an interval can move the current due of the newest agreed item for
 * that action ("Przelicz bieżący termin"): only values that still equal what
 * the old interval gave (not typed by hand), never for a booked reminder.
 * That touches items of closed visits too — only their due fields, audited
 * with reason "vehicle_interval" — so it deliberately skips the edit-reason
 * rules of closed visits (it never changes the record of the work).
 *
 * Office staff and admins edit intervals (capability customers.create); the
 * workshop view only reads them.
 */

export const INTERVAL_KM_MAX = 1_000_000;
export const INTERVAL_MONTHS_MAX = 240;
const NOTE_MAX = 500;

type Action = typeof serviceActions.$inferSelect;
type Interval = { intervalKm: number | null; intervalMonths: number | null };

/** Actions whose due date comes from an interval (not a season, not the inspection date). */
const intervalAction = (a: Action) => !a.seasonStart && a.reminderTemplateKey !== "reminder_inspection";

export function canEditVehicleIntervals(user: Actor["user"]) {
  return hasCapability(user, "customers.create");
}

function assertCanEdit(actor: Actor) {
  assertStaff(actor);
  assertCapability(actor, "customers.create");
}

export type CurrentDue = {
  itemId: string;
  performedDay: string;
  nextDueDate: string | null;
  nextDueKm: number | null;
  /** Its reminder is booked: a change of interval leaves it alone. */
  booked: boolean;
};

export type VehicleIntervalRow = {
  action: { id: string; namePl: string; active: boolean };
  catalog: Interval;
  /** This car's own row, if any. */
  vehicle: VehicleInterval | null;
  effective: Interval & { source: IntervalSource };
  /** The newest agreed item for this action and what it is due at. */
  current: CurrentDue | null;
};

const byOilFirst = (a: VehicleIntervalRow, b: VehicleIntervalRow) => {
  const oil = (r: VehicleIntervalRow) => (/^olej silnikowy/i.test(r.action.namePl) ? 0 : 1);
  const none = (r: VehicleIntervalRow) => (r.effective.intervalKm == null && r.effective.intervalMonths == null ? 1 : 0);
  return oil(a) - oil(b) || none(a) - none(b) || a.action.namePl.localeCompare(b.action.namePl, "pl");
};

async function currentDue(conn: DbOrTx, vehicleId: string, actionId: string): Promise<CurrentDue | null> {
  const latest = await latestAgreedItem(conn, vehicleId, actionId);
  if (!latest) return null;
  const [booked] = await conn
    .select({ id: reminders.id })
    .from(reminders)
    .where(and(eq(reminders.sourceType, "item"), eq(reminders.sourceId, latest.item.id), eq(reminders.state, "booked")))
    .limit(1);
  return {
    itemId: latest.item.id,
    performedDay: latest.performedDay,
    nextDueDate: latest.item.nextDueDate,
    nextDueKm: latest.item.nextDueKm,
    booked: !!booked,
  };
}

/**
 * The car's interval card: every active interval action (oil first, then the
 * ones with an interval, then those without), plus inactive ones that still
 * have a row for this car, with the catalogue and per-car values and the
 * current due. Any staff member may read it.
 */
export async function listVehicleIntervals(actor: Actor, vehicleId: string): Promise<{ rows: VehicleIntervalRow[]; canEdit: boolean }> {
  assertStaff(actor);
  const [car] = await db.select({ id: vehicles.id }).from(vehicles).where(eq(vehicles.id, vehicleId)).limit(1);
  if (!car) throw new DomainError("not_found");
  const own = await db.select().from(vehicleServiceIntervals).where(eq(vehicleServiceIntervals.vehicleId, vehicleId));
  const ownBy = new Map(own.map((r) => [r.serviceActionId, r]));
  const actions = (
    await db
      .select()
      .from(serviceActions)
      .where(own.length ? or(eq(serviceActions.active, true), inArray(serviceActions.id, [...ownBy.keys()])) : eq(serviceActions.active, true))
  ).filter(intervalAction);
  const rows = await Promise.all(
    actions.map(async (a): Promise<VehicleIntervalRow> => {
      const o = ownBy.get(a.id);
      const vehicle = o ? { intervalKm: o.intervalKm, intervalMonths: o.intervalMonths, note: o.note } : null;
      return {
        action: { id: a.id, namePl: a.namePl, active: a.active },
        catalog: { intervalKm: a.intervalKm, intervalMonths: a.intervalMonths },
        vehicle,
        effective: vehicle
          ? { intervalKm: vehicle.intervalKm, intervalMonths: vehicle.intervalMonths, source: "vehicle" }
          : { intervalKm: a.intervalKm, intervalMonths: a.intervalMonths, source: "catalog" },
        current: await currentDue(db, vehicleId, a.id),
      };
    }),
  );
  return { rows: rows.sort(byOilFirst), canEdit: canEditVehicleIntervals(actor.user) };
}

function validate(input: { intervalKm: number | null; intervalMonths: number | null; note?: string | null }) {
  const issues: FieldIssue[] = [];
  const { intervalKm: km, intervalMonths: months } = input;
  if (km != null && (!Number.isInteger(km) || km < 1 || km > INTERVAL_KM_MAX)) issues.push({ field: "intervalKm", code: "invalid" });
  if (months != null && (!Number.isInteger(months) || months < 1 || months > INTERVAL_MONTHS_MAX)) issues.push({ field: "intervalMonths", code: "invalid" });
  if (km == null && months == null) issues.push({ field: "intervalKm", code: "interval_required" });
  const note = input.note?.trim() ? input.note.trim() : null;
  if (note && note.length > NOTE_MAX) issues.push({ field: "note", code: "too_long" });
  if (issues.length) throw validationError(issues);
  return { intervalKm: km, intervalMonths: months, note };
}

/** Lock the car (same lock as syncItemReminders) and load the action; refuses seasonal and inspection actions. */
async function lockAndLoad(tx: Tx, vehicleId: string, serviceActionId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(vehicleId) || !/^[0-9a-f-]{36}$/i.test(serviceActionId)) throw new DomainError("not_found");
  const [car] = await tx.select({ id: vehicles.id }).from(vehicles).where(eq(vehicles.id, vehicleId)).for("update").limit(1);
  if (!car) throw new DomainError("not_found");
  const [action] = await tx.select().from(serviceActions).where(eq(serviceActions.id, serviceActionId)).limit(1);
  if (!action) throw new DomainError("not_found");
  if (action.seasonStart) throw new DomainError("interval_seasonal");
  // The inspection reminder follows the date in the registration document, not an interval.
  if (!intervalAction(action)) throw new DomainError("not_found");
  const [row] = await tx
    .select()
    .from(vehicleServiceIntervals)
    .where(and(eq(vehicleServiceIntervals.vehicleId, vehicleId), eq(vehicleServiceIntervals.serviceActionId, serviceActionId)))
    .limit(1);
  return { action, row: row ?? null };
}

export type RecomputeResult = {
  /** The newest agreed item's due moved to the new interval. */
  applied: boolean;
  /** A due typed by hand stayed as it was. */
  manual: boolean;
  /** Its reminder is booked: nothing changed. */
  booked: boolean;
};

/**
 * Move the newest agreed item's due from the old interval to the new one,
 * per measure: only where the stored value still equals what the old
 * interval gave (from the day the work was done and the visit's check-in
 * mileage). Skips a booked reminder: a changed due would reopen it.
 */
export async function recomputeCurrentDue(
  tx: Tx,
  ctx: AuditContext,
  input: { vehicleId: string; serviceActionId: string; from: Interval; to: Interval },
): Promise<RecomputeResult> {
  const result: RecomputeResult = { applied: false, manual: false, booked: false };
  const latest = await latestAgreedItem(tx, input.vehicleId, input.serviceActionId);
  if (!latest) return result;
  const [booked] = await tx
    .select({ id: reminders.id })
    .from(reminders)
    .where(and(eq(reminders.sourceType, "item"), eq(reminders.sourceId, latest.item.id), eq(reminders.state, "booked")))
    .limit(1);
  if (booked) return { ...result, booked: true };

  const at = { performedDay: latest.performedDay, mileageInKm: latest.mileageInKm };
  const was = nextDueFor(at, { ...input.from, seasonStart: null });
  const next = nextDueFor(at, { ...input.to, seasonStart: null });
  const item = latest.item;
  const set: { nextDueDate?: string | null; nextDueKm?: number | null } = {};
  if (next.nextDueDate !== item.nextDueDate) {
    if (item.nextDueDate === was.nextDueDate) set.nextDueDate = next.nextDueDate;
    else result.manual = true;
  }
  if (next.nextDueKm !== item.nextDueKm) {
    if (item.nextDueKm === was.nextDueKm) set.nextDueKm = next.nextDueKm;
    else result.manual = true;
  }
  if (Object.keys(set).length === 0) return result;
  await tx.update(serviceItems).set(set).where(eq(serviceItems.id, item.id));
  await recordAudit(tx, ctx, {
    entity: "service_item",
    entityId: item.id,
    action: "update",
    before: { nextDueDate: item.nextDueDate, nextDueKm: item.nextDueKm },
    after: { nextDueDate: set.nextDueDate !== undefined ? set.nextDueDate : item.nextDueDate, nextDueKm: set.nextDueKm !== undefined ? set.nextDueKm : item.nextDueKm },
    reason: "vehicle_interval",
  });
  return { ...result, applied: true };
}

const auditValue = (action: Action, v: (Interval & { note?: string | null }) | null) =>
  v ? { serviceActionId: action.id, name: action.namePl, intervalKm: v.intervalKm, intervalMonths: v.intervalMonths, note: v.note ?? null } : null;

/** Set this car's interval for one action ("Zapisz"). */
export async function setVehicleInterval(
  actor: Actor,
  input: { vehicleId: string; serviceActionId: string; intervalKm: number | null; intervalMonths: number | null; note?: string | null; applyToCurrent: boolean },
): Promise<{ recompute: RecomputeResult | null }> {
  assertCanEdit(actor);
  const values = validate(input);
  return db.transaction(async (tx) => {
    const { action, row } = await lockAndLoad(tx, input.vehicleId, input.serviceActionId);
    const from: Interval = row ?? action;
    await tx
      .insert(vehicleServiceIntervals)
      .values({ vehicleId: input.vehicleId, serviceActionId: action.id, ...values, createdBy: actor.user.id })
      .onConflictDoUpdate({
        target: [vehicleServiceIntervals.vehicleId, vehicleServiceIntervals.serviceActionId],
        set: { ...values, updatedAt: now() },
      });
    const ctx = auditContext(actor);
    const recompute = input.applyToCurrent
      ? await recomputeCurrentDue(tx, ctx, { vehicleId: input.vehicleId, serviceActionId: action.id, from, to: values })
      : null;
    await recordAudit(tx, ctx, {
      entity: "vehicle",
      entityId: input.vehicleId,
      action: "service_interval",
      before: auditValue(action, row),
      after: auditValue(action, values),
    });
    await syncItemReminders(tx, input.vehicleId, actor.user.id);
    return { recompute };
  });
}

/** Back to the catalogue's interval for one action ("Przywróć z katalogu"). */
export async function clearVehicleInterval(
  actor: Actor,
  input: { vehicleId: string; serviceActionId: string; applyToCurrent: boolean },
): Promise<{ recompute: RecomputeResult | null }> {
  assertCanEdit(actor);
  return db.transaction(async (tx) => {
    const { action, row } = await lockAndLoad(tx, input.vehicleId, input.serviceActionId);
    if (!row) return { recompute: null };
    await tx
      .delete(vehicleServiceIntervals)
      .where(and(eq(vehicleServiceIntervals.vehicleId, input.vehicleId), eq(vehicleServiceIntervals.serviceActionId, action.id)));
    const ctx = auditContext(actor);
    const recompute = input.applyToCurrent
      ? await recomputeCurrentDue(tx, ctx, { vehicleId: input.vehicleId, serviceActionId: action.id, from: row, to: action })
      : null;
    await recordAudit(tx, ctx, {
      entity: "vehicle",
      entityId: input.vehicleId,
      action: "service_interval",
      before: auditValue(action, row),
      after: null,
      reason: "catalog",
    });
    await syncItemReminders(tx, input.vehicleId, actor.user.id);
    return { recompute };
  });
}
