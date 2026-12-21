import { and, desc, eq, gt, inArray, isNull, lte, ne, or, sql } from "drizzle-orm";
import { warsawTime } from "@/lib/calendar";
import { STATUS_LABELS_PL } from "@/lib/statuses";
import { toKm, vehicleLabel } from "@/lib/vehicle";
import { recordAudit } from "../audit/log";
import { assertAdmin, assertCapability, assertStaff, auditContext, type Actor } from "../authz/actor";
import { attachVisit } from "../booking/service";
import { attachRequestDate } from "../requests/service";
import { hasCapability } from "../authz/capabilities";
import { now } from "../clock";
import { db, type Tx } from "../db/client";
import {
  mediaAssets,
  quotes,
  serviceItems,
  users,
  vehicleOwnerships,
  vehicles,
  visitCounters,
  visits,
  visitStatusChanges,
  OLD_PARTS_CHOICES,
  type Approval,
  type IntakeProtocol,
  type OldPartsChoice,
} from "../db/schema";
import { DomainError, validationError } from "../errors";
import { notifyCustomer } from "../notify/service";
import { syncVisitReminders } from "../reminders/lifecycle";
import { getSettings } from "../settings/service";
import { addMileageReading } from "../vehicles/service";
import {
  ACTIVE_STATUSES,
  AFTER_DIAGNOSIS,
  editReasonRequired,
  formatVisitNumber,
  partsShownBlocker,
  qualityCheckBlocker,
  transitionBlocker,
  type Flow,
  type VisitStatus,
} from "./rules";

export type Visit = typeof visits.$inferSelect;
type Vehicle = typeof vehicles.$inferSelect;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const customerVisitPath = (vehicleId: string, visitId: string) => `/garaz/${vehicleId}/wizyty/${visitId}`;

function warsawYear(d: Date) {
  return Number(new Intl.DateTimeFormat("en", { timeZone: "Europe/Warsaw", year: "numeric" }).format(d));
}

async function nextVisitNumber(tx: Tx, year: number) {
  const [row] = await tx
    .insert(visitCounters)
    .values({ year, last: 1 })
    .onConflictDoUpdate({ target: visitCounters.year, set: { last: sql`${visitCounters.last} + 1` } })
    .returning();
  return formatVisitNumber(year, row.last);
}

async function lockVisit(tx: Tx, visitId: string) {
  const [row] = await tx
    .select({ visit: visits, vehicle: vehicles })
    .from(visits)
    .innerJoin(vehicles, eq(vehicles.id, visits.vehicleId))
    .where(eq(visits.id, visitId))
    .for("update", { of: visits })
    .limit(1);
  if (!row) throw new DomainError("not_found");
  return row;
}

/**
 * A closed (locked) visit can only be edited with records.edit_closed; a
 * reason is asked only where editReasonRequired says so (owner decision
 * 26.11.2026: not for adding pozycje, not on historic entries). Every change
 * is audited with before and after values (spec §4). `change` defaults to
 * "update", which keeps the reason for other callers on handed-over visits.
 */
export function assertEditable(
  actor: Actor,
  visit: Visit,
  reason?: string | null,
  opts: { change?: "create" | "update" | "delete" } = {},
) {
  if (visit.status === "cancelled") throw new DomainError("invalid_state");
  if (visit.lockedAt) {
    if (!hasCapability(actor.user, "records.edit_closed")) throw new DomainError("visit_locked");
    const needed = editReasonRequired({ locked: true, isBackfill: visit.isBackfill, change: opts.change ?? "update" });
    if (needed && !reason?.trim()) throw new DomainError("reason_required", { issues: [{ field: "editReason", code: "reason_required" }] });
  }
}

async function assertStaffIds(tx: Tx, ids: string[]) {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return [];
  const rows = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(inArray(users.id, unique), inArray(users.role, ["employee", "admin"]), ne(users.status, "deactivated")));
  if (rows.length !== unique.length) throw validationError([{ field: "assignedEmployeeIds", code: "invalid" }]);
  return unique;
}

async function writeChange(tx: Tx, visitId: string, from: VisitStatus | null, to: VisitStatus, actorId: string, comment?: string | null) {
  const [row] = await tx
    .insert(visitStatusChanges)
    .values({ visitId, from, to, by: actorId, at: now(), comment: comment?.trim() || null, createdBy: actorId })
    .returning({ id: visitStatusChanges.id });
  return row.id;
}

/** Status notifications the admin switched on (default: checked_in, waiting_parts, ready). */
async function notifyStatus(
  tx: Tx,
  visit: Visit,
  vehicle: Vehicle,
  to: VisitStatus,
  changeId: string,
  actorId: string,
  extra: { parts?: string | null; partsEta?: string | null } = {},
) {
  if (visit.isBackfill) return;
  const { notifyStatuses, readySms } = await getSettings("notifications", tx);
  if (!notifyStatuses.includes(to)) return;
  const business = await getSettings("business", tx);
  const key = to === "checked_in" || to === "waiting_parts" || to === "ready" ? `visit_${to}` : "visit_status_changed";
  const ids = await notifyCustomer(tx, {
    customerId: visit.customerId,
    templateKey: key,
    vars: {
      pojazd: vehicleLabel(vehicle),
      status: STATUS_LABELS_PL[to],
      części: extra.parts ?? null,
      data: extra.partsEta ? extra.partsEta.split("-").reverse().join(".") : null,
      godziny: business.openingHours.pickup ?? business.openingHours.reception,
    },
    path: customerVisitPath(vehicle.id, visit.id),
    scope: { type: "visit", visitId: visit.id },
    senderId: actorId,
    // "Gotowe do odbioru" also by SMS, next to push/e-mail (owner 15.12.2026; Ustawienia → Powiadomienia).
    alsoSms: to === "ready" && readySms,
  });
  if (ids.length) await tx.update(visitStatusChanges).set({ notified: true }).where(eq(visitStatusChanges.id, changeId));
}

// ---------------------------------------------------------------- check-in

export type CheckInInput = {
  mileage?: { value: number; unit: "km" | "mi" } | null;
  customerRequest?: string | null;
  assignedEmployeeIds?: string[];
  eta?: string | null;
  intakeChecked?: string[];
  /** Past record from paper cards or another workshop (spec §4). */
  backfill?: { date: string; externalWorkshopName?: string | null } | null;
  /** The booking the car came for (phase 3): it is marked as arrived. */
  appointmentId?: string | null;
  /** The date confirmed on a request the car came for (also early): it is marked as arrived. */
  requestId?: string | null;
  /** The customer's choices at check-in (owner feedback 15.12.2026). */
  protocol?: IntakeProtocolForm | null;
};

/** The customer whose ownership period (vehicle_ownerships) covers `at`, if any. */
async function ownerOn(tx: Tx, vehicleId: string, at: Date): Promise<string | null> {
  const [period] = await tx
    .select({ customerId: vehicleOwnerships.customerId })
    .from(vehicleOwnerships)
    .where(
      and(
        eq(vehicleOwnerships.vehicleId, vehicleId),
        lte(vehicleOwnerships.from, at),
        or(isNull(vehicleOwnerships.to), gt(vehicleOwnerships.to, at)),
      ),
    )
    .orderBy(desc(vehicleOwnerships.from))
    .limit(1);
  return period?.customerId ?? null;
}

export async function checkIn(
  actor: Actor,
  vehicleId: string,
  input: CheckInInput,
  /** Runs in the same transaction right after the visit is created (a historic entry's pozycje: addBackfillEntry). */
  hooks: { inTransaction?: (tx: Tx, visit: Visit) => Promise<void> } = {},
) {
  assertStaff(actor);
  const backfill = input.backfill ?? null;
  if (input.eta && !DATE_RE.test(input.eta)) throw validationError([{ field: "eta", code: "invalid_date" }]);
  if (backfill && (!DATE_RE.test(backfill.date) || new Date(`${backfill.date}T00:00:00Z`) > now())) {
    throw validationError([{ field: "backfillDate", code: "invalid_date" }]);
  }
  if (!backfill && !input.mileage) throw new DomainError("mileage_required", { issues: [{ field: "mileage", code: "mileage_required" }] });
  if (input.mileage && (!Number.isFinite(input.mileage.value) || input.mileage.value < 0)) {
    throw validationError([{ field: "mileage", code: "invalid_mileage" }]);
  }
  return db.transaction(async (tx) => {
    const [vehicle] = await tx.select().from(vehicles).where(eq(vehicles.id, vehicleId)).for("update").limit(1);
    if (!vehicle) throw new DomainError("not_found");
    const checkedInAt = backfill ? new Date(`${backfill.date}T10:00:00Z`) : now();
    // visits.customerId is the owner at the time. Live: the car's owner (an ownerless car is
    // attached to a customer first). Historic: whoever owned it on the entry's date, so a former
    // owner's past visit stays theirs; a date no recorded period covers goes to the current owner.
    const customerId = (backfill ? await ownerOn(tx, vehicleId, checkedInAt) : null) ?? vehicle.currentOwnerId;
    if (!customerId) throw new DomainError("vehicle_no_owner");
    if (!backfill) {
      if (vehicle.status === "archived") throw new DomainError("invalid_state");
      const [active] = await tx
        .select({ id: visits.id })
        .from(visits)
        .where(and(eq(visits.vehicleId, vehicleId), inArray(visits.status, ACTIVE_STATUSES), eq(visits.isBackfill, false)))
        .limit(1);
      if (active) throw new DomainError("invalid_state", { activeVisitId: active.id });
    }
    // Only live check-ins get an order number ("15/2026"), taken in this transaction so a
    // rollback leaves no gap. Historic entries get none and don't move the counter.
    const number = backfill ? null : await nextVisitNumber(tx, warsawYear(checkedInAt));
    const mileageKm = input.mileage ? toKm(input.mileage.value, input.mileage.unit) : null;
    const assigned = await assertStaffIds(tx, input.assignedEmployeeIds ?? []);
    const status: VisitStatus = backfill ? "delivered" : "checked_in";
    const [visit] = await tx
      .insert(visits)
      .values({
        number,
        vehicleId,
        customerId,
        status,
        checkedInAt,
        eta: input.eta || null,
        mileageInKm: mileageKm,
        mileageOutKm: backfill ? mileageKm : null,
        deliveredAt: backfill ? checkedInAt : null,
        customerRequest: input.customerRequest?.trim() || null,
        intakeChecklist: input.intakeChecked?.length
          ? { checked: input.intakeChecked, by: actor.user.id, at: now().toISOString() }
          : null,
        intakeProtocol: input.protocol && !backfill ? intakeProtocolFrom(input.protocol, actor.user.id) : null,
        assignedEmployeeIds: assigned,
        isBackfill: !!backfill,
        externalWorkshopName: backfill?.externalWorkshopName?.trim() || null,
        createdBy: actor.user.id,
      })
      .returning();
    const changeId = await writeChange(tx, visit.id, null, status, actor.user.id, backfill ? "Wpis historyczny" : null);
    if (input.appointmentId && !backfill) await attachVisit(tx, input.appointmentId, vehicleId, visit.id);
    else if (input.requestId && !backfill) await attachRequestDate(tx, input.requestId, vehicleId, visit.id);
    if (input.mileage) {
      await addMileageReading(tx, {
        vehicleId,
        ...input.mileage,
        source: "visit",
        visitId: visit.id,
        actorId: actor.user.id,
        readAt: checkedInAt,
      });
    }
    await recordAudit(tx, auditContext(actor), {
      entity: "visit",
      entityId: visit.id,
      action: backfill ? "backfill" : "check_in",
      after: {
        number,
        vehicleId,
        mileageKm,
        eta: visit.eta,
        assigned,
        externalWorkshopName: visit.externalWorkshopName,
        appointmentId: backfill ? null : (input.appointmentId ?? null),
        requestId: backfill || input.appointmentId ? null : (input.requestId ?? null),
        intakeProtocol: visit.intakeProtocol,
      },
    });
    if (hooks.inTransaction) await hooks.inTransaction(tx, visit);
    if (!backfill) await notifyStatus(tx, visit, vehicle, "checked_in", changeId, actor.user.id);
    return visit;
  });
}

// ------------------------------------------------------------ visit details

export async function updateVisitDetails(
  actor: Actor,
  visitId: string,
  input: { eta?: string | null; assignedEmployeeIds?: string[]; customerRequest?: string | null; editReason?: string | null },
) {
  assertStaff(actor);
  if (input.eta && !DATE_RE.test(input.eta)) throw validationError([{ field: "eta", code: "invalid_date" }]);
  await db.transaction(async (tx) => {
    const { visit } = await lockVisit(tx, visitId);
    assertEditable(actor, visit, input.editReason);
    const next = {
      eta: input.eta !== undefined ? input.eta || null : visit.eta,
      assignedEmployeeIds: input.assignedEmployeeIds ? await assertStaffIds(tx, input.assignedEmployeeIds) : visit.assignedEmployeeIds,
      customerRequest: input.customerRequest !== undefined ? input.customerRequest?.trim() || null : visit.customerRequest,
    };
    await tx.update(visits).set(next).where(eq(visits.id, visitId));
    await recordAudit(tx, auditContext(actor), {
      entity: "visit",
      entityId: visitId,
      action: "update",
      before: { eta: visit.eta, assignedEmployeeIds: visit.assignedEmployeeIds, customerRequest: visit.customerRequest },
      after: next,
      reason: input.editReason ?? null,
    });
  });
}

/**
 * "Biorę to auto" / "Oddaj" (owner feedback 26.11.2026): a staff member adds
 * or removes only themselves on an open zlecenie — the workshop view has no
 * staff list. Audited in the same transaction. Returns the new assignment.
 */
export async function setSelfAssigned(actor: Actor, visitId: string, on: boolean) {
  assertStaff(actor);
  return db.transaction(async (tx) => {
    const { visit } = await lockVisit(tx, visitId);
    if (visit.isBackfill || visit.lockedAt || !ACTIVE_STATUSES.includes(visit.status)) throw new DomainError("invalid_state");
    const me = actor.user.id;
    const has = visit.assignedEmployeeIds.includes(me);
    if (has === on) return visit.assignedEmployeeIds;
    const next = on ? [...visit.assignedEmployeeIds, me] : visit.assignedEmployeeIds.filter((id) => id !== me);
    await tx.update(visits).set({ assignedEmployeeIds: next }).where(eq(visits.id, visitId));
    await recordAudit(tx, auditContext(actor), {
      entity: "visit",
      entityId: visitId,
      action: "assign_self",
      before: { assignedEmployeeIds: visit.assignedEmployeeIds },
      after: { assignedEmployeeIds: next },
    });
    return next;
  });
}

/** R7: protection checklist (seat covers, steering-wheel film, gloves). */
export async function setIntakeChecklist(actor: Actor, visitId: string, checked: string[]) {
  assertStaff(actor);
  await db.transaction(async (tx) => {
    const { visit } = await lockVisit(tx, visitId);
    assertEditable(actor, visit);
    const { intake } = await getSettings("checklists", tx);
    const valid = checked.filter((c) => intake.includes(c));
    const value = { checked: valid, by: actor.user.id, at: now().toISOString() };
    await tx.update(visits).set({ intakeChecklist: value }).where(eq(visits.id, visitId));
    await recordAudit(tx, auditContext(actor), {
      entity: "visit",
      entityId: visitId,
      action: "intake_checklist",
      before: visit.intakeChecklist,
      after: value,
    });
  });
}

// ---------------------------------------------------------- intake protocol

/** The protocol's choices as a form sends them: "yes" / "no" / "" (not agreed yet). */
export type IntakeProtocolForm = { testDrive: string; wash: string; oldParts: string; dirty: boolean; notes: string };

const yesNo = (v: string): boolean | null => (v === "yes" ? true : v === "no" ? false : null);

/** The customer's choices (owner feedback 15.12.2026); unknown values count as "not agreed yet". */
export function intakeProtocolFrom(f: IntakeProtocolForm, actorId: string): IntakeProtocol {
  return {
    testDrive: yesNo(f.testDrive),
    wash: yesNo(f.wash),
    oldParts: (OLD_PARTS_CHOICES as readonly string[]).includes(f.oldParts) ? (f.oldParts as OldPartsChoice) : null,
    dirty: f.dirty,
    notes: f.notes.trim().slice(0, 2000) || null,
    by: actorId,
    at: now().toISOString(),
  };
}

/** Change the intake protocol of an open zlecenie (the customer changed their mind, a call). Audited. */
export async function setIntakeProtocol(actor: Actor, visitId: string, form: IntakeProtocolForm) {
  assertStaff(actor);
  await db.transaction(async (tx) => {
    const { visit } = await lockVisit(tx, visitId);
    assertEditable(actor, visit);
    if (visit.isBackfill) throw new DomainError("invalid_state");
    const value = intakeProtocolFrom(form, actor.user.id);
    await tx.update(visits).set({ intakeProtocol: value }).where(eq(visits.id, visitId));
    await recordAudit(tx, auditContext(actor), { entity: "visit", entityId: visitId, action: "intake_protocol", before: visit.intakeProtocol, after: value });
  });
}

const APPROVAL_METHODS = ["in_person", "phone", "sms", "app"] as const;

/**
 * A time typed into a datetime-local field ("2026-11-18T14:30") is Warsaw
 * time whatever the server's own time zone; a full ISO time is taken as is.
 */
function approvalTime(value: string): Date {
  const local = value.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?$/);
  return local ? warsawTime(local[1], local[2]) : new Date(value);
}

/**
 * Parse an approval (method, time, note). `allowInScope` (R2 only): the
 * employee confirms the item is part of the scope the customer already
 * approved, so no second approval is needed — recorded with who and when
 * (assumption A-15).
 */
export function parseApproval(
  input: { method?: string | null; at?: string | null; note?: string | null },
  actorId: string,
  opts: { allowInScope?: boolean } = {},
): Approval | null {
  if (!input.method) return null;
  const methods: readonly string[] = opts.allowInScope ? [...APPROVAL_METHODS, "in_scope"] : APPROVAL_METHODS;
  if (!methods.includes(input.method)) throw validationError([{ field: "approvalMethod", code: "invalid" }]);
  const at = input.at ? approvalTime(input.at) : now();
  if (Number.isNaN(at.getTime()) || at > new Date(now().getTime() + 5 * 60_000)) throw validationError([{ field: "approvalAt", code: "invalid_date" }]);
  return { method: input.method as Approval["method"], at: at.toISOString(), employeeId: actorId, note: input.note?.trim() || null };
}

/** R1: the customer approved the scope — method (in person, phone, SMS, app) and time. */
export async function recordScopeApproval(
  actor: Actor,
  visitId: string,
  input: { method: string; at?: string | null; note?: string | null; editReason?: string | null },
) {
  assertStaff(actor);
  const approval = parseApproval(input, actor.user.id);
  if (!approval) throw validationError([{ field: "approvalMethod", code: "required" }]);
  await db.transaction(async (tx) => {
    const { visit } = await lockVisit(tx, visitId);
    assertEditable(actor, visit, input.editReason);
    // A quote waiting in the app is the same decision, given another way: it is accepted too.
    const [open] = await tx
      .select({ id: quotes.id })
      .from(quotes)
      .where(and(eq(quotes.visitId, visitId), eq(quotes.type, "initial"), eq(quotes.status, "sent")))
      .limit(1);
    const scopeApproval = open ? { ...approval, quoteId: open.id } : approval;
    await tx.update(visits).set({ scopeApproval }).where(eq(visits.id, visitId));
    if (open) {
      await tx
        .update(quotes)
        .set({
          status: "accepted",
          decision: { by: actor.user.id, at: approval.at, method: approval.method as "phone" | "in_person" | "sms" | "app", note: approval.note ?? null },
          decidedAt: new Date(approval.at),
        })
        .where(eq(quotes.id, open.id));
    }
    // Agreed work: its reminders start now (and close the ones it supersedes).
    await syncVisitReminders(tx, visitId, actor.user.id);
    await recordAudit(tx, auditContext(actor), {
      entity: "visit",
      entityId: visitId,
      action: "scope_approval",
      before: visit.scopeApproval,
      after: scopeApproval,
      reason: input.editReason ?? null,
    });
  });
}

/** R3: a written reason when there is no diagnosis video. */
export async function setDiagnosisNoVideoReason(actor: Actor, visitId: string, reason: string) {
  assertStaff(actor);
  await db.transaction(async (tx) => {
    const { visit } = await lockVisit(tx, visitId);
    assertEditable(actor, visit);
    const value = reason.trim() || null;
    await tx.update(visits).set({ diagnosisNoVideoReason: value }).where(eq(visits.id, visitId));
    await recordAudit(tx, auditContext(actor), {
      entity: "visit",
      entityId: visitId,
      action: "diagnosis_no_video_reason",
      before: visit.diagnosisNoVideoReason,
      after: value,
    });
  });
}

export async function hasDiagnosisVideo(tx: Tx, visitId: string) {
  const [row] = await tx
    .select({ id: mediaAssets.id })
    .from(mediaAssets)
    .where(and(eq(mediaAssets.visitId, visitId), eq(mediaAssets.type, "video"), eq(mediaAssets.stage, "diagnosis"), ne(mediaAssets.status, "failed")))
    .limit(1);
  return !!row;
}

/**
 * R3 facts for leaving a diagnosis: was the car in diagnosis — now, or
 * before a stop in "Wstrzymane" — and is its video there.
 */
export async function diagnosisFacts(tx: Tx, visit: Pick<Visit, "id" | "status">) {
  const diagnosed =
    visit.status === "diagnosing" ||
    (
      await tx
        .select({ id: visitStatusChanges.id })
        .from(visitStatusChanges)
        .where(and(eq(visitStatusChanges.visitId, visit.id), eq(visitStatusChanges.to, "diagnosing")))
        .limit(1)
    ).length > 0;
  return { diagnosed, hasDiagnosisVideo: diagnosed ? await hasDiagnosisVideo(tx, visit.id) : false };
}

/** The optional steps of a zlecenie (settings "workflow", owner feedback 15.12.2026). */
export async function getFlow(conn: Parameters<typeof getSettings>[1] = db): Promise<Flow> {
  const w = await getSettings("workflow", conn);
  return { diagnosis: w.diagnosisStep, qualityCheck: w.qualityCheckStep };
}

async function pendingItemCount(tx: Tx, visitId: string) {
  const rows = await tx
    .select({ id: serviceItems.id })
    .from(serviceItems)
    .where(and(eq(serviceItems.visitId, visitId), eq(serviceItems.approvalStatus, "pending")));
  return rows.length;
}

// ------------------------------------------------------------- transitions

export async function changeStatus(
  actor: Actor,
  visitId: string,
  to: VisitStatus,
  input: { comment?: string | null; parts?: string | null; partsEta?: string | null } = {},
) {
  assertStaff(actor);
  if (input.partsEta && !DATE_RE.test(input.partsEta)) throw validationError([{ field: "partsEta", code: "invalid_date" }]);
  await db.transaction(async (tx) => {
    const { visit, vehicle } = await lockVisit(tx, visitId);
    if (visit.lockedAt || visit.isBackfill) throw new DomainError("visit_locked");
    const { intake } = await getSettings("checklists", tx);
    const flow = await getFlow(tx);
    const blocker = transitionBlocker({
      from: visit.status,
      to,
      requiredIntake: intake,
      checkedIntake: visit.intakeChecklist?.checked ?? [],
      hasScopeApproval: !!visit.scopeApproval,
      ...(AFTER_DIAGNOSIS.includes(to) ? await diagnosisFacts(tx, visit) : { diagnosed: false, hasDiagnosisVideo: false }),
      hasNoVideoReason: !!visit.diagnosisNoVideoReason?.trim(),
      pendingItems: to === "quality_check" || to === "ready" ? await pendingItemCount(tx, visitId) : 0,
      flow,
    });
    if (blocker) throw new DomainError(blocker, { from: visit.status, to });
    const comment = to === "waiting_parts" && input.parts ? [input.parts, input.comment].filter(Boolean).join(" — ") : input.comment;
    await tx
      .update(visits)
      .set({ status: to, ...(to === "cancelled" ? { lockedAt: now() } : {}) })
      .where(eq(visits.id, visitId));
    const changeId = await writeChange(tx, visitId, visit.status, to, actor.user.id, comment);
    await recordAudit(tx, auditContext(actor), {
      entity: "visit",
      entityId: visitId,
      action: "status",
      before: { status: visit.status },
      after: { status: to },
      reason: comment ?? null,
    });
    // Work that won't be done: its reminders close, and what it superseded opens again.
    if (to === "cancelled") await syncVisitReminders(tx, visitId, actor.user.id);
    if (to === "cancelled") {
      // Nothing is left to decide on a cancelled visit: quotes still waiting go with it.
      const withdrawn = await tx
        .update(quotes)
        .set({ status: "withdrawn" })
        .where(and(eq(quotes.visitId, visitId), eq(quotes.status, "sent")))
        .returning({ id: quotes.id });
      for (const q of withdrawn) {
        await recordAudit(tx, auditContext(actor), { entity: "quote", entityId: q.id, action: "withdraw", before: { status: "sent" }, after: { status: "withdrawn" }, reason: "visit_cancelled" });
      }
    }
    await notifyStatus(tx, { ...visit, status: to }, vehicle, to, changeId, actor.user.id, {
      parts: input.parts ?? null,
      partsEta: input.partsEta ?? null,
    });
  });
}

/**
 * R4 final quality check by an experienced person ("quality.check", owner
 * 02.11.2026): the admin-configured checklist plus the checker, who may have
 * done the work too. Passed → "ready"; otherwise back to "in_progress".
 */
export async function recordQualityCheck(actor: Actor, visitId: string, input: { checked: string[]; comment?: string | null }) {
  assertStaff(actor);
  return db.transaction(async (tx) => {
    const { visit, vehicle } = await lockVisit(tx, visitId);
    if (visit.status !== "quality_check") throw new DomainError("invalid_state");
    const blocker = qualityCheckBlocker({ canCheck: hasCapability(actor.user, "quality.check") });
    if (blocker) throw new DomainError(blocker);
    const { quality } = await getSettings("checklists", tx);
    const checked = input.checked.filter((c) => quality.includes(c));
    const passed = quality.every((q) => checked.includes(q));
    const qc = { checkedBy: actor.user.id, at: now().toISOString(), items: checked, passed, comment: input.comment?.trim() || null };
    const to: VisitStatus = passed ? "ready" : "in_progress";
    await tx.update(visits).set({ qualityCheck: qc, status: to }).where(eq(visits.id, visitId));
    const changeId = await writeChange(tx, visitId, "quality_check", to, actor.user.id, qc.comment);
    await recordAudit(tx, auditContext(actor), { entity: "visit", entityId: visitId, action: "quality_check", before: visit.qualityCheck, after: qc });
    if (passed) await notifyStatus(tx, { ...visit, status: to }, vehicle, to, changeId, actor.user.id);
    return { passed };
  });
}

/** An admin can override R4 with a logged reason (spec §4). */
export async function overrideQualityCheck(actor: Actor, visitId: string, reason: string) {
  assertAdmin(actor);
  if (!reason.trim()) throw new DomainError("reason_required");
  await db.transaction(async (tx) => {
    const { visit, vehicle } = await lockVisit(tx, visitId);
    if (visit.status !== "quality_check") throw new DomainError("invalid_state");
    const qc = {
      checkedBy: actor.user.id,
      at: now().toISOString(),
      items: [],
      passed: true,
      overrideBy: actor.user.id,
      overrideReason: reason.trim(),
    };
    await tx.update(visits).set({ qualityCheck: qc, status: "ready" }).where(eq(visits.id, visitId));
    const changeId = await writeChange(tx, visitId, "quality_check", "ready", actor.user.id, `Nadpisanie kontroli: ${reason.trim()}`);
    await recordAudit(tx, auditContext(actor), {
      entity: "visit",
      entityId: visitId,
      action: "quality_override",
      before: visit.qualityCheck,
      after: qc,
      reason: reason.trim(),
    });
    await notifyStatus(tx, { ...visit, status: "ready" }, vehicle, "ready", changeId, actor.user.id);
  });
}

/**
 * Handover (delivered): mileage out, R6 replaced parts shown, a summary for
 * the customer, final totals. The visit then locks and the customer gets a
 * thank-you message linking to the summary (spec §4).
 */
export async function handOver(
  actor: Actor,
  visitId: string,
  input: { mileageOut: { value: number; unit: "km" | "mi" }; partsShown: boolean; partsNotShownReason?: string | null; summary?: string | null },
) {
  assertStaff(actor);
  assertCapability(actor, "records.close");
  await db.transaction(async (tx) => {
    const { visit, vehicle } = await lockVisit(tx, visitId);
    if (visit.status !== "ready") throw new DomainError("invalid_state");
    const outKm = toKm(input.mileageOut.value, input.mileageOut.unit);
    if (!Number.isFinite(outKm) || outKm < 0 || (visit.mileageInKm != null && outKm < visit.mileageInKm)) {
      throw validationError([{ field: "mileageOut", code: "invalid_mileage" }]);
    }
    // R6 only while the admin asks for it (owner 15.12.2026: old parts follow the intake protocol instead).
    const { partsShownRequired } = await getSettings("checklists", tx);
    if (partsShownRequired) {
      const replaced = await tx
        .select({ id: serviceItems.id })
        .from(serviceItems)
        .where(and(eq(serviceItems.visitId, visitId), eq(serviceItems.kind, "replaced"), eq(serviceItems.approvalStatus, "approved")))
        .limit(1);
      const blocker = partsShownBlocker({
        hasReplacedItems: replaced.length > 0,
        partsShown: input.partsShown,
        notShownReason: input.partsNotShownReason ?? null,
      });
      if (blocker) throw new DomainError(blocker);
    }
    const at = now();
    const next = {
      status: "delivered" as const,
      deliveredAt: at,
      lockedAt: at,
      mileageOutKm: outKm,
      // Not asked (R6 off): nothing is recorded either way.
      partsShown: partsShownRequired || input.partsShown ? input.partsShown : null,
      partsNotShownReason: input.partsShown ? null : input.partsNotShownReason?.trim() || null,
      summaryForCustomer: input.summary?.trim() || null,
    };
    await tx.update(visits).set(next).where(eq(visits.id, visitId));
    await writeChange(tx, visitId, "ready", "delivered", actor.user.id, null);
    // The reminders booked for this visit are done.
    await syncVisitReminders(tx, visitId, actor.user.id);
    await addMileageReading(tx, { vehicleId: vehicle.id, ...input.mileageOut, source: "visit", visitId, actorId: actor.user.id });
    await recordAudit(tx, auditContext(actor), { entity: "visit", entityId: visitId, action: "handover", before: { status: visit.status }, after: next });
    await notifyCustomer(tx, {
      customerId: visit.customerId,
      templateKey: "visit_summary",
      vars: { pojazd: vehicleLabel(vehicle) },
      // "Terminy kolejnych przeglądów znajdziesz tutaj" — the link opens Terminy (owner 15.12.2026).
      path: "/terminy",
      scope: { type: "visit", visitId },
      senderId: actor.user.id,
    });
  });
}

/** Finish entering a past record: it locks like any closed visit. */
export async function closeBackfill(actor: Actor, visitId: string) {
  assertStaff(actor);
  await db.transaction(async (tx) => {
    const { visit } = await lockVisit(tx, visitId);
    if (!visit.isBackfill || visit.lockedAt) throw new DomainError("invalid_state");
    await tx.update(visits).set({ lockedAt: now() }).where(eq(visits.id, visitId));
    await recordAudit(tx, auditContext(actor), { entity: "visit", entityId: visitId, action: "backfill_closed" });
  });
}

export { lockVisit, writeChange };
