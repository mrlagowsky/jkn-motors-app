import { date, index, integer, jsonb, pgEnum, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { auditColumns, ts } from "./common";
import { users } from "./users";
import { vehicles } from "./vehicles";
import { recommendations, reminders } from "./visits";

export const reminderStep = pgEnum("reminder_step", ["first", "second", "overdue", "vip_call"]);
export const reminderDecision = pgEnum("reminder_decision", ["sent", "skipped", "call_list"]);

/**
 * Every decision of the reminder engine (spec §5, §11). Unique per reminder,
 * cycle and step, so each step is decided — and sent — at most once for each
 * due date. Kept for good: reminders are closed, never deleted (RESTRICT).
 */
export const reminderNotifications = pgTable(
  "reminder_notifications",
  {
    id: uuid().primaryKey().defaultRandom(),
    reminderId: uuid()
      .notNull()
      .references(() => reminders.id, { onDelete: "restrict" }),
    /** The reminder's cycle (due date) the decision was made for. */
    cycle: integer().notNull().default(1),
    step: reminderStep().notNull(),
    decision: reminderDecision().notNull(),
    /** Why it was skipped ("no_consent", "no_channel", "superseded", …) or deferred ("cap", "quiet_hours"). */
    reason: text(),
    /** The reminder whose message carried this one (bundling). */
    bundledWith: uuid(),
    outboundMessageIds: uuid().array().notNull().default([]),
    sendAfter: ts(),
    ...auditColumns,
  },
  (t) => [uniqueIndex("reminder_notifications_step_key").on(t.reminderId, t.cycle, t.step)],
);

/** Background job runs, so admins see when the reminder engine last ran (spec §14 alerts). */
export const jobRuns = pgTable(
  "job_runs",
  {
    id: uuid().primaryKey().defaultRandom(),
    name: text().notNull(),
    startedAt: ts().notNull().defaultNow(),
    finishedAt: ts(),
    stats: jsonb().$type<Record<string, number>>().notNull().default({}),
    error: text(),
    ...auditColumns,
  },
  (t) => [index("job_runs_name_idx").on(t.name, t.startedAt)],
);

/** "quote": a customer rejected a quote — staff call back (phase 3). */
export const requestType = pgEnum("request_type", ["appointment", "question", "done_elsewhere", "deletion", "quote"]);
export const requestStatus = pgEnum("request_status", ["new", "in_progress", "closed"]);
export const requestSource = pgEnum("request_source", ["app", "reminder", "recommendation", "campaign", "staff"]);

/**
 * A preferred day: with an hour ("HH:MM"), or without one — "jeszcze nie wiem,
 * w godzinach otwarcia" (`time: null`). Requests sent before 02.11.2026 have a
 * morning/afternoon `part` instead.
 */
export type RequestSlot = { date: string; time?: string | null; part?: "morning" | "afternoon" };
export type RequestPayload = {
  /** What for, in the customer's words or pre-filled from a reminder/recommendation. */
  what?: string | null;
  /** The services chosen (src/lib/booking.ts BOOKING_SERVICES). */
  services?: string[];
  reminderIds?: string[];
  recommendationId?: string | null;
  slots?: RequestSlot[];
  note?: string | null;
  question?: string | null;
  /** "quote": the rejected quote and its visit. */
  quoteId?: string | null;
  visitId?: string | null;
  /**
   * The date staff confirmed is none of the customer's days (owner 22.12.2026):
   * the days they asked for ("23.12, 27.12") and when they agreed ("Pasuje mi").
   */
  proposal?: { requested: string; acceptedAt: string | null } | null;
};

/** Appointment requests, questions, "already done", deletion requests — they feed "Do kontaktu" (spec §8, §9, §11). */
export const customerRequests = pgTable(
  "customer_requests",
  {
    id: uuid().primaryKey().defaultRandom(),
    customerId: uuid()
      .notNull()
      .references(() => users.id),
    vehicleId: uuid().references(() => vehicles.id, { onDelete: "set null" }),
    type: requestType().notNull(),
    source: requestSource().notNull().default("app"),
    /** The reminder, recommendation or campaign it came from. */
    sourceId: uuid(),
    payload: jsonb().$type<RequestPayload>().notNull().default({}),
    status: requestStatus().notNull().default("new"),
    assignedTo: uuid().references(() => users.id, { onDelete: "set null" }),
    /** Confirmed appointment (date and time). */
    appointmentAt: ts(),
    confirmedBy: uuid().references(() => users.id),
    /** One-shot written answer to a question (threaded chat is release 2). */
    answer: text(),
    answeredAt: ts(),
    outcome: text(),
    closedAt: ts(),
    closedBy: uuid().references(() => users.id),
    ...auditColumns,
  },
  (t) => [index("customer_requests_status_idx").on(t.status, t.createdAt), index("customer_requests_customer_idx").on(t.customerId)],
);

export const contactType = pgEnum("contact_type", ["call", "sms", "email", "in_person"]);
export const contactOutcome = pgEnum("contact_outcome", ["booked", "call_back", "declined", "no_answer", "done", "other"]);

/** Logged calls and their outcomes (spec §5 VIP rule, §11). */
export const contactLogs = pgTable(
  "contact_logs",
  {
    id: uuid().primaryKey().defaultRandom(),
    customerId: uuid()
      .notNull()
      .references(() => users.id),
    employeeId: uuid()
      .notNull()
      .references(() => users.id),
    type: contactType().notNull().default("call"),
    outcome: contactOutcome().notNull(),
    note: text(),
    reminderId: uuid().references(() => reminders.id, { onDelete: "set null" }),
    recommendationId: uuid().references(() => recommendations.id, { onDelete: "set null" }),
    requestId: uuid().references(() => customerRequests.id, { onDelete: "set null" }),
    /** "Oddzwonić" — when to try again. */
    callbackOn: date({ mode: "string" }),
    at: ts().notNull().defaultNow(),
    ...auditColumns,
  },
  (t) => [index("contact_logs_customer_idx").on(t.customerId, t.at), index("contact_logs_reminder_idx").on(t.reminderId)],
);
