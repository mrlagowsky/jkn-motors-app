import { and, count, desc, eq, isNull, ne, or, sql } from "drizzle-orm";
import { now } from "../clock";
import { db } from "../db/client";
import { outboundMessages } from "../db/schema";

/**
 * Customer-facing reads. Every query is scoped by the signed-in customer's id
 * on the server (spec §2) — callers pass actor.user.id, never an id from the
 * request.
 */

/** Inbox copies only of messages that went (or are going) out now: not scheduled for later, not withdrawn. */
const delivered = () =>
  and(
    ne(outboundMessages.status, "cancelled"),
    or(isNull(outboundMessages.sendAfter), sql`${outboundMessages.sendAfter} <= ${now()}`),
  );

export async function inboxFor(customerId: string, limit = 50) {
  return db
    .select({
      id: outboundMessages.id,
      channel: outboundMessages.channel,
      subject: outboundMessages.subject,
      body: outboundMessages.bodyRendered,
      createdAt: outboundMessages.createdAt,
      readAt: outboundMessages.readAt,
    })
    .from(outboundMessages)
    .where(and(eq(outboundMessages.userId, customerId), eq(outboundMessages.inInbox, true), delivered()))
    .orderBy(desc(sql`coalesce(${outboundMessages.sendAfter}, ${outboundMessages.createdAt})`))
    .limit(limit);
}

export async function unreadCount(customerId: string) {
  const [row] = await db
    .select({ n: count() })
    .from(outboundMessages)
    .where(
      and(eq(outboundMessages.userId, customerId), eq(outboundMessages.inInbox, true), isNull(outboundMessages.readAt), delivered()),
    );
  return row?.n ?? 0;
}

export async function markInboxRead(customerId: string) {
  await db
    .update(outboundMessages)
    .set({ readAt: now() })
    .where(
      and(eq(outboundMessages.userId, customerId), eq(outboundMessages.inInbox, true), isNull(outboundMessages.readAt), delivered()),
    );
}
