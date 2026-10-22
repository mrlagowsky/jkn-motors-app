import { boolean, index, integer, jsonb, pgEnum, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { auditColumns, ts } from "./common";
import { messageChannel } from "./messaging";
import { users } from "./users";
import { vehicles } from "./vehicles";

/** Audience filters (spec §7 step 2): AND across filters, OR inside one filter. */
export type AudienceFilter = {
  vip?: "all" | "only" | "exclude";
  vehicle?: {
    makes?: string[];
    models?: string[];
    yearFrom?: number | null;
    yearTo?: number | null;
    origins?: ("eu" | "usa" | "other")[];
    fuels?: string[];
  } | null;
  history?: { mode: "has" | "never"; categoryIds?: string[]; actionIds?: string[]; withinMonths?: number | null } | null;
  lastVisit?: { mode: "older_than" | "within"; months: number } | null;
  dueSoon?: { actionIds?: string[]; withinDays: number } | null;
  customerTypes?: ("private" | "company")[];
  account?: "all" | "activated" | "not_activated";
  event?: { eventId: string; mode: "attended" | "rsvp" } | null;
  /** Manual: named customers added or removed. */
  include?: string[];
  exclude?: string[];
};

export type EmailBlock =
  | { type: "heading"; text: string }
  | { type: "text"; text: string }
  | { type: "image"; assetId: string; alt?: string }
  | { type: "button"; label: string; action: "book" | "rsvp" | "call" | "link"; url?: string }
  | { type: "car_photo" }
  | { type: "divider" };

export type CampaignContent = {
  /** `transliterate` unset = CAMPAIGN_SMS_TRANSLITERATE_DEFAULT. */
  sms?: { text: string; transliterate?: boolean };
  email?: { subject: string; preheader?: string; blocks: EmailBlock[] };
  push?: { title: string; body: string };
};

export type CampaignExtras = {
  /** Seasonal: the linked service action ("Umów wizytę" tags the request). */
  serviceActionId?: string | null;
  /** Offer. */
  validFrom?: string | null;
  validTo?: string | null;
  terms?: string | null;
  /** Event campaigns. */
  eventId?: string | null;
};

export type CampaignSchedule = {
  mode: "now" | "at" | "yearly";
  /** ISO time for "at". */
  at?: string | null;
  /** Yearly: MM-DD and HH:MM in Europe/Warsaw. */
  monthDay?: string | null;
  time?: string | null;
};

export type CampaignStats = {
  matched?: number;
  recipients?: number;
  perChannel?: Partial<Record<"sms" | "email" | "push", number>>;
  skipped?: Record<string, number>;
  estimatedCostGrosze?: number | null;
  days?: number;
};

export const campaignType = pgEnum("campaign_type", ["seasonal", "offer", "event", "news", "showcase"]);
export const campaignStatus = pgEnum("campaign_status", ["draft", "scheduled", "sending", "paused", "sent", "cancelled"]);
export const deliveryMode = pgEnum("delivery_mode", ["one_channel", "all_channels"]);

/** Saved audiences ("VIP", "Auta z USA", "Klienci renowacji"). */
export const segments = pgTable("segments", {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  filter: jsonb().$type<AudienceFilter>().notNull().default({}),
  ...auditColumns,
});

/** Marketing campaigns (spec §7). Admin only. */
export const campaigns = pgTable(
  "campaigns",
  {
    id: uuid().primaryKey().defaultRandom(),
    name: text().notNull(),
    type: campaignType().notNull(),
    status: campaignStatus().notNull().default("draft"),
    filter: jsonb().$type<AudienceFilter>().notNull().default({}),
    segmentId: uuid().references(() => segments.id, { onDelete: "set null" }),
    channels: messageChannel().array().notNull().default([]),
    deliveryMode: deliveryMode().notNull().default("one_channel"),
    content: jsonb().$type<CampaignContent>().notNull().default({}),
    extras: jsonb().$type<CampaignExtras>().notNull().default({}),
    schedule: jsonb().$type<CampaignSchedule>().notNull().default({ mode: "now" }),
    dailyLimit: integer().notNull().default(20),
    /** Test send (required before scheduling) and the content it covered. */
    testSentAt: ts(),
    testHash: text(),
    /** Next run (scheduled or yearly). */
    nextRunAt: ts(),
    runs: integer().notNull().default(0),
    lastRunAt: ts(),
    stats: jsonb().$type<CampaignStats>().notNull().default({}),
    ...auditColumns,
  },
  (t) => [index("campaigns_status_idx").on(t.status, t.nextRunAt)],
);

/** One row per customer (and channel) per run; skipped customers carry the reason. */
export const campaignRecipients = pgTable(
  "campaign_recipients",
  {
    id: uuid().primaryKey().defaultRandom(),
    campaignId: uuid()
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    run: integer().notNull(),
    customerId: uuid()
      .notNull()
      .references(() => users.id),
    channel: messageChannel(),
    outboundMessageId: uuid(),
    skippedReason: text(),
    sendAfter: ts(),
    ...auditColumns,
  },
  (t) => [
    index("campaign_recipients_campaign_idx").on(t.campaignId, t.run),
    index("campaign_recipients_customer_idx").on(t.customerId),
  ],
);

/** Event invitations with RSVP (spec §7). */
export const events = pgTable("events", {
  id: uuid().primaryKey().defaultRandom(),
  campaignId: uuid().references(() => campaigns.id, { onDelete: "set null" }),
  title: text().notNull(),
  description: text(),
  startsAt: ts().notNull(),
  endsAt: ts(),
  place: text().notNull(),
  photoAssetId: uuid(),
  /** Places including guests; null = no limit. */
  capacity: integer(),
  rsvpDeadline: ts(),
  vipOnly: boolean().notNull().default(false),
  vipEarlyAccessUntil: ts(),
  /** Extra guests per RSVP. */
  plusOnesAllowed: integer().notNull().default(0),
  cancelledAt: ts(),
  ...auditColumns,
});

export const rsvpStatus = pgEnum("rsvp_status", ["yes", "no", "waitlist"]);

export const eventRsvps = pgTable(
  "event_rsvps",
  {
    id: uuid().primaryKey().defaultRandom(),
    eventId: uuid()
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    customerId: uuid()
      .notNull()
      .references(() => users.id),
    status: rsvpStatus().notNull(),
    guests: integer().notNull().default(0),
    vehicleId: uuid().references(() => vehicles.id, { onDelete: "set null" }),
    checkedInAt: ts(),
    /** Day-before reminder sent. */
    remindedAt: ts(),
    ...auditColumns,
  },
  (t) => [uniqueIndex("event_rsvps_event_customer_key").on(t.eventId, t.customerId), index("event_rsvps_event_idx").on(t.eventId, t.status)],
);
