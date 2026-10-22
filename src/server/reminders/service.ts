import { and, asc, eq, getTableColumns, inArray, isNotNull, ne, notInArray, or, sql } from "drizzle-orm";
import { recordAudit } from "../audit/log";
import { assertStaff, auditContext, type Actor } from "../authz/actor";
import { now } from "../clock";
import type { DbOrTx } from "../db/client";
import { db } from "../db/client";
import { reminders, serviceActions, vehicles } from "../db/schema";
import { DomainError, validationError, type FieldIssue } from "../errors";
import { scheduleReminderRun } from "./schedule";

/**
 * Reminder rows (spec §5). Phase 1 creates and updates them from their
 * sources; the phase-2 engine moves states, projects mileage and notifies.
 */
export type ReminderSourceType = (typeof reminders.$inferSelect)["sourceType"];

const OPEN_STATES = ["upcoming", "due_soon", "due", "overdue"] as const;

export async function upsertSourceReminder(
  conn: DbOrTx,
  input: {
    vehicleId: string;
    sourceType: Exclude<ReminderSourceType, "manual">;
    sourceId: string;
    title: string;
    dueDate: string | null;
    dueKm: number | null;
    serviceActionId?: string | null;
    actorId?: string | null;
  },
) {
  if (!input.dueDate && input.dueKm == null) {
    await conn
      .delete(reminders)
      .where(and(eq(reminders.sourceType, input.sourceType), eq(reminders.sourceId, input.sourceId)));
    return null;
  }
  const values = {
    vehicleId: input.vehicleId,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    serviceActionId: input.serviceActionId ?? null,
    title: input.title,
    dueDate: input.dueDate,
    dueKm: input.dueKm,
    createdBy: input.actorId ?? null,
  };
  const [row] = await conn
    .insert(reminders)
    .values(values)
    .onConflictDoUpdate({
      target: [reminders.sourceType, reminders.sourceId],
      set: {
        title: values.title,
        dueDate: values.dueDate,
        dueKm: values.dueKm,
        serviceActionId: values.serviceActionId,
        state: "upcoming",
        closedReason: null,
        updatedAt: now(),
      },
    })
    .returning();
  await scheduleReminderRun(conn, input.vehicleId);
  return row;
}

export async function removeSourceReminder(conn: DbOrTx, sourceType: ReminderSourceType, sourceId: string) {
  await conn.delete(reminders).where(and(eq(reminders.sourceType, sourceType), eq(reminders.sourceId, sourceId)));
}

/**
 * A newer item for the same service action closes the older open reminders
 * for that action on the car ("closed as done, linked to an item in a later
 * visit", spec §5).
 */
export async function closeSupersededReminders(
  conn: DbOrTx,
  vehicleId: string,
  serviceActionId: string,
  keepSourceId: string,
) {
  await conn
    .update(reminders)
    .set({ state: "done", closedReason: `superseded_by_item:${keepSourceId}`, updatedAt: now() })
    .where(
      and(
        eq(reminders.vehicleId, vehicleId),
        eq(reminders.serviceActionId, serviceActionId),
        inArray(reminders.state, [...OPEN_STATES]),
        or(ne(reminders.sourceId, keepSourceId), sql`${reminders.sourceId} IS NULL`),
      ),
    );
}

export async function addManualReminder(
  conn: DbOrTx,
  input: { vehicleId: string; title: string; dueDate: string | null; dueKm: number | null; note?: string | null; actorId: string },
) {
  const [row] = await conn
    .insert(reminders)
    .values({
      vehicleId: input.vehicleId,
      sourceType: "manual",
      title: input.title,
      dueDate: input.dueDate,
      dueKm: input.dueKm,
      note: input.note ?? null,
      createdBy: input.actorId,
    })
    .returning();
  await scheduleReminderRun(conn, input.vehicleId);
  return row;
}

/** A manual reminder from the car page (spec §5): title, date and/or mileage, note — in one transaction, audited. */
export async function createManualReminder(
  actor: Actor,
  input: { vehicleId: string; title: string; dueDate: string | null; dueKm: number | null; note?: string | null },
) {
  assertStaff(actor);
  const issues: FieldIssue[] = [];
  const title = input.title.trim();
  if (!title) issues.push({ field: "title", code: "required" });
  if (input.dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(input.dueDate)) issues.push({ field: "dueDate", code: "invalid_date" });
  if (input.dueKm != null && (!Number.isInteger(input.dueKm) || input.dueKm < 0)) issues.push({ field: "dueKm", code: "invalid_mileage" });
  if (!input.dueDate && input.dueKm == null) issues.push({ field: "dueDate", code: "required" });
  if (issues.length) throw validationError(issues);
  return db.transaction(async (tx) => {
    const [v] = await tx.select({ id: vehicles.id }).from(vehicles).where(eq(vehicles.id, input.vehicleId)).limit(1);
    if (!v) throw new DomainError("not_found");
    const row = await addManualReminder(tx, { ...input, title, actorId: actor.user.id });
    await recordAudit(tx, auditContext(actor), { entity: "reminder", entityId: row.id, action: "create", after: { title, dueDate: input.dueDate, dueKm: input.dueKm } });
    return row;
  });
}

/** Open reminders for one car with the catalogue's "Dlaczego to ważne" line (spec §9), soonest first. */
export async function openRemindersForVehicle(vehicleId: string, limit = 50) {
  return db
    .select({ ...getTableColumns(reminders), whyItMatters: serviceActions.whyItMattersPl })
    .from(reminders)
    .leftJoin(serviceActions, eq(serviceActions.id, reminders.serviceActionId))
    .where(and(eq(reminders.vehicleId, vehicleId), notInArray(reminders.state, ["done", "dismissed"])))
    .orderBy(asc(sql`coalesce(${reminders.projectedDueDate}, ${reminders.dueDate})`), asc(reminders.dueKm))
    .limit(limit);
}

export async function openRemindersForVehicles(vehicleIds: string[]) {
  if (vehicleIds.length === 0) return [];
  return db
    .select({ ...getTableColumns(reminders), whyItMatters: serviceActions.whyItMattersPl })
    .from(reminders)
    .leftJoin(serviceActions, eq(serviceActions.id, reminders.serviceActionId))
    .where(and(inArray(reminders.vehicleId, vehicleIds), notInArray(reminders.state, ["done", "dismissed"]), isNotNull(reminders.vehicleId)))
    .orderBy(asc(sql`coalesce(${reminders.projectedDueDate}, ${reminders.dueDate})`), asc(reminders.dueKm));
}
