import { boolean, integer, jsonb, pgEnum, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { auditColumns } from "./common";

/** Typed settings, one row per top-level key (src/server/settings/registry.ts). */
export const settings = pgTable("settings", {
  key: text().primaryKey(),
  value: jsonb().notNull(),
  ...auditColumns,
});

/** Service categories from docs/spec/data/services.json. */
export const serviceCategories = pgTable("service_categories", {
  id: text().primaryKey(), // e.g. "mechanika"
  name: text().notNull(),
  sortOrder: integer().notNull().default(0),
  /** The catalogue items listed on the website for this category. */
  items: jsonb().$type<{ id: string; name: string; desc: string }[]>().notNull().default([]),
  ...auditColumns,
});

export const itemKind = pgEnum("item_kind", [
  "replaced",
  "repaired",
  "inspected",
  "adjusted",
  "cleaned_protected",
  "other",
]);

/** Admin-managed catalogue of service actions (spec §9, §11). */
export const serviceActions = pgTable("service_actions", {
  id: uuid().primaryKey().defaultRandom(),
  namePl: text().notNull().unique(),
  categoryId: text()
    .notNull()
    .references(() => serviceCategories.id),
  defaultKind: itemKind().notNull().default("other"),
  intervalMonths: integer(),
  intervalKm: integer(),
  /** MM-DD, e.g. "09-01". */
  seasonStart: text(),
  seasonEnd: text(),
  requiresTorque: boolean().notNull().default(false),
  quickAdd: boolean().notNull().default(false),
  reminderTemplateKey: text(),
  whyItMattersPl: text(),
  /** Free-form note for staff (e.g. "per manufacturer"). */
  notePl: text(),
  active: boolean().notNull().default(true),
  ...auditColumns,
});
