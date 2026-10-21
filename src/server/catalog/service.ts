import { and, asc, eq, ne } from "drizzle-orm";
import { recordAudit } from "../audit/log";
import { assertAdmin, auditContext, type Actor } from "../authz/actor";
import { db } from "../db/client";
import { serviceActions, serviceCategories } from "../db/schema";
import { DomainError, validationError, type FieldIssue } from "../errors";
import { TEMPLATE_DEFAULTS } from "../messaging/template-defaults";
import { ITEM_KINDS, type ItemKind } from "../visits/items";

export type ServiceActionInput = {
  namePl: string;
  categoryId: string;
  defaultKind: ItemKind;
  intervalMonths: number | null;
  intervalKm: number | null;
  /** MM-DD, both or neither. */
  seasonStart: string | null;
  seasonEnd: string | null;
  requiresTorque: boolean;
  quickAdd: boolean;
  reminderTemplateKey: string | null;
  whyItMattersPl: string | null;
  notePl: string | null;
};

const MONTH_DAY = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** Reminder templates an action can point to (keys starting with "reminder_"). */
export function reminderTemplateKeys(): string[] {
  return [...new Set(TEMPLATE_DEFAULTS.filter((t) => t.key.startsWith("reminder_")).map((t) => t.key))].sort();
}

export async function listCatalog() {
  const [categories, actions] = await Promise.all([
    db.select().from(serviceCategories).orderBy(asc(serviceCategories.sortOrder)),
    db.select().from(serviceActions).orderBy(asc(serviceActions.namePl)),
  ]);
  return { categories, actions };
}

export async function getServiceAction(actor: Actor, id: string) {
  assertAdmin(actor);
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new DomainError("not_found");
  const [row] = await db.select().from(serviceActions).where(eq(serviceActions.id, id)).limit(1);
  if (!row) throw new DomainError("not_found");
  return row;
}

async function validate(input: ServiceActionInput, id: string | null) {
  const issues: FieldIssue[] = [];
  const namePl = input.namePl.trim();
  if (!namePl) issues.push({ field: "namePl", code: "required" });
  else {
    const [clash] = await db
      .select({ id: serviceActions.id })
      .from(serviceActions)
      .where(id ? and(eq(serviceActions.namePl, namePl), ne(serviceActions.id, id)) : eq(serviceActions.namePl, namePl))
      .limit(1);
    if (clash) issues.push({ field: "namePl", code: "duplicate_name" });
  }
  const [cat] = await db.select({ id: serviceCategories.id }).from(serviceCategories).where(eq(serviceCategories.id, input.categoryId)).limit(1);
  if (!cat) issues.push({ field: "categoryId", code: "required" });
  if (!ITEM_KINDS.includes(input.defaultKind)) issues.push({ field: "defaultKind", code: "invalid" });
  for (const [field, v, max] of [
    ["intervalMonths", input.intervalMonths, 240],
    ["intervalKm", input.intervalKm, 1_000_000],
  ] as const) {
    if (v != null && (!Number.isInteger(v) || v <= 0 || v > max)) issues.push({ field, code: "invalid" });
  }
  const start = input.seasonStart?.trim() || null;
  const end = input.seasonEnd?.trim() || null;
  if (!!start !== !!end) issues.push({ field: start ? "seasonEnd" : "seasonStart", code: "season_pair" });
  if (start && !MONTH_DAY.test(start)) issues.push({ field: "seasonStart", code: "invalid_month_day" });
  if (end && !MONTH_DAY.test(end)) issues.push({ field: "seasonEnd", code: "invalid_month_day" });
  if (input.reminderTemplateKey && !reminderTemplateKeys().includes(input.reminderTemplateKey)) {
    issues.push({ field: "reminderTemplateKey", code: "invalid" });
  }
  if ((input.whyItMattersPl?.trim().length ?? 0) > 160) issues.push({ field: "whyItMattersPl", code: "too_long_160" });
  if (issues.length) throw validationError(issues);
  return {
    namePl,
    categoryId: input.categoryId,
    defaultKind: input.defaultKind,
    intervalMonths: input.intervalMonths,
    intervalKm: input.intervalKm,
    seasonStart: start,
    seasonEnd: end,
    requiresTorque: input.requiresTorque,
    quickAdd: input.quickAdd,
    reminderTemplateKey: input.reminderTemplateKey || null,
    whyItMattersPl: input.whyItMattersPl?.trim() || null,
    notePl: input.notePl?.trim() || null,
  };
}

/**
 * Create or edit a catalogue action (spec §9). Existing items keep their own
 * copy of name and next-due dates; the catalogue only pre-fills new items.
 */
export async function saveServiceAction(actor: Actor, id: string | null, input: ServiceActionInput) {
  assertAdmin(actor);
  const values = await validate(input, id);
  return db.transaction(async (tx) => {
    if (id) {
      const [before] = await tx.select().from(serviceActions).where(eq(serviceActions.id, id)).for("update").limit(1);
      if (!before) throw new DomainError("not_found");
      const [row] = await tx.update(serviceActions).set(values).where(eq(serviceActions.id, id)).returning();
      const { createdAt: _c, updatedAt: _u, ...beforeValues } = before;
      await recordAudit(tx, auditContext(actor), { entity: "service_action", entityId: id, action: "update", before: beforeValues, after: values });
      return row;
    }
    const [row] = await tx.insert(serviceActions).values({ ...values, createdBy: actor.user.id }).returning();
    await recordAudit(tx, auditContext(actor), { entity: "service_action", entityId: row.id, action: "create", after: values });
    return row;
  });
}

/** Archive (hide from new items) or restore an action. History keeps pointing to it. */
export async function setServiceActionActive(actor: Actor, id: string, active: boolean) {
  assertAdmin(actor);
  await db.transaction(async (tx) => {
    const [row] = await tx.update(serviceActions).set({ active }).where(eq(serviceActions.id, id)).returning({ id: serviceActions.id });
    if (!row) throw new DomainError("not_found");
    await recordAudit(tx, auditContext(actor), { entity: "service_action", entityId: id, action: active ? "restore" : "archive", after: { active } });
  });
}
