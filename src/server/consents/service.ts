import { and, desc, eq } from "drizzle-orm";
import { recordAudit, type AuditContext } from "../audit/log";
import { now } from "../clock";
import { db, type DbOrTx } from "../db/client";
import { consents } from "../db/schema";
import { getSettings } from "../settings/service";

export type ConsentType = (typeof consents.$inferSelect)["type"];
export type ConsentMethod = (typeof consents.$inferSelect)["method"];

/** The four toggles shown on the staff phone and at activation, all off by default (spec §3). */
export const CUSTOMER_TOGGLES = ["service_reminders", "marketing_sms", "marketing_email", "media_use"] as const;
export type CustomerToggle = (typeof CUSTOMER_TOGGLES)[number];

export type ConsentState = { granted: boolean; at: Date | null; method: ConsentMethod | null };

/** Latest row per type wins; a type never recorded is "not granted". */
export async function getConsents(userId: string, conn: DbOrTx = db): Promise<Record<ConsentType, ConsentState>> {
  const rows = await conn
    .select()
    .from(consents)
    .where(eq(consents.userId, userId))
    .orderBy(desc(consents.at), desc(consents.createdAt));
  const out = {} as Record<ConsentType, ConsentState>;
  for (const type of consents.type.enumValues) {
    const latest = rows.find((r) => r.type === type);
    out[type] = latest
      ? { granted: latest.granted, at: latest.at, method: latest.method }
      : { granted: false, at: null, method: null };
  }
  return out;
}

export async function hasConsent(userId: string, type: ConsentType, conn: DbOrTx = db) {
  const [latest] = await conn
    .select({ granted: consents.granted })
    .from(consents)
    .where(and(eq(consents.userId, userId), eq(consents.type, type)))
    .orderBy(desc(consents.at), desc(consents.createdAt))
    .limit(1);
  return latest?.granted ?? false;
}

/**
 * Record consent changes for one customer. Appends a row only for values that
 * actually change. Callers must ensure the customer themself made the choice:
 * on their own device (method "app"), on a staff phone handed to them
 * ("in_person_staff_device", with the witness), or via an opt-out link.
 */
export async function recordConsents(
  conn: DbOrTx,
  userId: string,
  changes: Partial<Record<ConsentType, boolean>>,
  meta: { method: ConsentMethod; witnessEmployeeId?: string | null },
  ctx: AuditContext,
) {
  const current = await getConsents(userId, conn);
  const legal = await getSettings("legal", conn);
  const policyVersion = legal.policyVersion ?? "draft";
  const at = now();
  const rows = Object.entries(changes)
    .filter(([type, granted]) => granted !== undefined && current[type as ConsentType].granted !== granted)
    .map(([type, granted]) => ({
      userId,
      type: type as ConsentType,
      granted: granted as boolean,
      at,
      policyVersion,
      method: meta.method,
      witnessEmployeeId: meta.witnessEmployeeId ?? null,
      createdBy: ctx.actorId,
    }));
  if (rows.length === 0) return 0;
  await conn.insert(consents).values(rows);
  await recordAudit(conn, ctx, {
    entity: "consent",
    entityId: userId,
    action: "change",
    before: Object.fromEntries(rows.map((r) => [r.type, current[r.type].granted])),
    after: Object.fromEntries(rows.map((r) => [r.type, r.granted])),
    reason: meta.method,
  });
  return rows.length;
}
