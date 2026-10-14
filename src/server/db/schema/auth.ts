import { boolean, index, integer, pgEnum, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { auditColumns, ts } from "./common";
import { users } from "./users";

export const consentType = pgEnum("consent_type", [
  "terms",
  "privacy",
  "service_reminders",
  "marketing_sms",
  "marketing_email",
  "marketing_push",
  "media_use",
]);
export const consentMethod = pgEnum("consent_method", [
  "app",
  "in_person_staff_device",
  "opt_out_link",
]);

/**
 * Append-only (enforced by a trigger). The current state of a consent type is
 * the latest row for that user and type.
 */
export const consents = pgTable(
  "consents",
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    type: consentType().notNull(),
    granted: boolean().notNull(),
    at: ts().notNull().defaultNow(),
    policyVersion: text().notNull(),
    method: consentMethod().notNull(),
    /** Employee whose phone was handed to the customer (method in_person_staff_device). */
    witnessEmployeeId: uuid().references(() => users.id),
    ...auditColumns,
  },
  (t) => [index("consents_user_type_at_idx").on(t.userId, t.type, t.at)],
);

export const authTokenPurpose = pgEnum("auth_token_purpose", [
  "activation",
  "magic_link",
  "otp",
  "staff_invite",
  "mfa_pending",
]);

/** One-time tokens. Only hashes are stored. */
export const authTokens = pgTable(
  "auth_tokens",
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    purpose: authTokenPurpose().notNull(),
    tokenHash: text().notNull(),
    expiresAt: ts().notNull(),
    usedAt: ts(),
    attempts: integer().notNull().default(0),
    ...auditColumns,
  },
  (t) => [
    index("auth_tokens_hash_idx").on(t.tokenHash),
    index("auth_tokens_user_purpose_idx").on(t.userId, t.purpose),
  ],
);

/** Server-side sessions. The cookie holds a random token; only its hash is stored. */
export const sessions = pgTable(
  "sessions",
  {
    id: uuid().primaryKey().defaultRandom(),
    tokenHash: text().notNull().unique(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: ts().notNull(),
    revokedAt: ts(),
    /** Last successful second factor (staff); drives step-up checks for sensitive actions. */
    mfaAt: ts(),
    lastSeenAt: ts().notNull().defaultNow(),
    ip: text(),
    userAgent: text(),
    ...auditColumns,
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

/** Sliding-window rate limiting (sign-in requests, code attempts). */
export const rateLimitHits = pgTable(
  "rate_limit_hits",
  {
    id: uuid().primaryKey().defaultRandom(),
    key: text().notNull(),
    at: ts().notNull().defaultNow(),
    ...auditColumns,
  },
  (t) => [index("rate_limit_hits_key_at_idx").on(t.key, t.at)],
);
