import { and, asc, eq, getTableColumns, inArray, isNotNull, notInArray, sql } from "drizzle-orm";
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
 * Reminders are never deleted: when their source goes away they are closed,
 * so the engine's log of every decision stays (spec §11).
 */
export type ReminderSourceType = (typeof reminders.$inferSelect)["sourceType"];
export type Reminder = typeof reminders.$inferSelect;

const OPEN_STATES = ["upcoming", "due_soon", "due", "overdue"] as const;
/** Still waiting for the work: open, or booked for a visit. */
const PENDING_STATES: Reminder["state"][] = [...OPEN_STATES, "booked"];

/** Why the app itself closed a reminder (as opposed to a person: dismissed, done elsewhere, a call outcome). */
export const SOURCE_REMOVED = "source_removed";
export const SOURCE_RESOLVED = "source_resolved";
export const supersededBy = (itemId: string) => `superseded_by_item:${itemId}`;

/**
 * Closed by the app, not by a person: such a reminder comes back when its
 * source stands again (the newer item is deleted, the recommendation is
 * reopened, the inspection date is entered again). Anything a person closed
 * stays closed until the due date itself changes.
 */
export function closedBySystem(r: Pick<Reminder, "state" | "closedReason">) {
  if (r.state !== "done" && r.state !== "dismissed") return false;
  const why = r.closedReason ?? "";
  return why === SOURCE_REMOVED || why === SOURCE_RESOLVED || why.startsWith("superseded_by_item:");
}

/** What a source wants of its reminder: open, or closed as done (resolved, superseded) or dismissed (no longer stands). */
export type ReminderWant = { open: true } | { open: false; state: "done" | "dismissed"; reason: string };

export type ReminderSource = {
  vehicleId: string;
  sourceType: Exclude<ReminderSourceType, "manual">;
  sourceId: string;
  title: string;
  dueDate: string | null;
  dueKm: number | null;
  serviceActionId?: string | null;
};

/**
 * Write one source's reminder. A new due date or mileage starts a new cycle:
 * the notices start afresh, and "already done", snooze, the call-list owner
 * and the projection of the old due no longer apply. Otherwise the state stays
 * as people left it (booked, dismissed, done); only reminders the app closed
 * itself come back. A source without a date or mileage closes its reminder.
 * Returns whether anything was written. The caller's transaction holds the
 * source (and `existing`, read FOR UPDATE).
 */
export async function writeSourceReminder(
  conn: DbOrTx,
  existing: Reminder | null,
  source: ReminderSource,
  want: ReminderWant,
  actorId: string | null,
): Promise<boolean> {
  const hasDue = !!source.dueDate || source.dueKm != null;
  const open = want.open && hasDue;
  const serviceActionId = source.serviceActionId ?? null;
  if (!existing) {
    if (!open) return false;
    const [row] = await conn
      .insert(reminders)
      .values({
        vehicleId: source.vehicleId,
        sourceType: source.sourceType,
        sourceId: source.sourceId,
        serviceActionId,
        title: source.title,
        dueDate: source.dueDate,
        dueKm: source.dueKm,
        createdBy: actorId,
      })
      .onConflictDoNothing()
      .returning({ id: reminders.id });
    if (row) return true;
    // Created a moment ago by someone else: carry on with theirs.
    existing = (await sourceRow(conn, source.sourceType, source.sourceId)) ?? null;
    if (!existing) return false;
  }
  const set: Partial<typeof reminders.$inferInsert> = {};
  if (existing.title !== source.title) set.title = source.title;
  if (existing.serviceActionId !== serviceActionId) set.serviceActionId = serviceActionId;
  if (hasDue && (existing.dueDate !== source.dueDate || existing.dueKm !== source.dueKm)) {
    Object.assign(set, {
      dueDate: source.dueDate,
      dueKm: source.dueKm,
      cycle: existing.cycle + 1,
      projectedDueDate: null,
      snoozedUntil: null,
      customerReportedDoneAt: null,
      assignedTo: null,
    });
    if (open) Object.assign(set, { state: "upcoming", closedReason: null });
  } else if (open && closedBySystem(existing)) {
    Object.assign(set, { state: "upcoming", closedReason: null });
  }
  if (!open) {
    const state = want.open ? "dismissed" : want.state;
    const reason = want.open ? SOURCE_REMOVED : want.reason;
    const waiting = PENDING_STATES.includes(existing.state);
    if (waiting || (closedBySystem(existing) && (existing.state !== state || existing.closedReason !== reason))) {
      Object.assign(set, { state, closedReason: reason });
    }
  }
  if (Object.keys(set).length === 0) return false;
  await conn
    .update(reminders)
    .set({ ...set, updatedAt: now() })
    .where(eq(reminders.id, existing.id));
  return true;
}

async function sourceRow(conn: DbOrTx, sourceType: ReminderSourceType, sourceId: string) {
  const [row] = await conn
    .select()
    .from(reminders)
    .where(and(eq(reminders.sourceType, sourceType), eq(reminders.sourceId, sourceId)))
    .for("update")
    .limit(1);
  return row;
}

/** Bring one source's reminder in line (see writeSourceReminder); the engine re-runs for the car when it changed. */
export async function syncSourceReminder(conn: DbOrTx, source: ReminderSource, want: ReminderWant, actorId: string | null) {
  const changed = await writeSourceReminder(conn, (await sourceRow(conn, source.sourceType, source.sourceId)) ?? null, source, want, actorId);
  if (changed) await scheduleReminderRun(conn, source.vehicleId);
  return changed;
}

/** Open (or update) the reminder of a recommendation or an inspection date. */
export async function upsertSourceReminder(conn: DbOrTx, input: ReminderSource & { actorId?: string | null }) {
  await syncSourceReminder(conn, input, { open: true }, input.actorId ?? null);
  return (await sourceRow(conn, input.sourceType, input.sourceId)) ?? null;
}

/**
 * The source no longer stands (removed, declined, cleared) or was resolved:
 * its reminder is closed, never deleted — the engine's log of what was sent
 * stays, and the reminder comes back if the source does.
 */
export async function removeSourceReminder(
  conn: DbOrTx,
  sourceType: ReminderSourceType,
  sourceId: string,
  how: "removed" | "resolved" = "removed",
) {
  const rows = await conn
    .update(reminders)
    .set(
      how === "resolved"
        ? { state: "done", closedReason: SOURCE_RESOLVED, updatedAt: now() }
        : { state: "dismissed", closedReason: SOURCE_REMOVED, updatedAt: now() },
    )
    .where(and(eq(reminders.sourceType, sourceType), eq(reminders.sourceId, sourceId), inArray(reminders.state, PENDING_STATES)))
    .returning({ vehicleId: reminders.vehicleId });
  if (rows[0]) await scheduleReminderRun(conn, rows[0].vehicleId);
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
