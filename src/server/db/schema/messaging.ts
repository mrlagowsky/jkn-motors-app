import { boolean, index, integer, pgEnum, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { auditColumns, ts } from "./common";
import { users } from "./users";

export const messageChannel = pgEnum("message_channel", ["sms", "email", "push"]);
export const messageKind = pgEnum("message_kind", ["operational", "marketing"]);
/** "cancelled": a scheduled send withdrawn (paused campaign, rescheduled appointment). */
export const messageStatus = pgEnum("message_status", ["queued", "sent", "delivered", "failed", "cancelled"]);
export const senderType = pgEnum("sender_type", ["employee", "system", "campaign"]);

/** Admin-editable templates per event and channel (spec §6). */
export const messageTemplates = pgTable(
  "message_templates",
  {
    id: uuid().primaryKey().defaultRandom(),
    /** Event key, e.g. "account_invite", "sign_in_code". */
    key: text().notNull(),
    channel: messageChannel().notNull(),
    kind: messageKind().notNull().default("operational"),
    /** Short human label for the admin list. */
    labelPl: text().notNull(),
    subject: text(),
    bodyPl: text().notNull(),
    /** Placeholders the body may use, e.g. ["imię", "pojazd", "link"]. */
    placeholders: text().array().notNull().default([]),
    active: boolean().notNull().default(true),
    ...auditColumns,
  },
  (t) => [uniqueIndex("message_templates_key_channel_key").on(t.key, t.channel)],
);

/** Every message sent to a person: the customer's communication log and in-app inbox. */
export const outboundMessages = pgTable(
  "outbound_messages",
  {
    id: uuid().primaryKey().defaultRandom(),
    /** Recipient user (customer or employee). */
    userId: uuid().references(() => users.id, { onDelete: "set null" }),
    channel: messageChannel().notNull(),
    kind: messageKind().notNull().default("operational"),
    templateKey: text(),
    senderType: senderType().notNull().default("system"),
    senderId: uuid().references(() => users.id),
    /** Recipient address (phone, email or push endpoint). [PII] */
    to: text().notNull(),
    subject: text(),
    bodyRendered: text().notNull(),
    /** Optional HTML body for email. */
    htmlRendered: text(),
    /** In-app path a push notification opens. */
    url: text(),
    /** Copied to the customer's in-app inbox (false for sign-in codes). */
    inInbox: boolean().notNull().default(true),
    status: messageStatus().notNull().default("queued"),
    providerMessageId: text(),
    smsParts: integer(),
    /** Grosze. */
    cost: integer(),
    error: text(),
    attempts: integer().notNull().default(0),
    sendAfter: ts(),
    sentAt: ts(),
    deliveredAt: ts(),
    openedAt: ts(),
    clickedAt: ts(),
    readAt: ts(),
    /** Campaign that sent it (results, pause). */
    campaignId: uuid(),
    /** A failed send someone in "Do kontaktu" has dealt with. */
    handledAt: ts(),
    handledBy: uuid().references(() => users.id),
    ...auditColumns,
  },
  (t) => [
    index("outbound_messages_user_idx").on(t.userId, t.createdAt),
    index("outbound_messages_status_idx").on(t.status),
    index("outbound_messages_campaign_idx").on(t.campaignId),
  ],
);
