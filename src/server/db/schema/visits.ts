import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { itemKind, serviceActions } from "./catalog";
import { auditColumns, ts } from "./common";
import { users } from "./users";
import { vehicles } from "./vehicles";

/** Keys from docs/spec/data/order-statuses.json; labels live in messages/pl.json. */
export const visitStatus = pgEnum("visit_status", [
  "requested",
  "scheduled",
  "checked_in",
  "diagnosing",
  "quote_pending",
  "waiting_parts",
  "in_progress",
  "quality_check",
  "ready",
  "delivered",
  "on_hold",
  "cancelled",
]);

/**
 * "in_scope" only on items (R2): covered by the approved scope, confirmed by
 * the employee. A customer's own decision in the app on a quote (phase 3)
 * has no employee: `customerId` and `quoteId` say who and which quote.
 */
export type Approval = {
  method: "in_person" | "phone" | "sms" | "app" | "in_scope";
  at: string;
  employeeId: string | null;
  note?: string | null;
  customerId?: string | null;
  quoteId?: string | null;
};
export type IntakeChecklist = { checked: string[]; by: string; at: string };

/** What the customer wants done with the replaced parts (owner feedback 15.12.2026). */
export const OLD_PARTS_CHOICES = ["dispose", "leave_in_car"] as const;
export type OldPartsChoice = (typeof OLD_PARTS_CHOICES)[number];

/**
 * The intake protocol (owner feedback 15.12.2026): the customer's choices at
 * check-in, shown to the mechanic and the customer and printed for signing.
 * `null` = not agreed yet.
 */
export type IntakeProtocol = {
  /** The customer allows a test drive. */
  testDrive: boolean | null;
  /** The customer wants the car washed (paid, see settings intakeProtocol). */
  wash: boolean | null;
  oldParts: OldPartsChoice | null;
  /** The car came in dirty: paint damage can't be judged reliably. */
  dirty: boolean;
  /** Damage noticed, things left in the car, anything else agreed. */
  notes: string | null;
  by: string;
  at: string;
};
export type QualityCheck = {
  checkedBy: string;
  at: string;
  items: string[];
  passed: boolean;
  comment?: string | null;
  /** Admin override of R4, with a logged reason. */
  overrideBy?: string | null;
  overrideReason?: string | null;
};

/**
 * Order numbers per Europe/Warsaw year: "15/2026" (owner feedback 26.11.2026;
 * spec §4 proposed JKN-2026-0001). `last` is the highest number given that year.
 */
export const visitCounters = pgTable("visit_counters", {
  year: integer().primaryKey(),
  last: integer().notNull().default(0),
});

/** One stay of one car in the workshop — the "zlecenie" (work order). */
export const visits = pgTable(
  "visits",
  {
    id: uuid().primaryKey().defaultRandom(),
    /**
     * "N/YYYY", given at live check-in, consecutive per Warsaw year; cancelled
     * orders keep theirs. NULL only for historic entries (isBackfill).
     */
    number: text(),
    /** The pre-1.1 number ("JKN-2026-0003"), kept for search and as the old→new map. */
    previousNumber: text(),
    vehicleId: uuid()
      .notNull()
      .references(() => vehicles.id),
    /** The owner at the time of the visit. */
    customerId: uuid()
      .notNull()
      .references(() => users.id),
    status: visitStatus().notNull().default("checked_in"),
    checkedInAt: ts().notNull().defaultNow(),
    /** Estimated ready date, shown to the customer. */
    eta: date({ mode: "string" }),
    deliveredAt: ts(),
    mileageInKm: integer(),
    mileageOutKm: integer(),
    customerRequest: text(),
    /** R7: protection checklist ticked at check-in. */
    intakeChecklist: jsonb().$type<IntakeChecklist>(),
    /** The customer's choices at check-in (test drive, wash, old parts); release 1.2. */
    intakeProtocol: jsonb().$type<IntakeProtocol>(),
    /** R1: scope approved by the customer (method, time, employee). */
    scopeApproval: jsonb().$type<Approval>(),
    assignedEmployeeIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    /** R3: why there is no diagnosis video, when there isn't one. */
    diagnosisNoVideoReason: text(),
    /** R4: quality check by a different employee. */
    qualityCheck: jsonb().$type<QualityCheck>(),
    /** R6: replaced parts shown to the customer at handover. */
    partsShown: boolean(),
    partsNotShownReason: text(),
    summaryForCustomer: text(),
    /** Past record entered from paper cards or another workshop. */
    isBackfill: boolean().notNull().default(false),
    /** Set for "Serwis poza JKN Motors". */
    externalWorkshopName: text(),
    lockedAt: ts(),
    /** Last progress-update notification, for 30-minute bundling. */
    lastProgressNotifiedAt: ts(),
    ...auditColumns,
  },
  (t) => [
    /** Unique when present (many NULLs allowed); the year in the text keeps N unique per year. */
    uniqueIndex("visits_number_key").on(t.number),
    index("visits_vehicle_idx").on(t.vehicleId, t.checkedInAt),
    index("visits_customer_idx").on(t.customerId),
    index("visits_status_idx").on(t.status),
    /** No workshop order without a number. */
    check("visits_number_present", sql`${t.number} IS NOT NULL OR ${t.isBackfill}`),
  ],
);

/** Every transition: who, when, optional comment (spec §4). */
export const visitStatusChanges = pgTable(
  "visit_status_changes",
  {
    id: uuid().primaryKey().defaultRandom(),
    visitId: uuid()
      .notNull()
      .references(() => visits.id, { onDelete: "cascade" }),
    from: visitStatus(),
    to: visitStatus().notNull(),
    by: uuid(),
    at: ts().notNull().defaultNow(),
    comment: text(),
    notified: boolean().notNull().default(false),
    ...auditColumns,
  },
  (t) => [index("visit_status_changes_visit_idx").on(t.visitId, t.at)],
);

export type PartLine = { name: string; brand?: string | null; partNo?: string | null; qty: number };

/**
 * R2 for an item added after the scope was approved: "approved" (its own
 * approval, or covered by the scope), "pending" (waiting for the customer's
 * decision on an additional quote) or "declined" (the customer said no — not
 * done, not billed).
 */
export const itemApproval = pgEnum("item_approval", ["approved", "pending", "declined"]);

/** What was replaced, fixed or done. Money in grosze. */
export const serviceItems = pgTable(
  "service_items",
  {
    id: uuid().primaryKey().defaultRandom(),
    visitId: uuid()
      .notNull()
      .references(() => visits.id, { onDelete: "cascade" }),
    vehicleId: uuid()
      .notNull()
      .references(() => vehicles.id),
    serviceActionId: uuid().references(() => serviceActions.id),
    name: text().notNull(),
    categoryId: text(),
    kind: itemKind().notNull().default("other"),
    component: text(),
    description: text(),
    parts: jsonb().$type<PartLine[]>().notNull().default([]),
    labourHours: numeric({ precision: 6, scale: 2, mode: "number" }),
    labourNetGrosze: integer().notNull().default(0),
    partsNetGrosze: integer().notNull().default(0),
    vatRate: numeric({ precision: 5, scale: 2, mode: "number" }).notNull().default(23),
    grossGrosze: integer().notNull().default(0),
    /**
     * A price range (owner feedback 15.12.2026): the upper end, gross; the lower
     * end is grossGrosze. NULL = one price.
     */
    grossMaxGrosze: integer(),
    /** "Koszt szacunkowy": the labour cost is an estimate, and the customer is told so. */
    priceEstimated: boolean().notNull().default(false),
    performedBy: uuid().references(() => users.id),
    performedAt: ts(),
    /** R5. */
    torqueConfirmed: boolean().notNull().default(false),
    /** R2: approval for work added after the scope was approved. */
    extraApproval: jsonb().$type<Approval>(),
    approvalStatus: itemApproval().notNull().default("approved"),
    nextDueDate: date({ mode: "string" }),
    nextDueKm: integer(),
    visibleToCustomer: boolean().notNull().default(true),
    resolvesRecommendationId: uuid(),
    sortOrder: integer().notNull().default(0),
    /** Set on every line saved together in one "add several" submit (idempotent retries). */
    batchId: uuid(),
    ...auditColumns,
  },
  (t) => [
    index("service_items_visit_idx").on(t.visitId, t.sortOrder),
    index("service_items_vehicle_idx").on(t.vehicleId),
    index("service_items_batch_idx")
      .on(t.visitId, t.batchId)
      .where(sql`${t.batchId} IS NOT NULL`),
    check("service_items_money_nonneg", sql`${t.labourNetGrosze} >= 0 AND ${t.partsNetGrosze} >= 0`),
  ],
);

export const recommendationSeverity = pgEnum("recommendation_severity", ["urgent", "soon", "monitor"]);
export const recommendationStatus = pgEnum("recommendation_status", ["open", "scheduled", "done", "declined"]);

/** Found, not yet done (spec §4). */
export const recommendations = pgTable(
  "recommendations",
  {
    id: uuid().primaryKey().defaultRandom(),
    vehicleId: uuid()
      .notNull()
      .references(() => vehicles.id, { onDelete: "cascade" }),
    visitId: uuid().references(() => visits.id, { onDelete: "set null" }),
    title: text().notNull(),
    reason: text(),
    severity: recommendationSeverity().notNull().default("soon"),
    dueDate: date({ mode: "string" }),
    dueKm: integer(),
    costMinGrosze: integer(),
    costMaxGrosze: integer(),
    status: recommendationStatus().notNull().default("open"),
    declinedReason: text(),
    resolvedByItemId: uuid(),
    visibleToCustomer: boolean().notNull().default(true),
    /** Call-list owner for urgent recommendations (spec §5). */
    assignedTo: uuid().references(() => users.id, { onDelete: "set null" }),
    /** "Nie teraz" from the customer: hidden from the call list until then. */
    snoozedUntil: date({ mode: "string" }),
    ...auditColumns,
  },
  (t) => [index("recommendations_vehicle_idx").on(t.vehicleId, t.status)],
);

export const reminderSource = pgEnum("reminder_source", ["item", "recommendation", "inspection", "seasonal", "manual"]);
export const reminderState = pgEnum("reminder_state", [
  "upcoming",
  "due_soon",
  "due",
  "overdue",
  "done",
  "booked",
  "dismissed",
]);

/** Due on a date, a mileage, or whichever comes first. The engine (phase 2) moves states and notifies. */
export const reminders = pgTable(
  "reminders",
  {
    id: uuid().primaryKey().defaultRandom(),
    vehicleId: uuid()
      .notNull()
      .references(() => vehicles.id, { onDelete: "cascade" }),
    sourceType: reminderSource().notNull(),
    sourceId: uuid(),
    serviceActionId: uuid().references(() => serviceActions.id),
    title: text().notNull(),
    dueDate: date({ mode: "string" }),
    dueKm: integer(),
    projectedDueDate: date({ mode: "string" }),
    state: reminderState().notNull().default("upcoming"),
    /**
     * Bumped whenever the due date or mileage changes (a renewed inspection,
     * a corrected item): the notices of reminder_notifications start afresh.
     */
    cycle: integer().notNull().default(1),
    snoozedUntil: date({ mode: "string" }),
    assignedTo: uuid().references(() => users.id),
    closedReason: text(),
    note: text(),
    /** "To już zrobione" from the customer: messages stop until staff update the record. */
    customerReportedDoneAt: ts(),
    ...auditColumns,
  },
  (t) => [
    index("reminders_vehicle_idx").on(t.vehicleId, t.state),
    uniqueIndex("reminders_source_key").on(t.sourceType, t.sourceId),
    check("reminders_due_present", sql`${t.dueDate} IS NOT NULL OR ${t.dueKm} IS NOT NULL`),
  ],
);
