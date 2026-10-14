import { and, count, desc, eq, isNull } from "drizzle-orm";
import { db } from "../db/client";
import { outboundMessages } from "../db/schema";

/**
 * Customer-facing reads. Every query is scoped by the signed-in customer's id
 * on the server (spec §2) — callers pass actor.user.id, never an id from the
 * request.
 */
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
    .where(and(eq(outboundMessages.userId, customerId), eq(outboundMessages.inInbox, true)))
    .orderBy(desc(outboundMessages.createdAt))
    .limit(limit);
}

export async function unreadCount(customerId: string) {
  const [row] = await db
    .select({ n: count() })
    .from(outboundMessages)
    .where(
      and(eq(outboundMessages.userId, customerId), eq(outboundMessages.inInbox, true), isNull(outboundMessages.readAt)),
    );
  return row?.n ?? 0;
}

export async function markInboxRead(customerId: string) {
  await db
    .update(outboundMessages)
    .set({ readAt: new Date() })
    .where(
      and(eq(outboundMessages.userId, customerId), eq(outboundMessages.inInbox, true), isNull(outboundMessages.readAt)),
    );
}
