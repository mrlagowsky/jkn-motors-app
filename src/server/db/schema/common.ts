import { timestamp, uuid } from "drizzle-orm/pg-core";

/** Timestamps are stored in UTC and displayed in Europe/Warsaw. */
export const ts = (opts: { precision?: 0 | 3 | 6 } = {}) =>
  timestamp({ withTimezone: true, mode: "date", precision: opts.precision ?? 3 });

/** created_at / updated_at / created_by — required on every table (spec §11). */
export const auditColumns = {
  createdAt: ts().notNull().defaultNow(),
  updatedAt: ts()
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  /** Null when the system created the row (seed, background job). */
  createdBy: uuid(),
};
