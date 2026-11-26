import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { checkVin, normalizePlate, toKm } from "@/lib/vehicle";
import { recordAudit, type AuditContext } from "../audit/log";
import { limitCustomerAction } from "../auth/rate-limit";
import { assertCapability, assertStaff, auditContext, type Actor } from "../authz/actor";
import { assertCustomerData, maskPerson, visibleLastName } from "../authz/privacy";
import { now } from "../clock";
import { db, type DbOrTx, type Tx } from "../db/client";
import { mileageReadings, users, vehicleOwnerships, vehicles, visits } from "../db/schema";
import { DomainError, validationError, type FieldIssue } from "../errors";
import { scheduleReminderRun } from "../reminders/schedule";
import { removeSourceReminder, upsertSourceReminder } from "../reminders/service";

export type VehicleInput = {
  vin?: string | null;
  make: string;
  model: string;
  version?: string | null;
  modelYear?: number | null;
  colour?: string | null;
  colourHex?: string | null;
  plate?: string | null;
  origin: "eu" | "usa" | "other";
  engine?: string | null;
  fuel?: string | null;
  inspectionValidUntil?: string | null;
  notes?: string | null;
  /** Current mileage; USA cars may be entered in miles. */
  mileage?: { value: number; unit: "km" | "mi" } | null;
};

const ACTIVE_VISIT_STATUSES = ["checked_in", "diagnosing", "quote_pending", "waiting_parts", "in_progress", "quality_check", "ready", "on_hold"] as const;
export { ACTIVE_VISIT_STATUSES };

const clean = (s: string | null | undefined) => (s?.trim() ? s.trim() : null);

function validate(input: VehicleInput) {
  const issues: FieldIssue[] = [];
  let vin: string | null = null;
  let vinWarning: "check_digit_mismatch" | null = null;
  if (clean(input.vin)) {
    const r = checkVin(input.vin!);
    if (!r.ok) issues.push({ field: "vin", code: `vin_${r.reason}` });
    else {
      vin = r.vin;
      if (r.checkDigit === "mismatch") vinWarning = "check_digit_mismatch";
    }
  }
  const make = clean(input.make);
  const model = clean(input.model);
  if (!make) issues.push({ field: "make", code: "required" });
  if (!model) issues.push({ field: "model", code: "required" });
  const year = input.modelYear ?? null;
  if (year != null && (!Number.isInteger(year) || year < 1900 || year > new Date().getFullYear() + 2)) {
    issues.push({ field: "modelYear", code: "invalid_year" });
  }
  const hex = clean(input.colourHex);
  if (hex && !/^#[0-9A-Fa-f]{6}$/.test(hex)) issues.push({ field: "colourHex", code: "invalid_colour" });
  const date = clean(input.inspectionValidUntil);
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) issues.push({ field: "inspectionValidUntil", code: "invalid_date" });
  if (input.mileage && (!Number.isFinite(input.mileage.value) || input.mileage.value < 0 || input.mileage.value > 3_000_000)) {
    issues.push({ field: "mileage", code: "invalid_mileage" });
  }
  if (issues.length) throw validationError(issues);
  const plate = clean(input.plate);
  return {
    values: {
      vin,
      make: make!,
      model: model!,
      version: clean(input.version),
      modelYear: year,
      colour: clean(input.colour),
      colourHex: hex,
      plate,
      plateNormalized: plate ? normalizePlate(plate) : null,
      origin: input.origin,
      engine: clean(input.engine),
      fuel: clean(input.fuel),
      inspectionValidUntil: date,
      notes: clean(input.notes),
    },
    vinWarning,
  };
}

async function assertVinFree(conn: DbOrTx, vin: string | null, exceptVehicleId?: string) {
  if (!vin) return;
  const [other] = await conn
    .select({ id: vehicles.id, ownerId: vehicles.currentOwnerId })
    .from(vehicles)
    .where(exceptVehicleId ? and(eq(vehicles.vin, vin), sql`${vehicles.id} <> ${exceptVehicleId}`) : eq(vehicles.vin, vin))
    .limit(1);
  // The car is already here: without an owner it is attached on its page, else moved with "Przypisz auto po VIN".
  if (other) throw new DomainError(other.ownerId ? "vin_registered" : "vin_ownerless", { vehicleId: other.id });
}

/**
 * One inspection reminder per car, renewed with every new date: a new date
 * starts a new cycle of notices — also after "To już zrobione" or a dismissal
 * of the old one. Clearing the date closes it (the log stays).
 */
async function syncInspectionReminder(conn: DbOrTx, vehicleId: string, date: string | null, actorId: string | null) {
  if (date) {
    await upsertSourceReminder(conn, {
      vehicleId,
      sourceType: "inspection",
      sourceId: vehicleId,
      title: "Badanie techniczne",
      dueDate: date,
      dueKm: null,
      actorId,
    });
  } else {
    await removeSourceReminder(conn, "inspection", vehicleId);
  }
}

export async function addMileageReading(
  conn: DbOrTx,
  input: { vehicleId: string; value: number; unit: "km" | "mi"; source: "visit" | "staff" | "customer"; visitId?: string | null; actorId: string | null; readAt?: Date },
) {
  const [row] = await conn
    .insert(mileageReadings)
    .values({
      vehicleId: input.vehicleId,
      value: Math.round(input.value),
      unit: input.unit,
      valueKm: toKm(input.value, input.unit),
      source: input.source,
      visitId: input.visitId ?? null,
      readAt: input.readAt ?? now(),
      createdBy: input.actorId,
    })
    .returning();
  // A new reading moves projected mileage due dates (spec §5).
  await scheduleReminderRun(conn, input.vehicleId);
  return row;
}

/** Create a car for a customer inside an existing transaction. */
export async function createVehicleTx(tx: Tx, actor: Actor, customerId: string, input: VehicleInput) {
  assertStaff(actor);
  // "Zakładanie klientów i aut" (build spec §2): adding a car needs customers.create.
  assertCapability(actor, "customers.create");
  const { values, vinWarning } = validate(input);
  const [owner] = await tx.select({ role: users.role }).from(users).where(eq(users.id, customerId)).limit(1);
  if (owner?.role !== "customer") throw new DomainError("not_found");
  await assertVinFree(tx, values.vin);
  const [vehicle] = await tx
    .insert(vehicles)
    .values({ ...values, currentOwnerId: customerId, createdBy: actor.user.id })
    .returning();
  await tx.insert(vehicleOwnerships).values({ vehicleId: vehicle.id, customerId, createdBy: actor.user.id });
  if (input.mileage) {
    await addMileageReading(tx, { vehicleId: vehicle.id, ...input.mileage, source: "staff", actorId: actor.user.id });
  }
  await syncInspectionReminder(tx, vehicle.id, values.inspectionValidUntil, actor.user.id);
  await recordAudit(tx, auditContext(actor), { entity: "vehicle", entityId: vehicle.id, action: "create", after: { ...values, customerId } });
  return { vehicle, vinWarning };
}

export async function createVehicle(actor: Actor, customerId: string, input: VehicleInput) {
  return db.transaction((tx) => createVehicleTx(tx, actor, customerId, input));
}

export async function updateVehicle(actor: Actor, vehicleId: string, input: VehicleInput) {
  assertStaff(actor);
  const { values, vinWarning } = validate(input);
  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(vehicles).where(eq(vehicles.id, vehicleId)).for("update").limit(1);
    if (!before) throw new DomainError("not_found");
    await assertVinFree(tx, values.vin, vehicleId);
    await tx.update(vehicles).set(values).where(eq(vehicles.id, vehicleId));
    if (input.mileage) {
      await addMileageReading(tx, { vehicleId, ...input.mileage, source: "staff", actorId: actor.user.id });
    }
    if (before.inspectionValidUntil !== values.inspectionValidUntil) {
      await syncInspectionReminder(tx, vehicleId, values.inspectionValidUntil, actor.user.id);
    }
    const { createdAt: _c, updatedAt: _u, ...beforeValues } = before;
    await recordAudit(tx, auditContext(actor), { entity: "vehicle", entityId: vehicleId, action: "update", before: beforeValues, after: values });
    return { vinWarning };
  });
}

/** Sold or scrapped: archived cars keep their history (spec §3). */
export async function setVehicleArchived(actor: Actor, vehicleId: string, archived: boolean, reason?: string | null) {
  // Archiving and restoring cars is office work (owner feedback 26.11.2026): not in the workshop view.
  assertCustomerData(actor);
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(vehicles)
      .set({ status: archived ? "archived" : "active", archivedReason: archived ? reason?.trim() || null : null })
      .where(eq(vehicles.id, vehicleId))
      .returning({ id: vehicles.id });
    if (!row) throw new DomainError("not_found");
    await recordAudit(tx, auditContext(actor), {
      entity: "vehicle",
      entityId: vehicleId,
      action: archived ? "archive" : "restore",
      reason: reason ?? null,
    });
  });
}

/**
 * A reading the customer entered (in the app or through a mileage-question
 * link), in the caller's transaction: plausible values only — never below the
 * last recorded reading (a typo would spoil the projection; staff can still
 * enter a lower value after an odometer swap) — saved with source "customer"
 * and audited.
 */
export async function recordCustomerMileage(
  tx: Tx,
  ctx: AuditContext,
  input: { vehicleId: string; value: number; unit: "km" | "mi"; customerId: string; via?: "app" | "link" },
) {
  const { vehicleId, value, unit } = input;
  if (!Number.isFinite(value) || value < 0 || value > 3_000_000) throw validationError([{ field: "mileage", code: "invalid_mileage" }]);
  // Serialise with other writes on this car, so two quick submissions compare against each other.
  await tx.select({ id: vehicles.id }).from(vehicles).where(eq(vehicles.id, vehicleId)).for("update");
  const last = await latestMileage(tx, vehicleId);
  if (last && toKm(value, unit) < last.valueKm) throw validationError([{ field: "mileage", code: "mileage_below_last" }]);
  const reading = await addMileageReading(tx, { vehicleId, value, unit, source: "customer", actorId: input.customerId });
  await recordAudit(tx, ctx, { entity: "vehicle", entityId: vehicleId, action: "mileage_by_customer", after: { value, unit, via: input.via ?? "app" } });
  return reading;
}

/** Customers may update their own car's mileage (spec §8). */
/** "Aktualizuj przebieg" — in miles for a car whose odometer reads miles. */
export async function customerUpdateMileage(actor: Actor, vehicleId: string, value: number, unit: "km" | "mi" = "km") {
  const vehicle = await getVehicleForCustomer(actor, vehicleId);
  if (!Number.isFinite(value) || value < 0 || value > 3_000_000) throw validationError([{ field: "mileage", code: "invalid_mileage" }]);
  await limitCustomerAction(actor, "mileage", () =>
    db.transaction((tx) => recordCustomerMileage(tx, auditContext(actor), { vehicleId: vehicle.id, value, unit, customerId: actor.user.id })),
  );
}

/** Customers may set a nickname for their car (spec §8). */
export async function customerSetNickname(actor: Actor, vehicleId: string, nickname: string) {
  const vehicle = await getVehicleForCustomer(actor, vehicleId);
  const value = nickname.trim().slice(0, 40) || null;
  await db.update(vehicles).set({ nickname: value }).where(eq(vehicles.id, vehicle.id));
}

export async function latestMileage(conn: DbOrTx, vehicleId: string) {
  const [row] = await conn
    .select()
    .from(mileageReadings)
    .where(eq(mileageReadings.vehicleId, vehicleId))
    // Two readings at the same moment: the one entered last.
    .orderBy(desc(mileageReadings.readAt), desc(mileageReadings.createdAt))
    .limit(1);
  return row ?? null;
}

export async function getVehicleForStaff(actor: Actor, vehicleId: string) {
  assertStaff(actor);
  const [row] = await db
    .select({ vehicle: vehicles, owner: { id: users.id, firstName: users.firstName, lastName: users.lastName, phone: users.phone } })
    .from(vehicles)
    // LEFT: a car without an owner ("bez właściciela") still opens for staff; owner is then null.
    .leftJoin(users, eq(users.id, vehicles.currentOwnerId))
    .where(eq(vehicles.id, vehicleId))
    .limit(1);
  if (!row) throw new DomainError("not_found");
  const [mileage, readings, active] = await Promise.all([
    latestMileage(db, vehicleId),
    db.select().from(mileageReadings).where(eq(mileageReadings.vehicleId, vehicleId)).orderBy(desc(mileageReadings.readAt)).limit(10),
    db
      .select()
      .from(visits)
      .where(and(eq(visits.vehicleId, vehicleId), inArray(visits.status, [...ACTIVE_VISIT_STATUSES]), eq(visits.isBackfill, false)))
      .orderBy(desc(visits.checkedInAt))
      .limit(1),
  ]);
  // Workshop view: the owner's first name only, no surname or phone (owner feedback 26.11.2026).
  return { ...row, owner: row.owner ? maskPerson(actor, row.owner) : null, mileage, readings, activeVisit: active[0] ?? null };
}

/**
 * The customer-facing guard: a customer can only reach a car they own now.
 * Ownership is checked on the server by id from the session, never the request.
 */
export async function getVehicleForCustomer(actor: Actor, vehicleId: string) {
  if (actor.user.role !== "customer") throw new DomainError("forbidden");
  if (!/^[0-9a-f-]{36}$/i.test(vehicleId)) throw new DomainError("not_found");
  const [row] = await db
    .select()
    .from(vehicles)
    .where(and(eq(vehicles.id, vehicleId), eq(vehicles.currentOwnerId, actor.user.id)))
    .limit(1);
  if (!row) throw new DomainError("not_found");
  return row;
}

/**
 * "Historia właścicieli" on the car page (staff only), newest first: who, from
 * when to when, and why the period ended. The workshop view gets first names only.
 */
export async function vehicleOwnershipHistory(actor: Actor, vehicleId: string) {
  assertStaff(actor);
  if (!/^[0-9a-f-]{36}$/i.test(vehicleId)) throw new DomainError("not_found");
  const rows = await db
    .select({
      id: vehicleOwnerships.id,
      customerId: vehicleOwnerships.customerId,
      firstName: users.firstName,
      lastName: users.lastName,
      from: vehicleOwnerships.from,
      to: vehicleOwnerships.to,
      endReason: vehicleOwnerships.endReason,
    })
    .from(vehicleOwnerships)
    .innerJoin(users, eq(users.id, vehicleOwnerships.customerId))
    .where(eq(vehicleOwnerships.vehicleId, vehicleId))
    // The open period first, then by when each ended (a detach and an attach can share a timestamp).
    .orderBy(sql`${vehicleOwnerships.to} DESC NULLS FIRST`, desc(vehicleOwnerships.from), desc(vehicleOwnerships.createdAt));
  return rows.map((r) => ({ ...r, lastName: visibleLastName(actor, r.lastName) }));
}

/**
 * "Wcześniejsze auta" on the customer card (staff): cars whose period with this
 * customer ended and that aren't theirs again, with the end of the latest period.
 */
export async function formerVehiclesOfCustomer(customerId: string) {
  const rows = await db
    .select({
      id: vehicles.id,
      make: vehicles.make,
      model: vehicles.model,
      modelYear: vehicles.modelYear,
      plate: vehicles.plate,
      to: sql<Date>`max(${vehicleOwnerships.to})`.mapWith(vehicleOwnerships.to),
    })
    .from(vehicleOwnerships)
    .innerJoin(vehicles, eq(vehicles.id, vehicleOwnerships.vehicleId))
    .where(
      and(
        eq(vehicleOwnerships.customerId, customerId),
        sql`${vehicleOwnerships.to} IS NOT NULL`,
        sql`${vehicles.currentOwnerId} IS DISTINCT FROM ${customerId}`,
      ),
    )
    .groupBy(vehicles.id)
    .orderBy(desc(sql`max(${vehicleOwnerships.to})`));
  return rows;
}

/** The customer's ownership window for a car (visits outside it are hidden). */
export async function ownershipWindow(vehicleId: string, customerId: string) {
  const [row] = await db
    .select()
    .from(vehicleOwnerships)
    .where(and(eq(vehicleOwnerships.vehicleId, vehicleId), eq(vehicleOwnerships.customerId, customerId), isNull(vehicleOwnerships.to)))
    .orderBy(desc(vehicleOwnerships.from))
    .limit(1);
  return row ?? null;
}

export async function vehiclesOfCustomer(customerId: string, opts: { includeArchived?: boolean } = {}) {
  return db
    .select()
    .from(vehicles)
    .where(
      opts.includeArchived
        ? eq(vehicles.currentOwnerId, customerId)
        : and(eq(vehicles.currentOwnerId, customerId), eq(vehicles.status, "active")),
    )
    .orderBy(asc(vehicles.status), asc(vehicles.createdAt));
}

/** Make and model offer suggestions from earlier entries (spec §3). */
export async function makeModelSuggestions() {
  const rows = await db
    .selectDistinct({ make: vehicles.make, model: vehicles.model })
    .from(vehicles)
    .orderBy(asc(vehicles.make), asc(vehicles.model))
    .limit(500);
  const makes = [...new Set(rows.map((r) => r.make))];
  return { makes, models: rows };
}

export async function activeVisitsByVehicle(vehicleIds: string[]) {
  if (vehicleIds.length === 0) return new Map<string, typeof visits.$inferSelect>();
  const rows = await db
    .select()
    .from(visits)
    .where(and(inArray(visits.vehicleId, vehicleIds), inArray(visits.status, [...ACTIVE_VISIT_STATUSES]), eq(visits.isBackfill, false)))
    .orderBy(desc(visits.checkedInAt));
  const map = new Map<string, typeof visits.$inferSelect>();
  for (const v of rows) if (!map.has(v.vehicleId)) map.set(v.vehicleId, v);
  return map;
}
