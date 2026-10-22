import { and, eq, inArray } from "drizzle-orm";
import { vehicleLabel } from "@/lib/vehicle";
import { addDaysToDay, sendTimeBefore, warsawDay, warsawParts, warsawTime, weekdayOf } from "@/lib/calendar";
import { recordAudit } from "../audit/log";
import { assertStaff, auditContext, type Actor } from "../authz/actor";
import { now } from "../clock";
import { db, type Tx } from "../db/client";
import {
  campaigns,
  contactLogs,
  customerRequests,
  outboundMessages,
  recommendations,
  reminders,
  users,
  vehicles,
  type RequestPayload,
  type RequestSlot,
} from "../db/schema";
import { DomainError, validationError, type FieldIssue } from "../errors";
import { queueMessage } from "../messaging/outbound";
import { notifyCustomer } from "../notify/service";
import { createShortLink } from "../notify/short-links";
import { scheduleReminderRun } from "../reminders/schedule";
import { getSettings } from "../settings/service";

/**
 * Customer requests (spec §8, §9, §11): appointment requests, questions,
 * "To już zrobione", deletion requests. Customers create them; staff assign,
 * confirm a date, answer and close them in "Do kontaktu".
 */

const UUID = /^[0-9a-f-]{36}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function assertCustomer(actor: Actor) {
  if (actor.user.role !== "customer") throw new DomainError("forbidden");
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
  what: string;
  reminderId?: string | null;
  recommendationId?: string | null;
  campaignId?: string | null;
  slots: RequestSlot[];
  note?: string | null;
};

/** "Umów wizytę" (spec §8): car, what for, up to 3 preferred days (morning/afternoon), note. */
export async function createAppointmentRequest(actor: Actor, input: AppointmentInput) {
  assertCustomer(actor);
  const today = warsawDay(now());
  const issues: FieldIssue[] = [];
  const what = input.what.trim();
  if (!what) issues.push({ field: "what", code: "required" });
  const slots = input.slots.filter((s) => s.date);
  // Errors attach to the first day field of the form.
  if (slots.length === 0) issues.push({ field: "slot0", code: "slot_required" });
  if (slots.length > 3 || slots.some((s) => !DATE.test(s.date) || s.date < today || !["morning", "afternoon"].includes(s.part))) {
    issues.push({ field: "slot0", code: "invalid_date" });
  }
  if (issues.length) throw validationError(issues);
  return db.transaction(async (tx) => {
    const vehicle = await ownVehicle(tx, actor.user.id, input.vehicleId);
    const reminderIds: string[] = [];
    if (input.reminderId) {
      const r = await ownReminder(tx, actor.user.id, input.reminderId);
      if (r.vehicleId !== vehicle.id) throw new DomainError("not_found");
      reminderIds.push(r.id);
    }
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
    const payload: RequestPayload = { what, reminderIds, recommendationId, slots, note: input.note?.trim() || null };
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
  return { ...row, vehicle };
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

/** Calendar view of an appointment for messages: "24.10.2026", "10:00". */
function appointmentVars(at: Date) {
  const p = warsawParts(at);
  return {
    data: `${String(p.day).padStart(2, "0")}.${String(p.month).padStart(2, "0")}.${p.year}`,
    godzina: `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`,
  };
}

const ON_WEEKDAY = ["", "W poniedziałek", "We wtorek", "W środę", "W czwartek", "W piątek", "W sobotę", "W niedzielę"];

/** "W poniedziałek 26.10" for a reminder sent more than a day ahead. */
function dayPhrase(day: string) {
  return `${ON_WEEKDAY[weekdayOf(day)]} ${day.slice(8, 10)}.${day.slice(5, 7)}`;
}

/**
 * Confirm a date for an appointment request (spec §8): the customer gets the
 * date with an "Add to calendar" link, the reminders it covers are booked,
 * and a reminder goes out the day before at 10:00 (quiet hours apply).
 */
export async function confirmAppointment(actor: Actor, id: string, input: { day: string; time: string }) {
  assertStaff(actor);
  if (!DATE.test(input.day) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.time)) throw validationError([{ field: "appointmentAt", code: "invalid_date" }]);
  const at = warsawTime(input.day, input.time);
  if (at < now()) throw validationError([{ field: "appointmentAt", code: "invalid_date" }]);
  const quiet = await getSettings("quietHours");
  await db.transaction(async (tx) => {
    const before = await lockRequest(tx, id);
    if (before.type !== "appointment" || !before.vehicleId) throw new DomainError("invalid_state");
    const [vehicle] = await tx.select().from(vehicles).where(eq(vehicles.id, before.vehicleId)).limit(1);
    const [customer] = await tx.select().from(users).where(eq(users.id, before.customerId)).limit(1);
    await tx
      .update(customerRequests)
      .set({ appointmentAt: at, confirmedBy: actor.user.id, status: "closed", outcome: "booked", closedAt: now(), closedBy: actor.user.id })
      .where(eq(customerRequests.id, id));
    const reminderIds = before.payload.reminderIds ?? [];
    if (reminderIds.length) {
      await tx.update(reminders).set({ state: "booked", closedReason: `request:${id}` }).where(inArray(reminders.id, reminderIds));
    }
    if (before.payload.recommendationId) {
      await tx.update(recommendations).set({ status: "scheduled" }).where(eq(recommendations.id, before.payload.recommendationId));
    }
    const path = `/terminy?wizyta=${id}`;
    const vars = { ...appointmentVars(at), pojazd: vehicle ? vehicleLabel(vehicle) : "" };
    await notifyCustomer(tx, {
      customerId: before.customerId,
      templateKey: "appointment_confirmed",
      vars,
      path,
      scope: { type: "garage" },
      choice: "auto",
      senderId: actor.user.id,
    });
    // A new date replaces the day-before reminder of an earlier one.
    await tx
      .update(outboundMessages)
      .set({ status: "cancelled", error: "rescheduled" })
      .where(
        and(
          eq(outboundMessages.userId, before.customerId),
          inArray(outboundMessages.templateKey, ["appointment_reminder", "appointment_reminder_ahead"]),
          eq(outboundMessages.url, path),
          eq(outboundMessages.status, "queued"),
        ),
      );
    // The day before at 10:00; when that day has no sending (Sunday, a
    // holiday), the last day before it that has, naming the day instead of "Jutro".
    const send = sendTimeBefore(input.day, "10:00", quiet);
    if (customer?.phone && send && send.at > now()) {
      const { url: link } = await createShortLink(tx, { customerId: before.customerId, target: "/terminy", scope: { type: "garage" }, createdBy: actor.user.id });
      await queueMessage(
        {
          userId: before.customerId,
          channel: "sms",
          to: customer.phone,
          templateKey: send.daysBefore === 1 ? "appointment_reminder" : "appointment_reminder_ahead",
          vars: { ...vars, dzień: dayPhrase(input.day), link },
          senderType: "system",
          sendAfter: send.at,
          url: path,
          inInbox: true,
        },
        tx,
      );
    }
    await recordAudit(tx, auditContext(actor), { entity: "request", entityId: id, action: "confirm", after: { appointmentAt: at.toISOString() } });
    if (vehicle) await scheduleReminderRun(tx, vehicle.id);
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
      await tx.update(reminders).set({ state: "done", closedReason: `done_elsewhere:${id}` }).where(inArray(reminders.id, before.payload.reminderIds));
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
        callbackOn: input.outcome === "call_back" ? input.callbackOn : null,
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
