import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { auditColumns, ts } from "./common";

export const userRole = pgEnum("user_role", ["customer", "employee", "admin"]);
export const userStatus = pgEnum("user_status", ["invited", "active", "deactivated"]);
export const customerType = pgEnum("customer_type", ["private", "company"]);
export const inviteStatus = pgEnum("invite_status", [
  "not_sent",
  "sent",
  "opened",
  "activated",
  "bounced",
]);
export const contactChannel = pgEnum("contact_channel", ["sms", "email", "phone"]);

/** Channels a customer allows per message type (Konto → Powiadomienia, spec §6). Missing = allowed. */
export type ChannelPrefs = { sms?: boolean; email?: boolean; push?: boolean };
/** `mileage`: the periodic "jaki masz przebieg?" question (1.1.0; jsonb, no migration). */
export type NotificationPrefs = { progress?: ChannelPrefs; reminders?: ChannelPrefs; marketing?: ChannelPrefs; mileage?: ChannelPrefs };

export const users = pgTable(
  "users",
  {
    id: uuid().primaryKey().defaultRandom(),
    role: userRole().notNull(),
    status: userStatus().notNull().default("invited"),
    firstName: text().notNull(), // [PII]
    lastName: text().notNull().default(""), // [PII]
    /** Lower-cased. Unique when present. [PII] */
    email: text(),
    /** E.164, e.g. +48600100200. Unique when present. [PII] */
    phone: text(),
    /** Public path or media id of the photo shown to customers on updates. */
    photoUrl: text(),
    /** Employee capability keys (src/server/authz/capabilities.ts). Admins implicitly have all. */
    capabilities: text().array().notNull().default(sql`'{}'::text[]`),
    /** Staff only. argon2id. */
    passwordHash: text(),
    /** Staff only. AES-256-GCM encrypted base32 TOTP secret. */
    totpSecretEnc: text(),
    totpEnabledAt: ts(),
    /** Last accepted TOTP time step, to reject replays. */
    totpLastStep: integer(),
    lastLoginAt: ts(),
    deactivatedAt: ts(),
    locale: text().notNull().default("pl-PL"),
    ...auditColumns,
  },
  (t) => [
    uniqueIndex("users_email_key").on(t.email),
    uniqueIndex("users_phone_key").on(t.phone),
    index("users_role_idx").on(t.role),
    check("users_email_lower", sql`${t.email} = lower(${t.email})`),
    check("users_staff_no_customer_fields", sql`${t.role} <> 'customer' OR (${t.passwordHash} IS NULL AND ${t.totpSecretEnc} IS NULL)`),
  ],
);

export const customerProfiles = pgTable(
  "customer_profiles",
  {
    userId: uuid()
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    type: customerType().notNull().default("private"),
    companyName: text(),
    nip: text(),
    billingAddress: jsonb().$type<{
      street?: string;
      postalCode?: string;
      city?: string;
      country?: string;
    }>(), // [PII]
    vip: boolean().notNull().default(false),
    vipSince: ts(),
    vipNote: text(),
    /** The employee who looks after this customer (VIP call list owner). */
    contactPersonId: uuid().references(() => users.id, { onDelete: "set null" }),
    preferredChannel: contactChannel(),
    notificationPrefs: jsonb().$type<NotificationPrefs>().notNull().default({}),
    /** Never shown to the customer. */
    staffNotes: text(),
    inviteStatus: inviteStatus().notNull().default("not_sent"),
    inviteSentAt: ts(),
    activatedAt: ts(),
    ...auditColumns,
  },
  (t) => [
    check(
      "customer_profiles_company_fields",
      sql`${t.type} = 'private' OR ${t.companyName} IS NOT NULL`,
    ),
  ],
);
