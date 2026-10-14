import type { DbOrTx } from "../db/client";
import { auditLog } from "../db/schema";

/** Who did it and from where. Built once per request by the auth layer. */
export type AuditContext = {
  actorId: string | null;
  ip?: string | null;
  userAgent?: string | null;
};

export const SYSTEM: AuditContext = { actorId: null };

export type AuditEntry = {
  entity: string;
  entityId?: string | null;
  action: string;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
};

/** Append one audit row. Call inside the same transaction as the change. */
export async function recordAudit(conn: DbOrTx, ctx: AuditContext, entry: AuditEntry) {
  await conn.insert(auditLog).values({
    actorId: ctx.actorId,
    entity: entry.entity,
    entityId: entry.entityId ?? null,
    action: entry.action,
    before: entry.before === undefined ? null : redact(entry.before),
    after: entry.after === undefined ? null : redact(entry.after),
    reason: entry.reason ?? null,
    ip: ctx.ip ?? null,
    userAgent: ctx.userAgent ?? null,
    createdBy: ctx.actorId,
  });
}

const SECRET_KEYS = new Set(["passwordHash", "totpSecretEnc", "tokenHash", "password"]);

/** Never write secrets into the audit log. */
function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        SECRET_KEYS.has(k) ? (v == null ? v : "[redacted]") : redact(v),
      ]),
    );
  }
  return value;
}
