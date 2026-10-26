import { and, count, desc, eq, gt, inArray, isNotNull, sql } from "drizzle-orm";
import { grossOf } from "@/lib/money";
import { recordAudit } from "../audit/log";
import { assertStaff, auditContext, type Actor } from "../authz/actor";
import { hasCapability } from "../authz/capabilities";
import { addDays, now } from "../clock";
import { db, type Tx } from "../db/client";
import { quotes, recommendations, serviceActions, serviceItems, users, type PartLine } from "../db/schema";
import { DomainError, validationError, type FieldIssue } from "../errors";
import {
  closeSupersededReminders,
  removeSourceReminder,
  upsertSourceReminder,
} from "../reminders/service";
import { nextSeasonStart, warsawDay } from "@/lib/calendar";
import { getSettings } from "../settings/service";
import { needsExtraApproval } from "./rules";
import { assertEditable, lockVisit, parseApproval } from "./service";

export type ItemKind = (typeof serviceItems.$inferSelect)["kind"];
export const ITEM_KINDS: ItemKind[] = ["replaced", "repaired", "inspected", "adjusted", "cleaned_protected", "other"];

export type ItemInput = {
  serviceActionId?: string | null;
  name: string;
  kind: ItemKind;
  component?: string | null;
  description?: string | null;
  parts?: PartLine[];
  labourHours?: number | null;
  /** Explicit labour amount; when null, hours × configured rate (if known). */
  labourNetGrosze?: number | null;
  partsNetGrosze?: number | null;
  vatRate?: number | null;
  /** undefined = whoever records it; null = nobody yet (proposed work). */
  performedBy?: string | null;
  /** YYYY-MM-DD. */
  performedAt?: string | null;
  torqueConfirmed?: boolean;
  extraApproval?: { method?: string | null; at?: string | null; note?: string | null } | null;
  /** undefined = pre-fill from the catalogue interval; null = cleared. */
  nextDueDate?: string | null;
  nextDueKm?: number | null;
  visibleToCustomer?: boolean;
  resolvesRecommendationId?: string | null;
  /** Required when editing a closed visit. */
  editReason?: string | null;
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function addMonths(date: Date, months: number) {
  const d = new Date(date);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}

function validateItem(input: ItemInput) {
  const issues: FieldIssue[] = [];
  const name = input.name.trim();
  if (!name) issues.push({ field: "name", code: "required" });
  if (!ITEM_KINDS.includes(input.kind)) issues.push({ field: "kind", code: "invalid" });
  const parts = (input.parts ?? [])
    .map((p) => ({ name: p.name.trim(), brand: p.brand?.trim() || null, partNo: p.partNo?.trim() || null, qty: Number(p.qty) }))
    .filter((p) => p.name);
  if (parts.some((p) => !Number.isFinite(p.qty) || p.qty <= 0 || p.qty > 10_000)) issues.push({ field: "parts", code: "invalid_qty" });
  for (const [f, v] of [
    ["labourNetGrosze", input.labourNetGrosze],
    ["partsNetGrosze", input.partsNetGrosze],
  ] as const) {
    if (v != null && (!Number.isInteger(v) || v < 0 || v > 100_000_000)) issues.push({ field: f, code: "invalid_amount" });
  }
  if (input.labourHours != null && (!Number.isFinite(input.labourHours) || input.labourHours < 0 || input.labourHours > 1000)) {
    issues.push({ field: "labourHours", code: "invalid_amount" });
  }
  if (input.vatRate != null && (!Number.isFinite(input.vatRate) || input.vatRate < 0 || input.vatRate > 100)) {
    issues.push({ field: "vatRate", code: "invalid_amount" });
  }
  if (input.performedAt && !DATE_RE.test(input.performedAt)) issues.push({ field: "performedAt", code: "invalid_date" });
  if (input.nextDueDate && !DATE_RE.test(input.nextDueDate)) issues.push({ field: "nextDueDate", code: "invalid_date" });
  if (input.nextDueKm != null && (!Number.isInteger(input.nextDueKm) || input.nextDueKm < 0)) issues.push({ field: "nextDueKm", code: "invalid_mileage" });
  if (issues.length) throw validationError(issues);
  return { name, parts };
}

export async function syncItemReminder(tx: Tx, item: typeof serviceItems.$inferSelect, actorId: string) {
  await upsertSourceReminder(tx, {
    vehicleId: item.vehicleId,
    sourceType: "item",
    sourceId: item.id,
    title: item.name,
    dueDate: item.nextDueDate,
    dueKm: item.nextDueKm,
    serviceActionId: item.serviceActionId,
    actorId,
  });
  if (item.serviceActionId) await closeSupersededReminders(tx, item.vehicleId, item.serviceActionId, item.id);
}

async function resolveRecommendation(tx: Tx, vehicleId: string, recommendationId: string | null | undefined, itemId: string) {
  if (!recommendationId) return;
  const [rec] = await tx
    .update(recommendations)
    .set({ status: "done", resolvedByItemId: itemId })
    .where(and(eq(recommendations.id, recommendationId), eq(recommendations.vehicleId, vehicleId)))
    .returning({ id: recommendations.id });
  if (!rec) throw validationError([{ field: "resolvesRecommendationId", code: "invalid" }]);
  await removeSourceReminder(tx, "recommendation", rec.id);
}

async function computeMoney(tx: Tx, actor: Actor, input: ItemInput, previous?: typeof serviceItems.$inferSelect) {
  const pricing = await getSettings("pricing", tx);
  // Without costs.edit, money fields are kept (update) or left empty (create).
  if (!hasCapability(actor.user, "costs.edit")) {
    return {
      labourHours: input.labourHours ?? previous?.labourHours ?? null,
      labourNetGrosze: previous?.labourNetGrosze ?? 0,
      partsNetGrosze: previous?.partsNetGrosze ?? 0,
      vatRate: previous?.vatRate ?? pricing.defaultVatRate,
    };
  }
  const hours = input.labourHours ?? null;
  const labour =
    input.labourNetGrosze != null
      ? input.labourNetGrosze
      : hours != null && pricing.labourRateNetGrosze != null
        ? Math.round(hours * pricing.labourRateNetGrosze)
        : 0;
  return {
    labourHours: hours,
    labourNetGrosze: labour,
    partsNetGrosze: input.partsNetGrosze ?? 0,
    vatRate: input.vatRate ?? pricing.defaultVatRate,
  };
}

async function assertPerformer(tx: Tx, id: string) {
  const [u] = await tx.select({ role: users.role }).from(users).where(eq(users.id, id)).limit(1);
  if (!u || u.role === "customer") throw validationError([{ field: "performedBy", code: "invalid" }]);
}

/**
 * What the customer is deciding on can't change under them: while an initial
 * quote waits, the visit's items are frozen; while an additional quote waits,
 * its own items are. Withdrawing the quote unlocks them.
 */
async function assertNotQuoted(tx: Tx, visitId: string, itemId: string | null) {
  const open = await tx
    .select({ type: quotes.type, lines: quotes.lines })
    .from(quotes)
    .where(and(eq(quotes.visitId, visitId), eq(quotes.status, "sent")));
  for (const q of open) {
    if (q.type === "initial" || (itemId && q.lines.some((l) => l.itemId === itemId))) throw new DomainError("quote_open_locked");
  }
}

/**
 * R2 after the scope was approved: an approval (method + time, or "in
 * scope"), or "quote" — the item waits for the customer's decision on an
 * additional quote in the app.
 */
function extraApprovalFor(input: ItemInput["extraApproval"], actorId: string, scopeApproved: boolean) {
  if (input?.method === "quote") {
    if (!scopeApproved) return { extraApproval: null, approvalStatus: "approved" as const };
    return { extraApproval: null, approvalStatus: "pending" as const };
  }
  const extraApproval = parseApproval(input ?? {}, actorId, { allowInScope: true });
  return { extraApproval, approvalStatus: "approved" as const };
}

export async function addItem(actor: Actor, visitId: string, input: ItemInput) {
  assertStaff(actor);
  const { name, parts } = validateItem(input);
  return db.transaction(async (tx) => {
    const { visit } = await lockVisit(tx, visitId);
    assertEditable(actor, visit, input.editReason);
    await assertNotQuoted(tx, visitId, null);
    const action = input.serviceActionId
      ? (await tx.select().from(serviceActions).where(eq(serviceActions.id, input.serviceActionId)).limit(1))[0]
      : null;
    if (input.serviceActionId && !action) throw validationError([{ field: "serviceActionId", code: "invalid" }]);
    // R5: torque wrench on wheels, suspension and brakes.
    if (action?.requiresTorque && !input.torqueConfirmed) throw new DomainError("rule_r5_torque");
    // R2: no extra work without the customer's consent (who, when, how) — or an additional quote they decide on.
    const scopeApproved = needsExtraApproval({ scopeApproved: !!visit.scopeApproval, isBackfill: visit.isBackfill });
    const { extraApproval, approvalStatus } = extraApprovalFor(input.extraApproval, actor.user.id, scopeApproved);
    if (scopeApproved && !extraApproval && approvalStatus !== "pending") {
      throw new DomainError("rule_r2_extra_approval");
    }
    // null: nobody yet (work proposed in a quote); left out: whoever records it.
    const performedBy = input.performedBy === null ? null : input.performedBy ?? actor.user.id;
    if (performedBy) await assertPerformer(tx, performedBy);
    const performedAt = input.performedAt ? new Date(`${input.performedAt}T12:00:00Z`) : visit.isBackfill ? visit.checkedInAt : now();
    const money = await computeMoney(tx, actor, input);
    const nextDueDate =
      input.nextDueDate !== undefined
        ? input.nextDueDate || null
        : action?.seasonStart
          ? nextSeasonStart(performedAt.toISOString().slice(0, 10), action.seasonStart)
          : action?.intervalMonths
            ? addMonths(performedAt, action.intervalMonths)
            : null;
    const nextDueKm =
      input.nextDueKm !== undefined
        ? input.nextDueKm
        : action?.intervalKm && visit.mileageInKm != null
          ? visit.mileageInKm + action.intervalKm
          : null;
    const [{ n }] = await tx.select({ n: count() }).from(serviceItems).where(eq(serviceItems.visitId, visitId));
    const [item] = await tx
      .insert(serviceItems)
      .values({
        visitId,
        vehicleId: visit.vehicleId,
        serviceActionId: action?.id ?? null,
        name,
        categoryId: action?.categoryId ?? null,
        kind: input.kind,
        component: input.component?.trim() || null,
        description: input.description?.trim() || null,
        parts,
        ...money,
        grossGrosze: grossOf(money.labourNetGrosze + money.partsNetGrosze, money.vatRate),
        performedBy,
        performedAt,
        torqueConfirmed: !!input.torqueConfirmed,
        extraApproval,
        approvalStatus,
        nextDueDate,
        nextDueKm,
        // The customer sees what they are asked to approve.
        visibleToCustomer: approvalStatus === "pending" ? true : input.visibleToCustomer ?? true,
        resolvesRecommendationId: input.resolvesRecommendationId ?? null,
        sortOrder: n,
        createdBy: actor.user.id,
      })
      .returning();
    // Work waiting for the customer's decision creates no reminder yet; accepting the quote does.
    if (approvalStatus === "approved") await syncItemReminder(tx, item, actor.user.id);
    await resolveRecommendation(tx, visit.vehicleId, input.resolvesRecommendationId, item.id);
    await recordAudit(tx, auditContext(actor), {
      entity: "service_item",
      entityId: item.id,
      action: "create",
      after: { ...item, visitId },
      reason: input.editReason ?? null,
    });
    return item;
  });
}

export async function updateItem(actor: Actor, itemId: string, input: ItemInput) {
  assertStaff(actor);
  const { name, parts } = validateItem(input);
  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(serviceItems).where(eq(serviceItems.id, itemId)).for("update").limit(1);
    if (!before) throw new DomainError("not_found");
    const { visit } = await lockVisit(tx, before.visitId);
    assertEditable(actor, visit, input.editReason);
    await assertNotQuoted(tx, visit.id, itemId);
    const action = before.serviceActionId
      ? (await tx.select().from(serviceActions).where(eq(serviceActions.id, before.serviceActionId)).limit(1))[0]
      : null;
    if (action?.requiresTorque && !input.torqueConfirmed) throw new DomainError("rule_r5_torque");
    const performedBy = input.performedBy === null ? null : input.performedBy ?? before.performedBy ?? actor.user.id;
    if (performedBy) await assertPerformer(tx, performedBy);
    const money = await computeMoney(tx, actor, input, before);
    // A new approval (e.g. the customer agreed by phone after all) or a move to an additional quote.
    const scopeApproved = needsExtraApproval({ scopeApproved: !!visit.scopeApproval, isBackfill: visit.isBackfill });
    const approval = input.extraApproval?.method
      ? extraApprovalFor(input.extraApproval, actor.user.id, scopeApproved)
      : { extraApproval: before.extraApproval, approvalStatus: before.approvalStatus };
    const extraApproval = approval.extraApproval;
    const next = {
      name,
      kind: input.kind,
      component: input.component?.trim() || null,
      description: input.description?.trim() || null,
      parts,
      ...money,
      grossGrosze: grossOf(money.labourNetGrosze + money.partsNetGrosze, money.vatRate),
      performedBy,
      performedAt: input.performedAt ? new Date(`${input.performedAt}T12:00:00Z`) : before.performedAt,
      torqueConfirmed: !!input.torqueConfirmed,
      extraApproval,
      approvalStatus: approval.approvalStatus,
      nextDueDate: input.nextDueDate !== undefined ? input.nextDueDate || null : before.nextDueDate,
      nextDueKm: input.nextDueKm !== undefined ? input.nextDueKm : before.nextDueKm,
      visibleToCustomer: approval.approvalStatus === "pending" ? true : input.visibleToCustomer ?? before.visibleToCustomer,
      resolvesRecommendationId: input.resolvesRecommendationId ?? before.resolvesRecommendationId,
    };
    const [item] = await tx.update(serviceItems).set(next).where(eq(serviceItems.id, itemId)).returning();
    if (item.approvalStatus === "approved") await syncItemReminder(tx, item, actor.user.id);
    else await removeSourceReminder(tx, "item", item.id);
    if (input.resolvesRecommendationId && input.resolvesRecommendationId !== before.resolvesRecommendationId) {
      await resolveRecommendation(tx, visit.vehicleId, input.resolvesRecommendationId, item.id);
    }
    const { createdAt: _c, updatedAt: _u, ...beforeValues } = before;
    await recordAudit(tx, auditContext(actor), {
      entity: "service_item",
      entityId: itemId,
      action: "update",
      before: beforeValues,
      after: next,
      reason: input.editReason ?? null,
    });
    return item;
  });
}

export async function deleteItem(actor: Actor, itemId: string, editReason?: string | null) {
  assertStaff(actor);
  await db.transaction(async (tx) => {
    const [before] = await tx.select().from(serviceItems).where(eq(serviceItems.id, itemId)).limit(1);
    if (!before) throw new DomainError("not_found");
    const { visit } = await lockVisit(tx, before.visitId);
    assertEditable(actor, visit, editReason);
    await assertNotQuoted(tx, visit.id, itemId);
    await tx.delete(serviceItems).where(eq(serviceItems.id, itemId));
    await removeSourceReminder(tx, "item", itemId);
    const { createdAt: _c, updatedAt: _u, ...beforeValues } = before;
    await recordAudit(tx, auditContext(actor), { entity: "service_item", entityId: itemId, action: "delete", before: beforeValues, reason: editReason ?? null });
  });
}

/** "Quick add" chips: the 8 most-used actions in the last year, else the catalogue's quick-add flags (spec §4). */
export async function quickAddActions(limit = 8) {
  const since = addDays(now(), -365);
  const used = await db
    .select({ id: serviceItems.serviceActionId, n: count() })
    .from(serviceItems)
    .where(and(isNotNull(serviceItems.serviceActionId), gt(serviceItems.createdAt, since)))
    .groupBy(serviceItems.serviceActionId)
    .orderBy(desc(count()))
    .limit(limit);
  const ids = used.map((u) => u.id!).filter(Boolean);
  const top = ids.length ? await db.select().from(serviceActions).where(and(inArray(serviceActions.id, ids), eq(serviceActions.active, true))) : [];
  const ordered = ids.map((id) => top.find((a) => a.id === id)).filter((a): a is NonNullable<typeof a> => !!a);
  if (ordered.length < limit) {
    const flagged = await db
      .select()
      .from(serviceActions)
      .where(and(eq(serviceActions.quickAdd, true), eq(serviceActions.active, true)))
      .orderBy(serviceActions.namePl);
    for (const a of flagged) if (ordered.length < limit && !ordered.some((o) => o.id === a.id)) ordered.push(a);
  }
  return ordered;
}

// ---------------------------------------------------------- recommendations

export type RecommendationInput = {
  title: string;
  reason?: string | null;
  severity: "urgent" | "soon" | "monitor";
  dueDate?: string | null;
  dueKm?: number | null;
  costMinGrosze?: number | null;
  costMaxGrosze?: number | null;
  visibleToCustomer?: boolean;
};

async function syncRecommendationReminder(tx: Tx, rec: typeof recommendations.$inferSelect, actorId: string) {
  if (rec.status === "open" || rec.status === "scheduled") {
    await upsertSourceReminder(tx, {
      vehicleId: rec.vehicleId,
      sourceType: "recommendation",
      sourceId: rec.id,
      title: rec.title,
      dueDate: rec.dueDate,
      dueKm: rec.dueKm,
      actorId,
    });
  } else {
    await removeSourceReminder(tx, "recommendation", rec.id);
  }
}

function validateRecommendation(input: RecommendationInput) {
  const issues: FieldIssue[] = [];
  if (!input.title.trim()) issues.push({ field: "title", code: "required" });
  if (!["urgent", "soon", "monitor"].includes(input.severity)) issues.push({ field: "severity", code: "invalid" });
  if (input.dueDate && !DATE_RE.test(input.dueDate)) issues.push({ field: "dueDate", code: "invalid_date" });
  if (input.costMinGrosze != null && input.costMaxGrosze != null && input.costMinGrosze > input.costMaxGrosze) {
    issues.push({ field: "costMaxGrosze", code: "invalid_amount" });
  }
  if (issues.length) throw validationError(issues);
}

export async function addRecommendation(actor: Actor, vehicleId: string, visitId: string | null, input: RecommendationInput) {
  assertStaff(actor);
  validateRecommendation(input);
  const canCost = hasCapability(actor.user, "costs.edit");
  return db.transaction(async (tx) => {
    if (visitId) {
      const { visit } = await lockVisit(tx, visitId);
      if (visit.vehicleId !== vehicleId) throw new DomainError("not_found");
    }
    const [rec] = await tx
      .insert(recommendations)
      .values({
        vehicleId,
        visitId,
        title: input.title.trim(),
        reason: input.reason?.trim() || null,
        severity: input.severity,
        dueDate: input.dueDate || null,
        dueKm: input.dueKm ?? null,
        costMinGrosze: canCost ? input.costMinGrosze ?? null : null,
        costMaxGrosze: canCost ? input.costMaxGrosze ?? null : null,
        visibleToCustomer: input.visibleToCustomer ?? true,
        createdBy: actor.user.id,
      })
      .returning();
    await syncRecommendationReminder(tx, rec, actor.user.id);
    await recordAudit(tx, auditContext(actor), { entity: "recommendation", entityId: rec.id, action: "create", after: rec });
    return rec;
  });
}

export async function setRecommendationStatus(
  actor: Actor,
  id: string,
  status: "open" | "scheduled" | "done" | "declined",
  declinedReason?: string | null,
) {
  assertStaff(actor);
  if (status === "declined" && !declinedReason?.trim()) throw new DomainError("reason_required");
  await db.transaction(async (tx) => {
    const [before] = await tx.select().from(recommendations).where(eq(recommendations.id, id)).limit(1);
    if (!before) throw new DomainError("not_found");
    const [rec] = await tx
      .update(recommendations)
      .set({ status, declinedReason: status === "declined" ? declinedReason!.trim() : null })
      .where(eq(recommendations.id, id))
      .returning();
    await syncRecommendationReminder(tx, rec, actor.user.id);
    await recordAudit(tx, auditContext(actor), {
      entity: "recommendation",
      entityId: id,
      action: "status",
      before: { status: before.status },
      after: { status, declinedReason },
    });
  });
}

export async function recommendationsForVehicle(vehicleId: string, opts: { customerView?: boolean } = {}) {
  return db
    .select()
    .from(recommendations)
    .where(
      opts.customerView
        ? and(
            eq(recommendations.vehicleId, vehicleId),
            eq(recommendations.visibleToCustomer, true),
            inArray(recommendations.status, ["open", "scheduled"]),
            // "Nie teraz" hides it until the snooze ends.
            sql`(${recommendations.snoozedUntil} is null or ${recommendations.snoozedUntil} <= ${warsawDay(now())})`,
          )
        : eq(recommendations.vehicleId, vehicleId),
    )
    .orderBy(
      sql`case ${recommendations.severity} when 'urgent' then 0 when 'soon' then 1 else 2 end`,
      desc(recommendations.createdAt),
    );
}
