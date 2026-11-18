import { desc } from "drizzle-orm";
import { assertAdmin, type Actor } from "../authz/actor";
import { db } from "../db/client";
import { outboundMessages } from "../db/schema";
import { outboxEnabled } from "../env";
import { DomainError } from "../errors";
import { SECRET_TEMPLATE_KEYS } from "./template-defaults";

/**
 * Development and demo only: the latest messages, as the fake providers
 * "sent" them. Admins only, and sign-in codes and invite links stay hidden
 * here too (A-22): an admin must not be able to sign in as a customer or take
 * over another person's staff invite. `npm run demo:code` prints the codes a
 * demo needs.
 */
export async function outboxMessages(actor: Actor, limit = 50) {
  assertAdmin(actor);
  if (!outboxEnabled()) throw new DomainError("not_found");
  const rows = await db
    .select({
      id: outboundMessages.id,
      channel: outboundMessages.channel,
      status: outboundMessages.status,
      templateKey: outboundMessages.templateKey,
      to: outboundMessages.to,
      subject: outboundMessages.subject,
      body: outboundMessages.bodyRendered,
      error: outboundMessages.error,
      createdAt: outboundMessages.createdAt,
    })
    .from(outboundMessages)
    .orderBy(desc(outboundMessages.createdAt))
    .limit(limit);
  return rows.map((m) => (m.templateKey && SECRET_TEMPLATE_KEYS.has(m.templateKey) ? { ...m, body: null, hidden: true } : { ...m, hidden: false }));
}
