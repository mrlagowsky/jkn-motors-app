import { sql } from "drizzle-orm";
import { date, index, integer, jsonb, pgEnum, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { auditColumns, ts } from "./common";
import { users } from "./users";
import { serviceItems, visits, type PartLine } from "./visits";

/**
 * Online quotes (phase 3, package US-C06/C07, US-S04): what the workshop
 * proposes and what the customer decided. "initial" covers the scope (R1);
 * "additional" covers work found later (R2).
 */
export const quoteType = pgEnum("quote_type", ["initial", "additional"]);
export const quoteStatus = pgEnum("quote_status", ["sent", "accepted", "rejected", "expired", "withdrawn"]);

/** A line as the customer saw it: a copy of the visit's item at sending time. */
export type QuoteLine = {
  itemId: string;
  name: string;
  kind: (typeof serviceItems.$inferSelect)["kind"];
  component: string | null;
  description: string | null;
  parts: PartLine[];
  labourHours: number | null;
  labourNetGrosze: number;
  partsNetGrosze: number;
  vatRate: number;
  grossGrosze: number;
  /** Release 1.2: the upper end of a price range, and the "estimated cost" flag (absent on older quotes). */
  grossMaxGrosze?: number | null;
  priceEstimated?: boolean;
};

/** Who decided, when and how; device details for decisions in the app (US-C06). */
export type QuoteDecision = {
  by: string;
  at: string;
  method: "app" | "phone" | "in_person" | "sms";
  note?: string | null;
  ip?: string | null;
  userAgent?: string | null;
};

export const quotes = pgTable(
  "quotes",
  {
    id: uuid().primaryKey().defaultRandom(),
    visitId: uuid()
      .notNull()
      .references(() => visits.id, { onDelete: "cascade" }),
    /** 1, 2, 3… per visit; a new version after a withdrawal, rejection or expiry. */
    version: integer().notNull(),
    type: quoteType().notNull(),
    status: quoteStatus().notNull().default("sent"),
    lines: jsonb().$type<QuoteLine[]>().notNull(),
    netGrosze: integer().notNull(),
    grossGrosze: integer().notNull(),
    /** The upper end when any line is a price range (release 1.2); NULL = one amount. */
    grossMaxGrosze: integer(),
    /** Additional quotes: why the extra work is needed. */
    reason: text(),
    /** A note from the workshop to the customer. */
    message: text(),
    /** Photos and videos shown with the quote (customer-visible media of the visit). */
    mediaIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    validUntil: date({ mode: "string" }).notNull(),
    sentAt: ts().notNull(),
    sentBy: uuid()
      .notNull()
      .references(() => users.id),
    decision: jsonb().$type<QuoteDecision>(),
    decidedAt: ts(),
    ...auditColumns,
  },
  (t) => [uniqueIndex("quotes_visit_version_key").on(t.visitId, t.version), index("quotes_status_idx").on(t.status, t.validUntil)],
);
