import { sql } from "drizzle-orm";
import { boolean, check, date, index, integer, pgEnum, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { auditColumns, ts } from "./common";
import { customerRequests } from "./engagement";
import { users } from "./users";
import { vehicles } from "./vehicles";
import { visits } from "./visits";

/**
 * Online booking against bay capacity (phase 3, package US-C03, US-S01/S08).
 * The hall has 4 lifts plus 1 bodywork bay [FAKT]; capacity is counted in
 * half-days ("rano" / "po południu") per bay.
 */
export const bayType = pgEnum("bay_type", ["mechanical", "bodywork"]);
export const dayPart = pgEnum("day_part", ["morning", "afternoon"]);
export const appointmentStatus = pgEnum("appointment_status", ["scheduled", "checked_in", "cancelled", "no_show"]);
export const appointmentSource = pgEnum("appointment_source", ["online", "staff", "request"]);

export const bays = pgTable("bays", {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  type: bayType().notNull(),
  active: boolean().notNull().default(true),
  sortOrder: integer().notNull().default(0),
  ...auditColumns,
});

/** A car booked on a bay from a start half-day to an end half-day (inclusive). */
export const appointments = pgTable(
  "appointments",
  {
    id: uuid().primaryKey().defaultRandom(),
    customerId: uuid()
      .notNull()
      .references(() => users.id),
    vehicleId: uuid()
      .notNull()
      .references(() => vehicles.id),
    /** Null: confirmed by staff without a free bay ("bez stanowiska"). */
    bayId: uuid().references(() => bays.id),
    day: date({ mode: "string" }).notNull(),
    part: dayPart().notNull(),
    endDay: date({ mode: "string" }).notNull(),
    endPart: dayPart().notNull(),
    /** Length in half-days, from the chosen services (settings), or set by staff. */
    halfDays: integer().notNull(),
    /** Legacy: the service category of bookings made before 02.11.2026 (now `services`). */
    categoryId: text(),
    /** What the customer books (src/lib/booking.ts BOOKING_SERVICES), several at once. */
    services: text().array().notNull().default(sql`'{}'::text[]`),
    /** "HH:MM" the car is brought in; null = "jeszcze nie wiem — w godzinach otwarcia". */
    arrivalTime: text(),
    /** The customer's own words (may be empty when services say it all). */
    what: text().notNull(),
    note: text(),
    status: appointmentStatus().notNull().default("scheduled"),
    source: appointmentSource().notNull(),
    requestId: uuid().references(() => customerRequests.id, { onDelete: "set null" }),
    /** Reminders the booking covers (booked while it stands). */
    reminderIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    recommendationId: uuid(),
    visitId: uuid().references(() => visits.id, { onDelete: "set null" }),
    cancelledAt: ts(),
    cancelledBy: uuid().references(() => users.id),
    cancelReason: text(),
    ...auditColumns,
  },
  (t) => [
    index("appointments_day_idx").on(t.day, t.endDay),
    index("appointments_customer_idx").on(t.customerId),
    check("appointments_half_days_positive", sql`${t.halfDays} >= 1`),
  ],
);

/** A bay (or, with no bay, the whole workshop) closed for some days or half-days. */
export const bayClosures = pgTable(
  "bay_closures",
  {
    id: uuid().primaryKey().defaultRandom(),
    bayId: uuid().references(() => bays.id, { onDelete: "cascade" }),
    fromDay: date({ mode: "string" }).notNull(),
    toDay: date({ mode: "string" }).notNull(),
    /** Null: the whole day. */
    part: dayPart(),
    reason: text(),
    ...auditColumns,
  },
  (t) => [index("bay_closures_days_idx").on(t.fromDay, t.toDay)],
);
