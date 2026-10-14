import { index, jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { ts } from "./common";

/**
 * Append-only (enforced by a trigger). Every change to visits, items, costs,
 * statuses, consents, roles and campaigns lands here (spec §11).
 */
export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid().primaryKey().defaultRandom(),
    /** Null for system actions. */
    actorId: uuid(),
    entity: text().notNull(),
    entityId: text(),
    action: text().notNull(),
    before: jsonb(),
    after: jsonb(),
    reason: text(),
    at: ts().notNull().defaultNow(),
    ip: text(),
    userAgent: text(),
    createdAt: ts().notNull().defaultNow(),
    updatedAt: ts().notNull().defaultNow(),
    createdBy: uuid(),
  },
  (t) => [
    index("audit_log_entity_idx").on(t.entity, t.entityId),
    index("audit_log_at_idx").on(t.at),
    index("audit_log_actor_idx").on(t.actorId),
  ],
);
