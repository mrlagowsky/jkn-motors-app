import { sql } from "drizzle-orm";
import { check, date, index, integer, pgEnum, pgTable, primaryKey, real, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { serviceActions } from "./catalog";
import { auditColumns, ts } from "./common";
import { users } from "./users";

export const vehicleOrigin = pgEnum("vehicle_origin", ["eu", "usa", "other"]);
export const vehicleStatus = pgEnum("vehicle_status", ["active", "archived"]);
export const mileageUnit = pgEnum("mileage_unit", ["km", "mi"]);
export const mileageSource = pgEnum("mileage_source", ["visit", "staff", "customer"]);

/** One car. History follows the VIN; customers see only their ownership period (spec §11). */
export const vehicles = pgTable(
  "vehicles",
  {
    id: uuid().primaryKey().defaultRandom(),
    /**
     * Current owner (a customer user). NULL = "bez właściciela": detached by an
     * admin (sold), waiting to be attached to a customer (owner feedback 26.11.2026).
     * Staff queries must LEFT JOIN the owner; customer/messaging queries drop such cars.
     */
    currentOwnerId: uuid().references(() => users.id),
    /** 17 characters, upper-case, no I/O/Q. Unique when present. */
    vin: text(),
    make: text().notNull(),
    model: text().notNull(),
    version: text(),
    modelYear: integer(),
    colour: text(),
    /** Optional UI swatch, e.g. "#C8102E". */
    colourHex: text(),
    /** As typed, for display. [PII] */
    plate: text(),
    /** Upper-case, no spaces or dashes — for search and uniqueness hints. [PII] */
    plateNormalized: text(),
    origin: vehicleOrigin().notNull().default("eu"),
    engine: text(),
    fuel: text(),
    inspectionValidUntil: date({ mode: "string" }),
    coverPhotoId: uuid(),
    /** Customer-editable name, e.g. "Fioletowa MX-5". */
    nickname: text(),
    status: vehicleStatus().notNull().default("active"),
    archivedReason: text(),
    /** Computed by the reminder engine from mileage readings (phase 2). */
    kmPerDay: real(),
    /** Staff-only notes. */
    notes: text(),
    /** Last periodic "jaki masz przebieg?" question sent for this car (claim for idempotency). */
    mileageRequestedAt: ts(),
    ...auditColumns,
  },
  (t) => [
    uniqueIndex("vehicles_vin_key").on(t.vin),
    index("vehicles_owner_idx").on(t.currentOwnerId),
    index("vehicles_plate_idx").on(t.plateNormalized),
    check("vehicles_vin_format", sql`${t.vin} IS NULL OR ${t.vin} ~ '^[A-HJ-NPR-Z0-9]{17}$'`),
    check("vehicles_model_year", sql`${t.modelYear} IS NULL OR ${t.modelYear} BETWEEN 1900 AND 2100`),
  ],
);

/** Owners over time. Customers only see visits from their own ownership period. */
export const vehicleOwnerships = pgTable(
  "vehicle_ownerships",
  {
    id: uuid().primaryKey().defaultRandom(),
    vehicleId: uuid()
      .notNull()
      .references(() => vehicles.id, { onDelete: "cascade" }),
    customerId: uuid()
      .notNull()
      .references(() => users.id),
    from: ts().notNull().defaultNow(),
    to: ts(),
    /** Why the period ended, e.g. "sold" | "wrong_customer" | "transfer"; NULL while open or for old rows. */
    endReason: text(),
    ...auditColumns,
  },
  (t) => [index("vehicle_ownerships_vehicle_idx").on(t.vehicleId), index("vehicle_ownerships_customer_idx").on(t.customerId)],
);

/**
 * Per-car service interval for one catalogue action (owner feedback 26.11.2026).
 * A row replaces the catalogue's km/months for that car; an empty dimension means
 * "not by that measure"; no row = the catalogue. Not used for seasonal actions.
 */
export const vehicleServiceIntervals = pgTable(
  "vehicle_service_intervals",
  {
    vehicleId: uuid()
      .notNull()
      .references(() => vehicles.id, { onDelete: "cascade" }),
    serviceActionId: uuid()
      .notNull()
      .references(() => serviceActions.id),
    intervalKm: integer(),
    intervalMonths: integer(),
    note: text(),
    ...auditColumns,
  },
  (t) => [
    primaryKey({ columns: [t.vehicleId, t.serviceActionId] }),
    check("vehicle_service_intervals_some", sql`${t.intervalKm} IS NOT NULL OR ${t.intervalMonths} IS NOT NULL`),
    check(
      "vehicle_service_intervals_range",
      sql`(${t.intervalKm} IS NULL OR ${t.intervalKm} BETWEEN 1 AND 1000000) AND (${t.intervalMonths} IS NULL OR ${t.intervalMonths} BETWEEN 1 AND 240)`,
    ),
  ],
);

/** Every mileage reading with date and source; feeds mileage projection (spec §3, §5). */
export const mileageReadings = pgTable(
  "mileage_readings",
  {
    id: uuid().primaryKey().defaultRandom(),
    vehicleId: uuid()
      .notNull()
      .references(() => vehicles.id, { onDelete: "cascade" }),
    /** As entered. */
    value: integer().notNull(),
    unit: mileageUnit().notNull().default("km"),
    valueKm: integer().notNull(),
    readAt: ts().notNull().defaultNow(),
    source: mileageSource().notNull(),
    visitId: uuid(),
    ...auditColumns,
  },
  (t) => [index("mileage_readings_vehicle_idx").on(t.vehicleId, t.readAt)],
);

/** "Recent: the last 10 customers and cars this employee opened" (spec §3). */
export const recentViews = pgTable(
  "recent_views",
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    entity: text().$type<"customer" | "vehicle">().notNull(),
    entityId: uuid().notNull(),
    viewedAt: ts().notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.entity, t.entityId] }), index("recent_views_user_idx").on(t.userId, t.viewedAt)],
);
