import { and, asc, desc, eq, ilike, isNull, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { assertAdmin, auditContext, type Actor } from "../authz/actor";
import { db } from "../db/client";
import { auditLog, users } from "../db/schema";
import { recordAudit } from "./log";

export type AuditFilter = {
  /** Free text: entity id, action, reason, or anything in before/after. */
  q?: string | null;
  entity?: string | null;
  /** A staff id, or "system" for actions without an actor. */
  actorId?: string | null;
  /** YYYY-MM-DD in Europe/Warsaw, inclusive. */
  from?: string | null;
  to?: string | null;
};

export const AUDIT_PAGE_SIZE = 100;
/** Largest CSV export [PROPOZYCJA]. */
export const AUDIT_CSV_MAX = 50_000;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f-]{36}$/i;

/** Normalise filter values from a query string; anything malformed is dropped. */
export function readAuditFilter(sp: Record<string, string | string[] | undefined>): AuditFilter {
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string).trim() : "");
  const actor = one("actor");
  return {
    q: one("q").slice(0, 200) || null,
    entity: /^[a-z_]{1,40}$/.test(one("entity")) ? one("entity") : null,
    actorId: actor === "system" || UUID.test(actor) ? actor : null,
    from: DATE.test(one("from")) ? one("from") : null,
    to: DATE.test(one("to")) ? one("to") : null,
  };
}

function where(f: AuditFilter): SQL | undefined {
  const conds: SQL[] = [];
  if (f.entity) conds.push(eq(auditLog.entity, f.entity));
  if (f.actorId === "system") conds.push(isNull(auditLog.actorId));
  else if (f.actorId) conds.push(eq(auditLog.actorId, f.actorId));
  if (f.from) conds.push(sql`${auditLog.at} >= (${f.from}::date)::timestamp at time zone 'Europe/Warsaw'`);
  if (f.to) conds.push(sql`${auditLog.at} < (${f.to}::date + 1)::timestamp at time zone 'Europe/Warsaw'`);
  if (f.q) {
    const like = `%${f.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    conds.push(
      or(
        eq(auditLog.entityId, f.q),
        ilike(auditLog.action, like),
        ilike(auditLog.reason, like),
        sql`${auditLog.before}::text ilike ${like}`,
        sql`${auditLog.after}::text ilike ${like}`,
      )!,
    );
  }
  return conds.length ? and(...conds) : undefined;
}

function baseQuery() {
  const actor = alias(users, "actor");
  return db
    .select({
      id: auditLog.id,
      at: auditLog.at,
      entity: auditLog.entity,
      entityId: auditLog.entityId,
      action: auditLog.action,
      before: auditLog.before,
      after: auditLog.after,
      reason: auditLog.reason,
      ip: auditLog.ip,
      actorId: auditLog.actorId,
      actorFirst: actor.firstName,
      actorLast: actor.lastName,
      actorEmail: actor.email,
    })
    .from(auditLog)
    .leftJoin(actor, eq(actor.id, auditLog.actorId));
}

/** Searchable who, what, when, before and after (spec §9). Newest first. */
export async function searchAudit(actor: Actor, filter: AuditFilter, page = 0) {
  assertAdmin(actor);
  const rows = await baseQuery()
    .where(where(filter))
    .orderBy(desc(auditLog.at), desc(auditLog.id))
    .limit(AUDIT_PAGE_SIZE + 1)
    .offset(Math.max(0, page) * AUDIT_PAGE_SIZE);
  return { rows: rows.slice(0, AUDIT_PAGE_SIZE), hasMore: rows.length > AUDIT_PAGE_SIZE };
}

/** Values for the filter selects. */
export async function auditFilterOptions(actor: Actor) {
  assertAdmin(actor);
  const [entities, staff] = await Promise.all([
    db.selectDistinct({ entity: auditLog.entity }).from(auditLog).orderBy(asc(auditLog.entity)),
    db
      .select({ id: users.id, firstName: users.firstName, lastName: users.lastName })
      .from(users)
      .where(or(eq(users.role, "admin"), eq(users.role, "employee")))
      .orderBy(asc(users.firstName)),
  ]);
  return { entities: entities.map((e) => e.entity), staff };
}

/** One CSV cell: quoted, and never a formula when opened in a spreadsheet. */
function cell(value: unknown): string {
  let s = value == null ? "" : typeof value === "string" ? value : value instanceof Date ? value.toISOString() : JSON.stringify(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

/**
 * CSV export of a filtered audit log, for Excel in Polish locale: UTF-8 with
 * BOM and ";" separators [PROPOZYCJA]. The export itself is audited.
 */
export async function exportAuditCsv(actor: Actor, filter: AuditFilter) {
  assertAdmin(actor);
  const rows = await baseQuery().where(where(filter)).orderBy(desc(auditLog.at), desc(auditLog.id)).limit(AUDIT_CSV_MAX);
  const header = ["at_utc", "actor", "actor_email", "entity", "entity_id", "action", "reason", "ip", "before", "after"];
  const lines = rows.map((r) =>
    [
      r.at,
      r.actorFirst ? `${r.actorFirst} ${r.actorLast ?? ""}`.trim() : "system",
      r.actorEmail,
      r.entity,
      r.entityId,
      r.action,
      r.reason,
      r.ip,
      r.before,
      r.after,
    ]
      .map(cell)
      .join(";"),
  );
  await recordAudit(db, auditContext(actor), { entity: "audit_log", action: "export", after: { filter, rows: rows.length } });
  return { csv: `﻿${[header.map(cell).join(";"), ...lines].join("\r\n")}\r\n`, rows: rows.length };
}
