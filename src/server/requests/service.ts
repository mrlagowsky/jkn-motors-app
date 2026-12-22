import { and, asc, desc, eq, gte, inArray, isNotNull, isNull } from "drizzle-orm";
import { isBookingService, isRequestedDate, requestedDays, TIME_RE } from "@/lib/booking";
import { addDaysToDay, warsawDay, warsawTime } from "@/lib/calendar";
import { vehicleLabel } from "@/lib/vehicle";
import { recordAudit } from "../audit/log";
import { assertStaff, auditContext, type Actor } from "../authz/actor";
import { assertCustomerData } from "../authz/privacy";
import { appointmentVars, cancelAppointmentReminders, sendAppointmentMessages } from "../booking/messages";
import { appointmentFromRequest, bookingConfig, vehicleReminderIds } from "../booking/service";
import { now } from "../clock";
import { db, type Tx } from "../db/client";
import {
  appointments,
  campaigns,
  contactLogs,
  customerRequests,
  outboundMessages,
  recommendations,
  reminders,
  users,
  vehicles,
  visits,
  type RequestPayload,
  type RequestSlot,
} from "../db/schema";
import { ACTIVE_STATUSES } from "../visits/rules";
import { DomainError, validationError, type FieldIssue } from "../errors";
import { notifyCustomer } from "../notify/service";
import { scheduleReminderRun } from "../reminders/schedule";
import { getSettings } from "../settings/service";

/**
 * Customer requests (spec §8, §9, §11): appointment requests, questions,
 * "To już zrobione", deletion requests. Customers create them; staff assign,
 * confirm a date, answer and close them in "Do kontaktu".
 */

const UUID = /^[0-9a-f-]{36}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

type CustomerRequest = typeof customerRequests.$inferSelect;

function assertCustomer(actor: Actor) {
  if (actor.user.role !== "customer") throw new DomainError("forbidden");
}

/** Where messages about a request's date point (a booking made from it keeps the same link). */
const requestPath = (id: string) => `/terminy?wizyta=${id}`;

/** A date staff confirmed on an appointment request (outcome "booked"; "cancelled" once called off). */
export function hasConfirmedDate(r: Pick<CustomerRequest, "type" | "status" | "outcome" | "appointmentAt">) {
  return r.type === "appointment" && r.status === "closed" && r.outcome === "booked" && !!r.appointmentAt;
}

type DateFields = Pick<CustomerRequest, "type" | "status" | "outcome" | "appointmentAt" | "payload">;

/**
 * A date the workshop proposed instead of the customer's days and the
 * customer has not agreed to yet (owner 22.12.2026).
 */
export function isOpenProposal(r: DateFields) {
  return hasConfirmedDate(r) && !!r.payload.proposal && !r.payload.proposal.acceptedAt && r.appointmentAt! > now();
}

/**
 * Customers cancel or move a confirmed date up to `changeUntilHours` before it, as with bookings; later, they call.
 * A proposed date they never agreed to stays theirs to refuse until it comes.
 */
export function canCustomerChangeDate(r: DateFields, changeUntilHours: number) {
  return hasConfirmedDate(r) && (isOpenProposal(r) || r.appointmentAt!.getTime() - now().getTime() >= changeUntilHours * 3_600_000);
}

/** Up to 3 preferred days from today on, each with an hour or none; errors attach to the first day field of the form. */
function validSlots(input: { date: string; time?: string | null }[], issues: FieldIssue[]): RequestSlot[] {
  const today = warsawDay(now());
  const slots: RequestSlot[] = input.filter((s) => s.date).map((s) => ({ date: s.date, time: s.time || null }));
  if (slots.length === 0) issues.push({ field: "slot0", code: "slot_required" });
  if (slots.length > 3 || slots.some((s) => !DATE.test(s.date) || s.date < today || (s.time != null && !TIME_RE.test(s.time)))) {
    issues.push({ field: "slot0", code: "invalid_date" });
  }
  return slots;
}

async function ownVehicle(tx: Tx, customerId: string, vehicleId: string) {
  if (!UUID.test(vehicleId)) throw new DomainError("not_found");
  const [v] = await tx
    .select()
    .from(vehicles)
    .where(and(eq(vehicles.id, vehicleId), eq(vehicles.currentOwnerId, customerId)))
    .limit(1);
  if (!v) throw new DomainError("not_found");
  return v;
}

async function ownReminder(tx: Tx, customerId: string, reminderId: string) {
  if (!UUID.test(reminderId)) throw new DomainError("not_found");
  const [row] = await tx
    .select({ reminder: reminders })
    .from(reminders)
    .innerJoin(vehicles, eq(vehicles.id, reminders.vehicleId))
    .where(and(eq(reminders.id, reminderId), eq(vehicles.currentOwnerId, customerId)))
    .limit(1);
  if (!row) throw new DomainError("not_found");
  return row.reminder;
}

async function ownRecommendation(tx: Tx, customerId: string, recommendationId: string) {
  if (!UUID.test(recommendationId)) throw new DomainError("not_found");
  const [row] = await tx
    .select({ id: recommendations.id })
    .from(recommendations)
    .innerJoin(vehicles, eq(vehicles.id, recommendations.vehicleId))
    .where(and(eq(recommendations.id, recommendationId), eq(vehicles.currentOwnerId, customerId)))
    .limit(1);
  if (!row) throw new DomainError("not_found");
  return row;
}

export type AppointmentInput = {
  vehicleId: string;
  /** BOOKING_SERVICES keys; a request needs services or a description. */
  services?: string[];
  what?: string | null;
  reminderId?: string | null;
  /** Everything due on the car "Umów wizytę" came from (owner 22.12.2026); those of another car are dropped. */
  reminderIds?: string[];
  recommendationId?: string | null;
  campaignId?: string | null;
  /** Up to 3 days, each with an hour or none ("jeszcze nie wiem"). */
  slots: { date: string; time?: string | null }[];
  note?: string | null;
};

/** "Umów wizytę" (spec §8): car, what for, up to 3 preferred days with an hour or none, note. */
export async function createAppointmentRequest(actor: Actor, input: AppointmentInput) {
  assertCustomer(actor);
  const issues: FieldIssue[] = [];
  const what = input.what?.trim() ?? "";
  const services = [...new Set((input.services ?? []).filter(isBookingService))];
  if (!what && services.length === 0) issues.push({ field: "services", code: "services_required" });
  const slots = validSlots(input.slots, issues);
  if (issues.length) throw validationError(issues);
  return db.transaction(async (tx) => {
    const vehicle = await ownVehicle(tx, actor.user.id, input.vehicleId);
    const reminderIds: string[] = [];
    if (input.reminderId) {
      const r = await ownReminder(tx, actor.user.id, input.reminderId);
      if (r.vehicleId !== vehicle.id) throw new DomainError("not_found");
      reminderIds.push(r.id);
    }
    for (const id of await vehicleReminderIds(tx, vehicle.id, input.reminderIds ?? [])) if (!reminderIds.includes(id)) reminderIds.push(id);
    let recommendationId: string | null = null;
    if (input.recommendationId) {
      const [rec] = await tx
        .select({ id: recommendations.id })
        .from(recommendations)
        .where(and(eq(recommendations.id, input.recommendationId), eq(recommendations.vehicleId, vehicle.id)))
        .limit(1);
      if (!rec) throw new DomainError("not_found");
      recommendationId = rec.id;
    }
    let campaignId: string | null = null;
    if (input.campaignId && UUID.test(input.campaignId)) {
      const [c] = await tx.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.id, input.campaignId)).limit(1);
      campaignId = c?.id ?? null;
    }
    const source = campaignId ? "campaign" : reminderIds.length ? "reminder" : recommendationId ? "recommendation" : "app";
    const payload: RequestPayload = { what: what || null, services, reminderIds, recommendationId, slots, note: input.note?.trim() || null };
    const [row] = await tx
      .insert(customerRequests)
      .values({
        customerId: actor.user.id,
        vehicleId: vehicle.id,
        type: "appointment",
        source,
        sourceId: campaignId ?? reminderIds[0] ?? recommendationId,
        payload,
        createdBy: actor.user.id,
      })
      .returning();
    await recordAudit(tx, auditContext(actor), { entity: "request", entityId: row.id, action: "create", after: { type: "appointment", source } });
    return row;
  });
}

/** "Mam pytanie" (spec §8): reaches the staff inbox. */
export async function askQuestion(actor: Actor, input: { question: string; vehicleId?: string | null }) {
  assertCustomer(actor);
  const question = input.question.trim();
  if (!question) throw validationError([{ field: "question", code: "required" }]);
  if (question.length > 2000) throw validationError([{ field: "question", code: "too_long_2000" }]);
  return db.transaction(async (tx) => {
    const vehicle = input.vehicleId ? await ownVehicle(tx, actor.user.id, input.vehicleId) : null;
    const [row] = await tx
      .insert(customerRequests)
      .values({ customerId: actor.user.id, vehicleId: vehicle?.id ?? null, type: "question", payload: { question }, createdBy: actor.user.id })
      .returning();
    await recordAudit(tx, auditContext(actor), { entity: "request", entityId: row.id, action: "create", after: { type: "question" } });
    return row;
  });
}

/** "To już zrobione" (spec §8): messages stop; staff are told and update the record. */
export async function reportDoneElsewhere(actor: Actor, reminderId: string, note?: string | null) {
  assertCustomer(actor);
  await db.transaction(async (tx) => {
    const r = await ownReminder(tx, actor.user.id, reminderId);
    await tx.update(reminders).set({ customerReportedDoneAt: now() }).where(eq(reminders.id, r.id));
    const [row] = await tx
      .insert(customerRequests)
      .values({
        customerId: actor.user.id,
        vehicleId: r.vehicleId,
        type: "done_elsewhere",
        source: "reminder",
        sourceId: r.id,
        payload: { what: r.title, reminderIds: [r.id], note: note?.trim() || null },
        createdBy: actor.user.id,
      })
      .returning();
    await recordAudit(tx, auditContext(actor), { entity: "request", entityId: row.id, action: "create", after: { type: "done_elsewhere", reminderId: r.id } });
  });
}

/** "Przypomnij za miesiąc" (customer) or snooze from the call list (staff). */
export async function snoozeReminder(actor: Actor, reminderId: string) {
  const { snoozeDays } = await getSettings("reminders");
  if (actor.user.role !== "customer") assertStaff(actor);
  if (!UUID.test(reminderId)) throw new DomainError("not_found");
  await db.transaction(async (tx) => {
    const r =
      actor.user.role === "customer"
        ? await ownReminder(tx, actor.user.id, reminderId)
        : (await tx.select().from(reminders).where(eq(reminders.id, reminderId)).limit(1))[0];
    if (!r) throw new DomainError("not_found");
    const until = addDaysToDay(warsawDay(now()), snoozeDays);
    await tx.update(reminders).set({ snoozedUntil: until }).where(eq(reminders.id, r.id));
    await recordAudit(tx, auditContext(actor), { entity: "reminder", entityId: r.id, action: "snooze", after: { until } });
    await scheduleReminderRun(tx, r.vehicleId);
  });
}

/** "Nie teraz" on a recommendation: off the call list for a month. */
export async function snoozeRecommendation(actor: Actor, recommendationId: string) {
  assertCustomer(actor);
  const { snoozeDays } = await getSettings("reminders");
  await db.transaction(async (tx) => {
    const row = await ownRecommendation(tx, actor.user.id, recommendationId);
    const until = addDaysToDay(warsawDay(now()), snoozeDays);
    await tx.update(recommendations).set({ snoozedUntil: until }).where(eq(recommendations.id, row.id));
    await recordAudit(tx, auditContext(actor), { entity: "recommendation", entityId: row.id, action: "snooze", after: { until } });
  });
}

/** Account deletion request from Konto; an admin anonymises the customer (RODO tools). */
export async function requestDeletion(actor: Actor) {
  assertCustomer(actor);
  const [open] = await db
    .select({ id: customerRequests.id })
    .from(customerRequests)
    .where(and(eq(customerRequests.customerId, actor.user.id), eq(customerRequests.type, "deletion"), inArray(customerRequests.status, ["new", "in_progress"])))
    .limit(1);
  if (open) return open;
  return db.transaction(async (tx) => {
    const [row] = await tx.insert(customerRequests).values({ customerId: actor.user.id, type: "deletion", createdBy: actor.user.id }).returning();
    await recordAudit(tx, auditContext(actor), { entity: "request", entityId: row.id, action: "create", after: { type: "deletion" } });
    return row;
  });
}

/** The customer's own requests (Terminy, Wiadomości). */
export async function requestsOfCustomer(actor: Actor) {
  assertCustomer(actor);
  return db.select().from(customerRequests).where(eq(customerRequests.customerId, actor.user.id));
}

/** One of the customer's own requests ("Poproś o inny termin"); anyone else's is "not found". */
export async function requestOfCustomer(actor: Actor, id: string) {
  assertCustomer(actor);
  if (!UUID.test(id)) throw new DomainError("not_found");
  const [row] = await db
    .select()
    .from(customerRequests)
    .where(and(eq(customerRequests.id, id), eq(customerRequests.customerId, actor.user.id)))
    .limit(1);
  if (!row) throw new DomainError("not_found");
  return row;
}

// ------------------------------------------------------------------ staff

async function lockRequest(tx: Tx, id: string) {
  if (!UUID.test(id)) throw new DomainError("not_found");
  const [row] = await tx.select().from(customerRequests).where(eq(customerRequests.id, id)).for("update").limit(1);
  if (!row) throw new DomainError("not_found");
  return row;
}

export async function getRequestForStaff(actor: Actor, id: string) {
  assertStaff(actor);
  if (!UUID.test(id)) throw new DomainError("not_found");
  const [row] = await db
    .select({ request: customerRequests, customer: { id: users.id, firstName: users.firstName, lastName: users.lastName, phone: users.phone, email: users.email } })
    .from(customerRequests)
    .innerJoin(users, eq(users.id, customerRequests.customerId))
    .where(eq(customerRequests.id, id))
    .limit(1);
  if (!row) throw new DomainError("not_found");
  const vehicle = row.request.vehicleId ? (await db.select().from(vehicles).where(eq(vehicles.id, row.request.vehicleId)).limit(1))[0] ?? null : null;
  // With online booking on, a confirmed date also took a bay: the Terminarz shows it as a booking.
  const [booking] = await db
    .select({ id: appointments.id, status: appointments.status })
    .from(appointments)
    .where(eq(appointments.requestId, id))
    .orderBy(desc(appointments.createdAt))
    .limit(1);
  return { ...row, vehicle, booking: booking ?? null };
}

export async function assignRequest(actor: Actor, id: string, employeeId: string | null) {
  assertStaff(actor);
  await db.transaction(async (tx) => {
    const before = await lockRequest(tx, id);
    if (employeeId) {
      const [u] = await tx.select({ role: users.role }).from(users).where(eq(users.id, employeeId)).limit(1);
      if (!u || u.role === "customer") throw validationError([{ field: "assignedTo", code: "invalid" }]);
    }
    await tx
      .update(customerRequests)
      .set({ assignedTo: employeeId, status: before.status === "new" ? "in_progress" : before.status })
      .where(eq(customerRequests.id, id));
    await recordAudit(tx, auditContext(actor), { entity: "request", entityId: id, action: "assign", before: { assignedTo: before.assignedTo }, after: { assignedTo: employeeId } });
  });
}

/** Bookings made from a request that still hold a bay, or whose car came in on them. */
async function heldBookings(tx: Tx, requestId: string) {
  return tx
    .select()
    .from(appointments)
    .where(and(eq(appointments.requestId, requestId), inArray(appointments.status, ["scheduled", "checked_in"])))
    .for("update");
}

/** Their bays free up; a car already in on one keeps its date. */
async function cancelBookings(tx: Tx, actor: Actor, held: (typeof appointments.$inferSelect)[], reason: string | null) {
  if (held.some((a) => a.status === "checked_in")) throw new DomainError("invalid_state");
  for (const a of held) {
    await tx
      .update(appointments)
      .set({ status: "cancelled", cancelledAt: now(), cancelledBy: actor.user.id, cancelReason: reason })
      .where(eq(appointments.id, a.id));
    await recordAudit(tx, auditContext(actor), { entity: "appointment", entityId: a.id, action: "cancel", before: { status: a.status }, after: { status: "cancelled" }, reason });
  }
}

/**
 * The confirmed date is off: a booking made from it frees its bay, the
 * day-before SMS is withdrawn, and the reminders it booked and its
 * recommendation open again (the engine recomputes them).
 */
async function releaseDate(tx: Tx, actor: Actor, r: CustomerRequest, reason: string | null) {
  const held = await heldBookings(tx, r.id);
  await cancelBookings(tx, actor, held, reason);
  const holds = [`request:${r.id}`, ...held.map((a) => `appointment:${a.id}`)];
  const reopened = await tx
    .update(reminders)
    .set({ state: "upcoming", closedReason: null })
    .where(and(eq(reminders.state, "booked"), inArray(reminders.closedReason, holds)))
    .returning({ vehicleId: reminders.vehicleId });
  if (r.payload.recommendationId) {
    // Not one an item on a visit has scheduled.
    await tx
      .update(recommendations)
      .set({ status: "open" })
      .where(and(eq(recommendations.id, r.payload.recommendationId), eq(recommendations.status, "scheduled"), isNull(recommendations.resolvedByItemId)));
  }
  for (const vehicleId of new Set(reopened.map((x) => x.vehicleId))) await scheduleReminderRun(tx, vehicleId);
  await cancelAppointmentReminders(tx, r.customerId, requestPath(r.id));
}

export type ConfirmResult = "confirmed" | "moved" | "unchanged";

/**
 * Confirm a date for an appointment request (spec §8): the customer gets the
 * date with an "Add to calendar" link, the reminders it covers are booked,
 * and a reminder goes out the day before at 10:00 (quiet hours apply).
 * On a date already confirmed it moves it ("Przesuń termin"): its booking and
 * day-before SMS are replaced; the same date again (a second click, a
 * colleague at the same time) changes and sends nothing. A cancelled date can
 * be confirmed anew; a request closed any other way stays closed.
 */
export async function confirmAppointment(actor: Actor, id: string, input: { day: string; time: string }): Promise<ConfirmResult> {
  assertStaff(actor);
  const at = validAppointmentAt(input);
  return db.transaction((tx) => confirmInTx(tx, actor, id, input, at));
}

/** A day and an hour staff typed, not in the past. */
function validAppointmentAt(input: { day: string; time: string }) {
  if (!DATE.test(input.day) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.time)) throw validationError([{ field: "appointmentAt", code: "invalid_date" }]);
  const at = warsawTime(input.day, input.time);
  if (at < now()) throw validationError([{ field: "appointmentAt", code: "invalid_date" }]);
  return at;
}

export type StaffDateInput = { vehicleId: string; services?: string[]; what?: string | null; note?: string | null; day: string; time: string };

/**
 * "Umów wizytę" by the office for a customer who called (owner 22.12.2026),
 * while the Terminarz with bays is off: a request in the customer's name with
 * the date confirmed at once. From there it is a confirmed date like any
 * other — the customer gets it with "Dodaj do kalendarza" and the day-before
 * SMS, it is among the planned arrivals and in the customer's Terminy, and the
 * check-in links it. Moved or cancelled on the request's page.
 */
export async function bookDateForCustomer(actor: Actor, input: StaffDateInput) {
  // The office books in a customer's name and messages them (the workshop view never opens the form).
  assertCustomerData(actor);
  const issues: FieldIssue[] = [];
  const what = input.what?.trim().slice(0, 500) ?? "";
  const services = [...new Set((input.services ?? []).filter(isBookingService))];
  if (!what && services.length === 0) issues.push({ field: "services", code: "services_required" });
  if (issues.length) throw validationError(issues);
  const at = validAppointmentAt(input);
  if (!UUID.test(input.vehicleId)) throw new DomainError("not_found");
  return db.transaction(async (tx) => {
    const [vehicle] = await tx.select().from(vehicles).where(eq(vehicles.id, input.vehicleId)).limit(1);
    if (!vehicle || vehicle.status === "archived") throw new DomainError("not_found");
    if (!vehicle.currentOwnerId) throw new DomainError("vehicle_no_owner");
    const payload: RequestPayload = {
      what: what || null,
      services,
      reminderIds: [],
      recommendationId: null,
      // The date agreed on the phone is the customer's own choice: never shown as "another date than asked for".
      slots: [{ date: input.day, time: input.time }],
      note: input.note?.trim().slice(0, 2000) || null,
    };
    const [row] = await tx
      .insert(customerRequests)
      .values({
        customerId: vehicle.currentOwnerId,
        vehicleId: vehicle.id,
        type: "appointment",
        source: "staff",
        payload,
        status: "in_progress",
        assignedTo: actor.user.id,
        createdBy: actor.user.id,
      })
      .returning();
    await recordAudit(tx, auditContext(actor), { entity: "request", entityId: row.id, action: "create", after: { type: "appointment", source: "staff", vehicleId: vehicle.id } });
    await confirmInTx(tx, actor, row.id, input, at);
    return row;
  });
}

/** The next date confirmed on a request for this car, still ahead (vehicle page, when the Terminarz is off). */
export async function nextConfirmedDateForVehicle(actor: Actor, vehicleId: string) {
  assertStaff(actor);
  if (!UUID.test(vehicleId)) return null;
  const [row] = await db
    .select()
    .from(customerRequests)
    .where(
      and(
        eq(customerRequests.vehicleId, vehicleId),
        eq(customerRequests.type, "appointment"),
        eq(customerRequests.status, "closed"),
        eq(customerRequests.outcome, "booked"),
        gte(customerRequests.appointmentAt, now()),
      ),
    )
    .orderBy(asc(customerRequests.appointmentAt))
    .limit(1);
  return row ?? null;
}

async function confirmInTx(tx: Tx, actor: Actor, id: string, input: { day: string; time: string }, at: Date): Promise<ConfirmResult> {
  const before = await lockRequest(tx, id);
  if (before.type !== "appointment" || !before.vehicleId) throw new DomainError("invalid_state");
  const moving = hasConfirmedDate(before);
  if (before.status === "closed" && !moving && before.outcome !== "cancelled") throw new DomainError("invalid_state");
  if (moving && before.appointmentAt!.getTime() === at.getTime()) return "unchanged";
  if (moving) {
    const held = await heldBookings(tx, id);
    // Online booking switched off since the date took a bay: the booking can't be moved (nor in the Terminarz).
    if (held.length && !(await bookingConfig(tx)).enabled) throw new DomainError("invalid_state");
    // The new date takes a bay of its own.
    await cancelBookings(tx, actor, held, null);
  }
  const [vehicle] = await tx.select().from(vehicles).where(eq(vehicles.id, before.vehicleId)).limit(1);
  // The car was detached or moved to someone else since the request: no date for the earlier owner.
  if (!vehicle?.currentOwnerId) throw new DomainError("vehicle_no_owner");
  if (vehicle.currentOwnerId !== before.customerId) throw new DomainError("invalid_state");
  // With online booking on, the date also takes a bay in the Terminarz.
  await appointmentFromRequest(
    tx,
    actor,
    {
      id,
      customerId: before.customerId,
      vehicleId: before.vehicleId,
      services: before.payload.services ?? [],
      what: before.payload.what ?? "",
      note: before.payload.note ?? null,
      reminderIds: before.payload.reminderIds ?? [],
      recommendationId: before.payload.recommendationId ?? null,
    },
    input,
  );
  // Answering the request with none of the customer's days (owner 22.12.2026): the customer is told
  // their date is taken and gets this one as the workshop's proposal, to confirm or answer with other
  // days. A date staff move later, or give again after cancelling (both often at the customer's
  // call), is just the new date.
  const slots = before.payload.slots ?? [];
  const proposal = before.status !== "closed" && !isRequestedDate(slots, input) ? { requested: requestedDays(slots), acceptedAt: null } : null;
  await tx
    .update(customerRequests)
    .set({
      appointmentAt: at,
      confirmedBy: actor.user.id,
      status: "closed",
      outcome: "booked",
      closedAt: now(),
      closedBy: actor.user.id,
      payload: { ...before.payload, proposal },
    })
    .where(eq(customerRequests.id, id));
  const reminderIds = before.payload.reminderIds ?? [];
  if (reminderIds.length) {
    // Not those closed meanwhile (done, dismissed): a date doesn't bring them back.
    await tx
      .update(reminders)
      .set({ state: "booked", closedReason: `request:${id}` })
      .where(and(inArray(reminders.id, reminderIds), inArray(reminders.state, ["upcoming", "due_soon", "due", "overdue", "booked"])));
  }
  if (before.payload.recommendationId) {
    await tx
      .update(recommendations)
      .set({ status: "scheduled" })
      .where(and(eq(recommendations.id, before.payload.recommendationId), eq(recommendations.status, "open")));
  }
  // A moved date replaces the earlier day-before SMS (same link).
  await sendAppointmentMessages(tx, {
    customerId: before.customerId,
    vehicleId: before.vehicleId,
    day: input.day,
    time: input.time,
    path: requestPath(id),
    senderId: actor.user.id,
    proposedInsteadOf: proposal?.requested ?? null,
  });
  await recordAudit(tx, auditContext(actor), {
    entity: "request",
    entityId: id,
    action: moving ? "reschedule" : "confirm",
    before: before.appointmentAt ? { appointmentAt: before.appointmentAt.toISOString(), outcome: before.outcome } : undefined,
    after: { appointmentAt: at.toISOString(), ...(proposal ? { proposedInsteadOf: proposal.requested } : {}) },
  });
  await scheduleReminderRun(tx, vehicle.id);
  return moving ? "moved" : "confirmed";
}

/**
 * "Pasuje mi" on a date the workshop proposed instead of the customer's own
 * (owner 22.12.2026): recorded on the request, so the office sees the
 * customer agreed. Answering with other days is "Poproś o inny termin".
 */
export async function acceptProposedDate(actor: Actor, id: string) {
  assertCustomer(actor);
  await db.transaction(async (tx) => {
    const before = await lockRequest(tx, id);
    if (before.customerId !== actor.user.id) throw new DomainError("not_found");
    if (hasConfirmedDate(before) && before.payload.proposal?.acceptedAt) return;
    if (!isOpenProposal(before)) throw new DomainError("invalid_state");
    const acceptedAt = now().toISOString();
    await tx
      .update(customerRequests)
      .set({ payload: { ...before.payload, proposal: { requested: before.payload.proposal!.requested, acceptedAt } } })
      .where(eq(customerRequests.id, id));
    await recordAudit(tx, auditContext(actor), {
      entity: "request",
      entityId: id,
      action: "accept_date",
      after: { appointmentAt: before.appointmentAt!.toISOString(), acceptedAt },
    });
  });
}

/**
 * "Odwołaj termin" — by staff (the customer called, the workshop can't make
 * it, the car never came) or by the customer in Terminy up to
 * `changeUntilHours` before the date. The request stays closed as
 * "cancelled" (staff can confirm a new date on it). Staff choose whether the
 * customer is told; a date already past is never announced.
 */
export async function cancelConfirmedDate(actor: Actor, id: string, input: { reason?: string | null; notify?: boolean } = {}) {
  const customer = actor.user.role === "customer";
  if (!customer) assertStaff(actor);
  const why = input.reason?.trim().slice(0, 500) || null;
  await db.transaction(async (tx) => {
    const before = await lockRequest(tx, id);
    // Customers only ever see their own requests.
    if (customer && before.customerId !== actor.user.id) throw new DomainError("not_found");
    if (!hasConfirmedDate(before)) throw new DomainError("invalid_state");
    if (customer && !canCustomerChangeDate(before, (await getSettings("booking", tx)).changeUntilHours)) throw new DomainError("too_late_to_change");
    await releaseDate(tx, actor, before, why);
    await tx.update(customerRequests).set({ outcome: "cancelled", closedAt: now(), closedBy: actor.user.id }).where(eq(customerRequests.id, id));
    const notify = !customer && input.notify !== false && before.appointmentAt! > now();
    if (notify) {
      const [person] = await tx.select({ firstName: users.firstName }).from(users).where(eq(users.id, before.customerId)).limit(1);
      const [vehicle] = before.vehicleId ? await tx.select().from(vehicles).where(eq(vehicles.id, before.vehicleId)).limit(1) : [];
      await notifyCustomer(tx, {
        customerId: before.customerId,
        templateKey: "appointment_cancelled",
        vars: { imię: person?.firstName ?? "", data: appointmentVars(before.appointmentAt!).data, pojazd: vehicle ? vehicleLabel(vehicle) : "", powód: why },
        path: "/umow",
        scope: { type: "garage" },
        choice: "auto",
        senderId: actor.user.id,
      });
    }
    await recordAudit(tx, auditContext(actor), {
      entity: "request",
      entityId: id,
      action: "cancel_date",
      before: { appointmentAt: before.appointmentAt!.toISOString(), outcome: before.outcome },
      after: { outcome: "cancelled", notified: notify },
      reason: why,
    });
  });
}

/**
 * "Poproś o inny termin" (Terminy, up to `changeUntilHours` before the date):
 * the confirmed date is released and the request waits in "Do kontaktu"
 * again with the new preferred days; the old date stays on it for staff. A
 * date that took a bay is changed as a booking instead.
 */
export async function askForNewDate(actor: Actor, id: string, input: { slots: { date: string; time?: string | null }[]; note?: string | null }) {
  assertCustomer(actor);
  const issues: FieldIssue[] = [];
  const slots = validSlots(input.slots, issues);
  if (issues.length) throw validationError(issues);
  const note = input.note?.trim().slice(0, 2000) || null;
  await db.transaction(async (tx) => {
    const before = await lockRequest(tx, id);
    if (before.customerId !== actor.user.id) throw new DomainError("not_found");
    if (!hasConfirmedDate(before) || (await heldBookings(tx, id)).length) throw new DomainError("invalid_state");
    if (!canCustomerChangeDate(before, (await getSettings("booking", tx)).changeUntilHours)) throw new DomainError("too_late_to_change");
    await releaseDate(tx, actor, before, null);
    await tx
      .update(customerRequests)
      .set({
        status: before.assignedTo ? "in_progress" : "new",
        outcome: null,
        closedAt: null,
        closedBy: null,
        // A proposed date answered with other days: the proposal is over.
        payload: { ...before.payload, slots, note: note ?? before.payload.note ?? null, proposal: null },
      })
      .where(eq(customerRequests.id, id));
    await recordAudit(tx, auditContext(actor), {
      entity: "request",
      entityId: id,
      action: "ask_new_date",
      before: { appointmentAt: before.appointmentAt!.toISOString(), slots: before.payload.slots ?? [], note: before.payload.note ?? null },
      after: { slots, note },
    });
  });
}

/**
 * The car came in for a date confirmed on this request — on the day, or
 * earlier (owner feedback 15.12.2026: booked for 16.12 at 9:00, brought on
 * 15.12 at 15:00). The date is fulfilled: outcome "arrived" with the zlecenie,
 * so the customer no longer sees it ahead in Terminy, staff no longer see it
 * among the planned arrivals, and the day-before SMS is withdrawn. The
 * reminders the date booked stay booked (the visit closes them). Runs inside
 * the check-in's transaction, or on its own ("Połącz ze zleceniem").
 */
export async function attachRequestDate(tx: Tx, requestId: string, vehicleId: string, visitId: string) {
  const r = await lockRequest(tx, requestId);
  if (r.vehicleId !== vehicleId || !hasConfirmedDate(r)) throw new DomainError("invalid_state");
  // A date that took a bay is a booking: that one is linked instead.
  if ((await heldBookings(tx, requestId)).length) throw new DomainError("invalid_state");
  await tx
    .update(customerRequests)
    .set({ outcome: "arrived", payload: { ...r.payload, visitId } })
    .where(eq(customerRequests.id, requestId));
  await cancelAppointmentReminders(tx, r.customerId, requestPath(r.id));
  return r;
}

/**
 * The confirmed date a live check-in is for (no booking took it): the one
 * opened from the arrivals (?prosba=), otherwise the car's confirmed date from
 * booking.checkInAttachDays back (missed) to as many days ahead (the car came
 * early) — the nearest one. The check-in screen names it and offers "Nie łącz".
 */
export async function requestDateForCheckIn(vehicleId: string, requestId: string | null) {
  if (!UUID.test(vehicleId)) return null;
  const { checkInAttachDays } = await getSettings("booking");
  const today = warsawDay(now());
  const rows = await db
    .select()
    .from(customerRequests)
    .where(
      and(
        eq(customerRequests.vehicleId, vehicleId),
        eq(customerRequests.type, "appointment"),
        eq(customerRequests.status, "closed"),
        eq(customerRequests.outcome, "booked"),
        isNotNull(customerRequests.appointmentAt),
        requestId && UUID.test(requestId) ? eq(customerRequests.id, requestId) : undefined,
      ),
    );
  const held = rows.length
    ? new Set(
        (await db.select({ requestId: appointments.requestId }).from(appointments).where(inArray(appointments.requestId, rows.map((r) => r.id)))).map(
          (a) => a.requestId,
        ),
      )
    : new Set<string | null>();
  const from = addDaysToDay(today, -checkInAttachDays);
  const to = addDaysToDay(today, checkInAttachDays);
  const candidates = rows
    .filter((r) => !held.has(r.id))
    .filter((r) => {
      const day = warsawDay(r.appointmentAt!);
      return (requestId && r.id === requestId) || (day >= from && day <= to);
    })
    .sort((a, b) => Math.abs(a.appointmentAt!.getTime() - now().getTime()) - Math.abs(b.appointmentAt!.getTime() - now().getTime()));
  return candidates[0] ?? null;
}

/**
 * "Połącz ze zleceniem" on a confirmed date: the car is already in (checked
 * in without the date), so the date is marked as fulfilled by that zlecenie.
 */
export async function attachRequestToActiveVisit(actor: Actor, requestId: string) {
  assertStaff(actor);
  return db.transaction(async (tx) => {
    const r = await lockRequest(tx, requestId);
    if (!r.vehicleId) throw new DomainError("invalid_state");
    const [active] = await tx
      .select({ id: visits.id, number: visits.number })
      .from(visits)
      .where(and(eq(visits.vehicleId, r.vehicleId), inArray(visits.status, ACTIVE_STATUSES), eq(visits.isBackfill, false)))
      .orderBy(desc(visits.checkedInAt))
      .limit(1);
    if (!active) throw new DomainError("invalid_state");
    await attachRequestDate(tx, r.id, r.vehicleId, active.id);
    await recordAudit(tx, auditContext(actor), {
      entity: "request",
      entityId: r.id,
      action: "attach_visit",
      before: { outcome: r.outcome },
      after: { outcome: "arrived", visitId: active.id, number: active.number },
    });
    return active;
  });
}

/** One-shot written answer to a question (threaded chat is release 2). */
export async function answerQuestion(actor: Actor, id: string, answer: string) {
  assertStaff(actor);
  const text = answer.trim();
  if (!text) throw validationError([{ field: "answer", code: "required" }]);
  await db.transaction(async (tx) => {
    const before = await lockRequest(tx, id);
    if (before.type !== "question") throw new DomainError("invalid_state");
    const [customer] = await tx.select().from(users).where(eq(users.id, before.customerId)).limit(1);
    await tx
      .update(customerRequests)
      .set({ answer: text, answeredAt: now(), status: "closed", outcome: "answered", closedAt: now(), closedBy: actor.user.id })
      .where(eq(customerRequests.id, id));
    await notifyCustomer(tx, {
      customerId: before.customerId,
      templateKey: "question_answered",
      vars: { imię: customer?.firstName ?? "", odpowiedź: text },
      path: "/wiadomosci",
      scope: { type: "garage" },
      choice: "auto",
      senderId: actor.user.id,
    });
    await recordAudit(tx, auditContext(actor), { entity: "request", entityId: id, action: "answer" });
  });
}

/** Close any request with an outcome ("done elsewhere" also closes its reminders as done). */
export async function closeRequest(actor: Actor, id: string, outcome: string) {
  assertStaff(actor);
  const text = outcome.trim();
  if (!text) throw validationError([{ field: "outcome", code: "required" }]);
  await db.transaction(async (tx) => {
    const before = await lockRequest(tx, id);
    await tx
      .update(customerRequests)
      .set({ status: "closed", outcome: text, closedAt: now(), closedBy: actor.user.id })
      .where(eq(customerRequests.id, id));
    if (before.type === "done_elsewhere" && before.payload.reminderIds?.length) {
      // Only while it still carries the customer's report: a due date renewed since (new inspection date) stays open.
      await tx.update(reminders).set({ state: "done", closedReason: `done_elsewhere:${id}` }).where(and(inArray(reminders.id, before.payload.reminderIds), isNotNull(reminders.customerReportedDoneAt)));
    }
    await recordAudit(tx, auditContext(actor), { entity: "request", entityId: id, action: "close", after: { outcome: text } });
  });
}

// ------------------------------------------------------------ call list

export type ContactOutcome = (typeof contactLogs.$inferSelect)["outcome"];

/**
 * Log a call (spec §5): booked, call back, declined, no answer — the
 * reminder or recommendation follows the outcome; "no answer" lets a VIP's
 * automatic message go out.
 */
export async function logContact(
  actor: Actor,
  input: {
    customerId: string;
    reminderId?: string | null;
    recommendationId?: string | null;
    type?: "call" | "sms" | "email" | "in_person";
    outcome: ContactOutcome;
    note?: string | null;
    callbackOn?: string | null;
  },
) {
  assertStaff(actor);
  if (!["booked", "call_back", "declined", "no_answer", "done", "other"].includes(input.outcome)) throw validationError([{ field: "outcome", code: "invalid" }]);
  if (input.outcome === "call_back" && (!input.callbackOn || !DATE.test(input.callbackOn))) throw validationError([{ field: "callbackOn", code: "required" }]);
  if (input.outcome === "declined" && !input.note?.trim()) throw validationError([{ field: "note", code: "required" }]);
  if (!UUID.test(input.customerId)) throw new DomainError("not_found");
  await db.transaction(async (tx) => {
    const [customer] = await tx.select({ id: users.id }).from(users).where(and(eq(users.id, input.customerId), eq(users.role, "customer"))).limit(1);
    if (!customer) throw new DomainError("not_found");
    let vehicleId: string | null = null;
    // The reminder or recommendation must be on one of this customer's cars.
    if (input.reminderId) {
      const r = await ownReminder(tx, input.customerId, input.reminderId);
      vehicleId = r.vehicleId;
      const state = input.outcome === "booked" ? "booked" : input.outcome === "declined" ? "dismissed" : input.outcome === "done" ? "done" : null;
      if (state) {
        await tx
          .update(reminders)
          .set({ state, closedReason: input.outcome === "declined" ? `declined: ${input.note!.trim()}` : `contact:${input.outcome}` })
          .where(eq(reminders.id, r.id));
      }
    }
    if (input.recommendationId) {
      await ownRecommendation(tx, input.customerId, input.recommendationId);
      const status = input.outcome === "booked" ? "scheduled" : input.outcome === "declined" ? "declined" : input.outcome === "done" ? "done" : null;
      if (status) {
        await tx
          .update(recommendations)
          .set({ status, declinedReason: status === "declined" ? input.note!.trim() : null })
          .where(eq(recommendations.id, input.recommendationId));
      }
    }
    const [log] = await tx
      .insert(contactLogs)
      .values({
        customerId: input.customerId,
        employeeId: actor.user.id,
        type: input.type ?? "call",
        outcome: input.outcome,
        note: input.note?.trim() || null,
        reminderId: input.reminderId ?? null,
        recommendationId: input.recommendationId ?? null,
        // "Nie odebrał(a)" with a date counts as a call-back too (owner 15.12.2026): the row moves to "Zaplanowane".
        callbackOn:
          input.outcome === "call_back" || (input.outcome === "no_answer" && input.callbackOn && DATE.test(input.callbackOn)) ? input.callbackOn : null,
        at: now(),
        createdBy: actor.user.id,
      })
      .returning();
    await recordAudit(tx, auditContext(actor), { entity: "contact", entityId: log.id, action: "log", after: { outcome: input.outcome, reminderId: input.reminderId, recommendationId: input.recommendationId } });
    if (vehicleId) await scheduleReminderRun(tx, vehicleId);
  });
}

/** Assign a reminder or urgent recommendation on the call list. */
export async function assignCallRow(actor: Actor, kind: "reminder" | "recommendation", id: string, employeeId: string | null) {
  assertStaff(actor);
  if (!UUID.test(id) || (employeeId && !UUID.test(employeeId))) throw new DomainError("not_found");
  await db.transaction(async (tx) => {
    const table = kind === "reminder" ? reminders : recommendations;
    const [row] = await tx.update(table).set({ assignedTo: employeeId }).where(eq(table.id, id)).returning({ id: table.id });
    if (!row) throw new DomainError("not_found");
    await recordAudit(tx, auditContext(actor), { entity: kind, entityId: id, action: "assign", after: { assignedTo: employeeId } });
  });
}

/** Dismiss a reminder with a reason (spec §5). */
export async function dismissReminder(actor: Actor, id: string, reason: string) {
  assertStaff(actor);
  if (!reason.trim()) throw new DomainError("reason_required");
  if (!UUID.test(id)) throw new DomainError("not_found");
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(reminders)
      .set({ state: "dismissed", closedReason: reason.trim() })
      .where(eq(reminders.id, id))
      .returning({ id: reminders.id });
    if (!row) throw new DomainError("not_found");
    await recordAudit(tx, auditContext(actor), { entity: "reminder", entityId: id, action: "dismiss", reason: reason.trim() });
  });
}

/** A failed send someone has dealt with leaves the "Problemy" list. */
export async function markMessageHandled(actor: Actor, id: string) {
  assertStaff(actor);
  if (!UUID.test(id)) throw new DomainError("not_found");
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(outboundMessages)
      .set({ handledAt: now(), handledBy: actor.user.id })
      .where(eq(outboundMessages.id, id))
      .returning({ id: outboundMessages.id });
    if (!row) throw new DomainError("not_found");
    await recordAudit(tx, auditContext(actor), { entity: "message", entityId: id, action: "handled" });
  });
}
