import { jsonb, pgTable, text } from "drizzle-orm/pg-core";
import { ts } from "./common";

/**
 * Installation-level state written by the system, one row per key: the
 * installation id and SESSION_SECRET check, the worker's heartbeat, the last
 * backup (src/server/system/state.ts). Admin settings live in `settings`.
 */
export const systemState = pgTable("system_state", {
  key: text().primaryKey(),
  value: jsonb().notNull(),
  updatedAt: ts().notNull().defaultNow(),
});
