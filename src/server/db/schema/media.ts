import { sql } from "drizzle-orm";
import { bigint, boolean, check, index, integer, jsonb, pgEnum, pgTable, real, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { auditColumns, ts } from "./common";
import { users } from "./users";
import { vehicles } from "./vehicles";
import { serviceItems, visits } from "./visits";

export const mediaType = pgEnum("media_type", ["photo", "video"]);
export const mediaStatus = pgEnum("media_status", ["uploading", "processing", "ready", "failed"]);
/** przyjęcie, diagnoza, w trakcie, wymienione części, gotowe (spec §4). */
export const mediaStage = pgEnum("media_stage", ["intake", "diagnosis", "in_progress", "replaced_parts", "done"]);

export type MediaVariants = {
  /** Photo for display (WebP, longest edge 2560 px, no EXIF). */
  display?: string;
  /** Small preview for lists and posters. */
  thumb?: string;
  /** Video MP4 fallback (H.264/AAC). */
  mp4?: string;
  /** Video HLS playlist and its segment files (relative to the asset folder). */
  hls?: { playlist: string; segments: string[] };
  /** True when processing was skipped (e.g. no FFmpeg on this machine) and the original is served. */
  unprocessed?: boolean;
};

/** Photos and videos. Files live in private storage and are served only via signed, expiring URLs. */
export const mediaAssets = pgTable(
  "media_assets",
  {
    id: uuid().primaryKey().defaultRandom(),
    type: mediaType().notNull(),
    /** Null only for campaign images uploaded by an admin. */
    vehicleId: uuid().references(() => vehicles.id, { onDelete: "cascade" }),
    campaignId: uuid(),
    visitId: uuid().references(() => visits.id, { onDelete: "cascade" }),
    serviceItemId: uuid().references(() => serviceItems.id, { onDelete: "set null" }),
    progressUpdateId: uuid(),
    recommendationId: uuid(),
    stage: mediaStage(),
    caption: text(),
    /** Key of the uploaded original in storage. */
    storageKey: text().notNull(),
    originalName: text(),
    mimeType: text(),
    size: bigint({ mode: "number" }).notNull().default(0),
    width: integer(),
    height: integer(),
    durationSeconds: real(),
    variants: jsonb().$type<MediaVariants>().notNull().default({}),
    status: mediaStatus().notNull().default("uploading"),
    error: text(),
    visibleToCustomer: boolean().notNull().default(true),
    /** R8: only with the customer's media_use consent and plates blurred. */
    marketingOk: boolean().notNull().default(false),
    platesBlurred: boolean().notNull().default(false),
    uploadedBy: uuid().references(() => users.id),
    ...auditColumns,
  },
  (t) => [
    index("media_assets_visit_idx").on(t.visitId, t.createdAt),
    index("media_assets_vehicle_idx").on(t.vehicleId, t.createdAt),
    index("media_assets_update_idx").on(t.progressUpdateId),
    check("media_assets_owner", sql`${t.vehicleId} IS NOT NULL OR ${t.campaignId} IS NOT NULL`),
  ],
);

export const notifyChoice = pgEnum("notify_choice", ["none", "push_email", "sms"]);

/** Short text plus media on the visit timeline: "Krzysztof · 14:20 · 6 zdjęć" (spec §4). */
export const progressUpdates = pgTable(
  "progress_updates",
  {
    id: uuid().primaryKey().defaultRandom(),
    visitId: uuid()
      .notNull()
      .references(() => visits.id, { onDelete: "cascade" }),
    authorId: uuid()
      .notNull()
      .references(() => users.id),
    text: text(),
    /** Media stage or a renovation step key. */
    stage: text(),
    notify: notifyChoice().notNull().default("none"),
    visibleToCustomer: boolean().notNull().default(true),
    publishedAt: ts().notNull().defaultNow(),
    /** Set when this update was covered by a customer notification. */
    notifiedAt: ts(),
    ...auditColumns,
  },
  (t) => [index("progress_updates_visit_idx").on(t.visitId, t.publishedAt)],
);

/** Web push subscriptions (one per device/browser). */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    endpoint: text().notNull(),
    p256dh: text().notNull(),
    auth: text().notNull(),
    userAgent: text(),
    lastUsedAt: ts(),
    failedAt: ts(),
    ...auditColumns,
  },
  (t) => [uniqueIndex("push_subscriptions_endpoint_key").on(t.endpoint), index("push_subscriptions_user_idx").on(t.userId)],
);

export type ShortLinkScope =
  | { type: "visit"; visitId: string }
  | { type: "vehicle"; vehicleId: string }
  | { type: "garage" }
  /** Campaign links: the event page (RSVP by link) or the campaign page. */
  | { type: "event"; eventId: string }
  | { type: "campaign"; campaignId: string }
  /** Marketing opt-out for one channel. */
  | { type: "optout"; channel: "sms" | "email" | "push" }
  /** The periodic mileage question: the customer may enter mileage for these cars without signing in (1.1.0). */
  | { type: "mileage"; vehicleIds: string[] };

/**
 * Short links in messages (spec §6). The token (≥ 128 bits) is stored as an
 * HMAC; signed-out visitors get a read-only view of that one item.
 */
export const shortLinks = pgTable(
  "short_links",
  {
    id: uuid().primaryKey().defaultRandom(),
    tokenHash: text().notNull(),
    /** In-app path for a signed-in owner, e.g. /garaz/<vehicle>/wizyty/<visit>. */
    target: text().notNull(),
    customerId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    scope: jsonb().$type<ShortLinkScope>().notNull(),
    expiresAt: ts().notNull(),
    clicks: integer().notNull().default(0),
    revokedAt: ts(),
    /** Campaign the link was sent in (click counts). */
    campaignId: uuid(),
    ...auditColumns,
  },
  (t) => [uniqueIndex("short_links_token_key").on(t.tokenHash), index("short_links_campaign_idx").on(t.campaignId)],
);
