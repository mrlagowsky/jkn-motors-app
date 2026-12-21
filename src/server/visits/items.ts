import { and, asc, count, desc, eq, gt, inArray, isNotNull, sql } from "drizzle-orm";
import { warsawDay } from "@/lib/calendar";
import { grossOf } from "@/lib/money";
import { toKm } from "@/lib/vehicle";
import { recordAudit } from "../audit/log";
import { assertStaff, auditContext, type Actor } from "../authz/actor";
import { hasCapability } from "../authz/capabilities";
import { nextDueFor, vehicleIntervals, withVehicleIntervals } from "../catalog/intervals";
import { addDays, now } from "../clock";
import { db, type Tx } from "../db/client";
import { quotes, recommendations, serviceActions, serviceItems, users, visits, type PartLine } from "../db/schema";
import { DomainError, validationError, type FieldIssue } from "../errors";
import { syncItemReminders, syncRecommendationReminder } from "../reminders/lifecycle";
import type { Settings } from "../settings/registry";
import { getSettings } from "../settings/service";
import { needsExtraApproval } from "./rules";
import { assertEditable, checkIn, lockVisit, parseApproval, type CheckInInput, type Visit } from "./service";

export type ItemKind = (typeof serviceItems.$inferSelect)["kind"];
export const ITEM_KINDS: ItemKind[] = ["replaced", "repaired", "inspected", "adjusted", "cleaned_protected", "other"];

/** Pozycje saved in one go (owner feedback 26.11.2026: several at once). */
export const MAX_LINES = 30;

/** One pozycja: what was done. One service_item per line, so reminders stay per action. */
export type ItemLineInput = {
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
  /** The top of a price range, gross ("od … do …", owner 15.12.2026); null = one price. Above the line's gross. */
  grossMaxGrosze?: number | null;
  /** The price is an estimate ("szacowany koszt robocizny"), said so to the customer. */
  priceEstimated?: boolean;
  torqueConfirmed?: boolean;
  /** undefined = from the car's effective interval (nextDueFor); null = cleared. */
  nextDueDate?: string | null;
  nextDueKm?: number | null;
  /** undefined = the batch's shared choice. */
  visibleToCustomer?: boolean;
  resolvesRecommendationId?: string | null;
};

/** What a batch of pozycje shares: who, when, VAT, visibility, R2 consent, reason. */
export type ItemsShared = {
  /** undefined = whoever records it; null = nobody yet (proposed work) or unknown (a historic entry). */
  performedBy?: string | null;
  /** YYYY-MM-DD. Ignored on a historic entry: its pozycje take the entry's date. */
  performedAt?: string | null;
  vatRate?: number | null;
  visibleToCustomer?: boolean;
  /** R2, once for the whole batch. */
  extraApproval?: { method?: string | null; at?: string | null; note?: string | null } | null;
  /** Only where editReasonRequired (changing or deleting work on a handed-over zlecenie). */
  editReason?: string | null;
};

/** A single pozycja with its own shared fields (the one-item form, updateItem). */
export type ItemInput = ItemLineInput & ItemsShared;

type FieldOf = (index: number, field: string) => string;
const singleField: FieldOf = (_i, field) => field;
const lineField: FieldOf = (i, field) => `lines.${i}.${field}`;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type PreparedLine = ItemLineInput & { name: string; parts: PartLine[] };

function validateLine(input: ItemLineInput, at: (field: string) => string) {
  const issues: FieldIssue[] = [];
  const name = (input.name ?? "").trim();
  if (!name) issues.push({ field: at("name"), code: "required" });
  if (!ITEM_KINDS.includes(input.kind)) issues.push({ field: at("kind"), code: "invalid" });
  const parts = (input.parts ?? [])
    .map((p) => ({ name: p.name.trim(), brand: p.brand?.trim() || null, partNo: p.partNo?.trim() || null, qty: Number(p.qty) }))
    .filter((p) => p.name);
  if (parts.some((p) => !Number.isFinite(p.qty) || p.qty <= 0 || p.qty > 10_000)) issues.push({ field: at("parts"), code: "invalid_qty" });
  for (const [f, v] of [
    ["labourNetGrosze", input.labourNetGrosze],
    ["partsNetGrosze", input.partsNetGrosze],
    ["grossMaxGrosze", input.grossMaxGrosze],
  ] as const) {
    if (v != null && (!Number.isInteger(v) || v < 0 || v > 100_000_000)) issues.push({ field: at(f), code: "invalid_amount" });
  }
  if (input.labourHours != null && (!Number.isFinite(input.labourHours) || input.labourHours < 0 || input.labourHours > 1000)) {
    issues.push({ field: at("labourHours"), code: "invalid_amount" });
  }
  if (input.nextDueDate && !DATE_RE.test(input.nextDueDate)) issues.push({ field: at("nextDueDate"), code: "invalid_date" });
  if (input.nextDueKm != null && (!Number.isInteger(input.nextDueKm) || input.nextDueKm < 0)) issues.push({ field: at("nextDueKm"), code: "invalid_mileage" });
  return { line: { ...input, name, parts } as PreparedLine, issues };
}

function validateShared(shared: ItemsShared): FieldIssue[] {
  const issues: FieldIssue[] = [];
  if (shared.vatRate != null && (!Number.isFinite(shared.vatRate) || shared.vatRate < 0 || shared.vatRate > 100)) {
    issues.push({ field: "vatRate", code: "invalid_amount" });
  }
  if (shared.performedAt && !DATE_RE.test(shared.performedAt)) issues.push({ field: "performedAt", code: "invalid_date" });
  return issues;
}

function prepareLines(lines: ItemLineInput[], fieldOf: FieldOf) {
  const issues: FieldIssue[] = [];
  const prepared = lines.map((l, i) => {
    const r = validateLine(l, (f) => fieldOf(i, f));
    issues.push(...r.issues);
    return r.line;
  });
  return { prepared, issues };
}

/** A batch: at least `min` lines, at most MAX_LINES, each catalogue action once (one reminder per action). */
function checkLineCount(lines: ItemLineInput[], min: number) {
  if (lines.length < min) throw new DomainError("lines_required", { issues: [{ field: "lines", code: "lines_required" }] });
  if (lines.length > MAX_LINES) throw new DomainError("too_many_lines", { max: MAX_LINES, issues: [{ field: "lines", code: "too_many_lines" }] });
  const seen = new Set<string>();
  const duplicates: FieldIssue[] = [];
  lines.forEach((l, i) => {
    if (!l.serviceActionId) return;
    if (seen.has(l.serviceActionId)) duplicates.push({ field: lineField(i, "serviceActionId"), code: "duplicate_line" });
    seen.add(l.serviceActionId);
  });
  if (duplicates.length) throw new DomainError("duplicate_line", { issues: duplicates });
}

const batchIdOrNull = (v: string | null | undefined) => (v && UUID_RE.test(v) ? v : null);

/**
 * A batch sent again (same batchId) is a plain retry only when it posts the
 * lines already saved, in order: the same catalogue action (or none) and the
 * same name. Anything else — a line added or changed after a lost response —
 * would be dropped silently, so it is refused with a clear message instead.
 */
function assertSameBatch(saved: (typeof serviceItems.$inferSelect)[], lines: PreparedLine[]) {
  const same =
    saved.length === lines.length &&
    saved.every((s, i) => (s.serviceActionId ?? "").toLowerCase() === (lines[i].serviceActionId || "").toLowerCase() && s.name === lines[i].name);
  if (!same) throw new DomainError("batch_already_saved", { savedCount: saved.length });
}

/**
 * The car's item reminders (and the recommendations its items resolve)
 * follow the record: agreed work only, the latest work per service action
 * (src/server/reminders/lifecycle.ts).
 */
export async function syncItemReminder(tx: Tx, item: typeof serviceItems.$inferSelect, actorId: string) {
  await syncItemReminders(tx, item.vehicleId, actorId);
}

/** The recommendation an item resolves must be on the same car. */
async function assertRecommendation(tx: Tx, vehicleId: string, recommendationId: string | null | undefined, field = "resolvesRecommendationId") {
  if (!recommendationId) return;
  const [rec] = await tx
    .select({ id: recommendations.id })
    .from(recommendations)
    .where(and(eq(recommendations.id, recommendationId), eq(recommendations.vehicleId, vehicleId)))
    .limit(1);
  if (!rec) throw validationError([{ field, code: "invalid" }]);
}

type Pricing = Settings<"pricing">;

/**
 * The line's money: net amounts, VAT, the gross, and an optional range top. The range top must lie
 * above the gross (else `field` gets "max_below_min"); without a gross there is no range either.
 */
function computeMoney(
  pricing: Pricing,
  actor: Actor,
  input: Pick<ItemInput, "labourHours" | "labourNetGrosze" | "partsNetGrosze" | "vatRate" | "grossMaxGrosze" | "priceEstimated">,
  previous?: typeof serviceItems.$inferSelect,
  field = "grossMax",
) {
  const net = netMoney(pricing, actor, input, previous);
  const grossGrosze = grossOf(net.labourNetGrosze + net.partsNetGrosze, net.vatRate);
  if (!hasCapability(actor.user, "costs.edit")) {
    return { ...net, grossGrosze, grossMaxGrosze: previous?.grossMaxGrosze ?? null, priceEstimated: previous?.priceEstimated ?? false };
  }
  const max = input.grossMaxGrosze ?? null;
  if (max != null && max <= grossGrosze) throw validationError([{ field, code: "max_below_min" }]);
  return { ...net, grossGrosze, grossMaxGrosze: max, priceEstimated: !!input.priceEstimated };
}

function netMoney(pricing: Pricing, actor: Actor, input: Pick<ItemInput, "labourHours" | "labourNetGrosze" | "partsNetGrosze" | "vatRate">, previous?: typeof serviceItems.$inferSelect) {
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

/** R5 (owner decision 26.11.2026): blocking only when the admin switched it on, never on a historic entry. */
async function torqueEnforced(tx: Tx, visit: Visit) {
  if (visit.isBackfill) return false;
  return (await getSettings("checklists", tx)).torqueRequired;
}

/**
 * The one insert path for new pozycje (one or many), inside the caller's
 * transaction with the visit locked. Per batch: editability, the quote lock,
 * R2 (one approval for all lines), the performer and the pricing; per line:
 * the catalogue action, R5 (only when enforced), the next due from the car's
 * effective interval, the money. One multi-row insert, one reminder sync,
 * one audit row per pozycja. Any bad line saves nothing.
 */
export async function insertItems(
  tx: Tx,
  actor: Actor,
  visit: Visit,
  shared: ItemsShared,
  lines: PreparedLine[],
  opts: { batchId?: string | null; fieldOf?: FieldOf; honourDate?: boolean } = {},
) {
  const fieldOf = opts.fieldOf ?? lineField;
  assertEditable(actor, visit, shared.editReason, { change: "create" });
  await assertNotQuoted(tx, visit.id, null);

  const ids = [...new Set(lines.map((l) => l.serviceActionId).filter((id): id is string => !!id))];
  const badIds = ids.filter((id) => !UUID_RE.test(id));
  const found = ids.length > badIds.length ? await tx.select().from(serviceActions).where(inArray(serviceActions.id, ids.filter((id) => UUID_RE.test(id)))) : [];
  const actionOf = new Map(found.map((a) => [a.id, a]));
  const unknown = lines.flatMap((l, i) => (l.serviceActionId && !actionOf.has(l.serviceActionId) ? [{ field: fieldOf(i, "serviceActionId"), code: "invalid" }] : []));
  if (unknown.length) throw validationError(unknown);

  // R5: torque wrench on wheels, suspension and brakes — a confirmation, required only when enforced.
  if (await torqueEnforced(tx, visit)) {
    const missing = lines.flatMap((l, i) =>
      l.serviceActionId && actionOf.get(l.serviceActionId)?.requiresTorque && !l.torqueConfirmed ? [{ field: fieldOf(i, "torqueConfirmed"), code: "rule_r5_torque" }] : [],
    );
    if (missing.length) throw new DomainError("rule_r5_torque", { issues: missing });
  }

  // R2: no extra work without the customer's consent (who, when, how) — or an additional quote they decide on. Once per batch.
  const scopeApproved = needsExtraApproval({ scopeApproved: !!visit.scopeApproval, isBackfill: visit.isBackfill });
  const { extraApproval, approvalStatus } = extraApprovalFor(shared.extraApproval, actor.user.id, scopeApproved);
  if (scopeApproved && !extraApproval && approvalStatus !== "pending") {
    throw new DomainError("rule_r2_extra_approval", { issues: [{ field: "extraMethod", code: "rule_r2_extra_approval" }] });
  }

  // null: nobody yet (work proposed in a quote) or unknown; left out: whoever records it.
  const performedBy = shared.performedBy === null ? null : shared.performedBy ?? actor.user.id;
  if (performedBy) await assertPerformer(tx, performedBy);

  const recSeen = new Set<string>();
  for (const [i, l] of lines.entries()) {
    if (!l.resolvesRecommendationId) continue;
    if (recSeen.has(l.resolvesRecommendationId)) throw validationError([{ field: fieldOf(i, "resolvesRecommendationId"), code: "invalid" }]);
    recSeen.add(l.resolvesRecommendationId);
    await assertRecommendation(tx, visit.vehicleId, l.resolvesRecommendationId, fieldOf(i, "resolvesRecommendationId"));
  }

  // F5: a historic entry is one day — its pozycje take the entry's date (the one-item API may still name one).
  const explicitDay = shared.performedAt ? new Date(`${shared.performedAt}T12:00:00Z`) : null;
  const performedAt = visit.isBackfill ? (opts.honourDate && explicitDay ? explicitDay : visit.checkedInAt) : explicitDay ?? now();
  const performedDay = warsawDay(performedAt);
  const pricing = await getSettings("pricing", tx);
  const overrides = await vehicleIntervals(tx, visit.vehicleId);
  const [{ n }] = await tx.select({ n: count() }).from(serviceItems).where(eq(serviceItems.visitId, visit.id));
  const batchId = opts.batchId ?? null;

  const rows = lines.map((l, i) => {
    const action = l.serviceActionId ? actionOf.get(l.serviceActionId)! : null;
    // The car's own interval (F7) where it has one, else the catalogue's.
    const effective = action ? withVehicleIntervals([action], overrides)[0] : null;
    const due = nextDueFor({ performedDay, mileageInKm: visit.mileageInKm }, effective);
    const money = computeMoney(pricing, actor, { ...l, vatRate: shared.vatRate }, undefined, fieldOf(i, "grossMax"));
    return {
      visitId: visit.id,
      vehicleId: visit.vehicleId,
      serviceActionId: action?.id ?? null,
      name: l.name,
      categoryId: action?.categoryId ?? null,
      kind: l.kind,
      component: l.component?.trim() || null,
      description: l.description?.trim() || null,
      parts: l.parts,
      ...money,
      performedBy,
      performedAt,
      torqueConfirmed: !!l.torqueConfirmed,
      extraApproval,
      approvalStatus,
      nextDueDate: l.nextDueDate !== undefined ? l.nextDueDate || null : due.nextDueDate,
      nextDueKm: l.nextDueKm !== undefined ? l.nextDueKm : due.nextDueKm,
      // The customer sees what they are asked to approve.
      visibleToCustomer: approvalStatus === "pending" ? true : l.visibleToCustomer ?? shared.visibleToCustomer ?? true,
      resolvesRecommendationId: l.resolvesRecommendationId ?? null,
      sortOrder: n + i,
      batchId,
      createdBy: actor.user.id,
    };
  });
  if (rows.length === 0) return [];
  const items = (await tx.insert(serviceItems).values(rows).returning()).sort((a, b) => a.sortOrder - b.sortOrder);
  // Proposed work, or work waiting for the customer's decision, creates no reminder yet; approving the scope or the quote does.
  await syncItemReminders(tx, visit.vehicleId, actor.user.id);
  for (const item of items) {
    await recordAudit(tx, auditContext(actor), {
      entity: "service_item",
      entityId: item.id,
      action: "create",
      after: { ...item, visitId: visit.id, batchSize: items.length },
      reason: shared.editReason?.trim() || null,
    });
  }
  return items;
}

/** One pozycja (the single form, the API, the demo seed). An explicit date still wins, also on a historic entry. */
export async function addItem(actor: Actor, visitId: string, input: ItemInput) {
  assertStaff(actor);
  const { prepared, issues } = prepareLines([input], singleField);
  issues.push(...validateShared(input));
  if (issues.length) throw validationError(issues);
  return db.transaction(async (tx) => {
    const { visit } = await lockVisit(tx, visitId);
    const [item] = await insertItems(tx, actor, visit, input, prepared, { fieldOf: singleField, honourDate: true });
    return item;
  });
}

/**
 * Several pozycje in one go (owner feedback 26.11.2026, main priority): 1 to
 * MAX_LINES lines, each catalogue action once; all or nothing. `batchId`
 * (one per form instance) makes a repeated submit — a retry after a timeout
 * on the workshop wifi — return the rows already saved instead of adding them twice;
 * a resend with different lines is refused (batch_already_saved), never half-applied.
 */
export async function addItems(actor: Actor, visitId: string, input: { batchId?: string | null; shared?: ItemsShared; lines: ItemLineInput[] }) {
  assertStaff(actor);
  const shared = input.shared ?? {};
  checkLineCount(input.lines, 1);
  const { prepared, issues } = prepareLines(input.lines, lineField);
  issues.push(...validateShared(shared));
  if (issues.length) throw validationError(issues);
  const batchId = batchIdOrNull(input.batchId);
  return db.transaction(async (tx) => {
    const { visit } = await lockVisit(tx, visitId);
    if (batchId) {
      const saved = await tx
        .select()
        .from(serviceItems)
        .where(and(eq(serviceItems.visitId, visitId), eq(serviceItems.batchId, batchId)))
        .orderBy(asc(serviceItems.sortOrder));
      if (saved.length) {
        assertSameBatch(saved, prepared);
        return saved;
      }
    }
    return insertItems(tx, actor, visit, shared, prepared, { batchId, fieldOf: lineField });
  });
}

export type BackfillEntryInput = {
  /** YYYY-MM-DD: the day of the paper card / the other workshop's invoice. */
  date: string;
  externalWorkshopName?: string | null;
  mileage?: CheckInInput["mileage"];
  customerRequest?: string | null;
  /** Its pozycje (optional: they can be added later). They all take the entry's date. */
  items?: { batchId?: string | null; shared?: Pick<ItemsShared, "performedBy" | "vatRate" | "visibleToCustomer">; lines: ItemLineInput[] };
};

/**
 * "Dodaj wpis historyczny" on one screen: the historic entry (checkIn's
 * backfill path) and its pozycje in ONE transaction — an invalid line saves
 * neither. No order number, no R2/R5, no reason (owner feedback 26.11.2026).
 */
export async function addBackfillEntry(actor: Actor, vehicleId: string, input: BackfillEntryInput) {
  assertStaff(actor);
  const lines = input.items?.lines ?? [];
  const shared: ItemsShared = {
    // Unknown unless chosen: never the person typing the card in.
    performedBy: input.items?.shared?.performedBy ?? null,
    vatRate: input.items?.shared?.vatRate ?? null,
    visibleToCustomer: input.items?.shared?.visibleToCustomer,
  };
  checkLineCount(lines, 0);
  const { prepared, issues } = prepareLines(lines, lineField);
  issues.push(...validateShared(shared));
  if (!DATE_RE.test(input.date) || new Date(`${input.date}T00:00:00Z`) > now()) issues.unshift({ field: "backfillDate", code: "invalid_date" });
  if (issues.length) throw validationError(issues);

  const batchId = batchIdOrNull(input.items?.batchId);
  if (batchId && prepared.length) {
    // The same form sent twice (a retry after a timeout): the entry it already saved —
    // only when nothing was changed in between (date, mileage, workshop, lines).
    const [saved] = await db
      .select({ visitId: serviceItems.visitId })
      .from(serviceItems)
      .where(and(eq(serviceItems.vehicleId, vehicleId), eq(serviceItems.batchId, batchId)))
      .limit(1);
    if (saved) {
      const [entry] = await db
        .select({ checkedInAt: visits.checkedInAt, mileageInKm: visits.mileageInKm, externalWorkshopName: visits.externalWorkshopName })
        .from(visits)
        .where(eq(visits.id, saved.visitId))
        .limit(1);
      const items = await db
        .select()
        .from(serviceItems)
        .where(and(eq(serviceItems.visitId, saved.visitId), eq(serviceItems.batchId, batchId)))
        .orderBy(asc(serviceItems.sortOrder));
      const mileageKm = input.mileage ? toKm(input.mileage.value, input.mileage.unit) : null;
      const sameEntry =
        !!entry &&
        warsawDay(entry.checkedInAt) === input.date &&
        entry.mileageInKm === mileageKm &&
        (entry.externalWorkshopName ?? null) === (input.externalWorkshopName?.trim() || null);
      if (!sameEntry) throw new DomainError("batch_already_saved", { savedCount: items.length });
      assertSameBatch(items, prepared);
      return { visitId: saved.visitId, items };
    }
  }

  let items: (typeof serviceItems.$inferSelect)[] = [];
  const visit = await checkIn(
    actor,
    vehicleId,
    {
      mileage: input.mileage ?? null,
      customerRequest: input.customerRequest ?? null,
      backfill: { date: input.date, externalWorkshopName: input.externalWorkshopName ?? null },
    },
    {
      inTransaction: async (tx, v) => {
        if (prepared.length) items = await insertItems(tx, actor, v, shared, prepared, { batchId, fieldOf: lineField });
      },
    },
  );
  return { visitId: visit.id, items };
}

export async function updateItem(actor: Actor, itemId: string, input: ItemInput) {
  assertStaff(actor);
  const { prepared, issues } = prepareLines([input], singleField);
  issues.push(...validateShared(input));
  if (issues.length) throw validationError(issues);
  const { name, parts } = prepared[0];
  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(serviceItems).where(eq(serviceItems.id, itemId)).for("update").limit(1);
    if (!before) throw new DomainError("not_found");
    const { visit } = await lockVisit(tx, before.visitId);
    assertEditable(actor, visit, input.editReason, { change: "update" });
    await assertNotQuoted(tx, visit.id, itemId);
    const action = before.serviceActionId
      ? (await tx.select().from(serviceActions).where(eq(serviceActions.id, before.serviceActionId)).limit(1))[0]
      : null;
    // R5 only when the admin enforces it, never on a historic entry: correcting an old record never blocks.
    if (action?.requiresTorque && !input.torqueConfirmed && (await torqueEnforced(tx, visit))) {
      throw new DomainError("rule_r5_torque", { issues: [{ field: "torqueConfirmed", code: "rule_r5_torque" }] });
    }
    const performedBy = input.performedBy === null ? null : input.performedBy ?? before.performedBy ?? actor.user.id;
    if (performedBy) await assertPerformer(tx, performedBy);
    const money = computeMoney(await getSettings("pricing", tx), actor, input, before);
    if (input.resolvesRecommendationId && input.resolvesRecommendationId !== before.resolvesRecommendationId) {
      await assertRecommendation(tx, visit.vehicleId, input.resolvesRecommendationId);
    }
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
    // Editing an older item never takes the reminder from newer work; a changed due date starts a new cycle.
    await syncItemReminders(tx, item.vehicleId, actor.user.id);
    const { createdAt: _c, updatedAt: _u, ...beforeValues } = before;
    await recordAudit(tx, auditContext(actor), {
      entity: "service_item",
      entityId: itemId,
      action: "update",
      before: beforeValues,
      after: next,
      reason: input.editReason?.trim() || null,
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
    assertEditable(actor, visit, editReason, { change: "delete" });
    await assertNotQuoted(tx, visit.id, itemId);
    await tx.delete(serviceItems).where(eq(serviceItems.id, itemId));
    // Its reminder closes (the log stays); what it superseded, or the recommendation it resolved, opens again.
    await syncItemReminders(tx, before.vehicleId, actor.user.id);
    const { createdAt: _c, updatedAt: _u, ...beforeValues } = before;
    await recordAudit(tx, auditContext(actor), { entity: "service_item", entityId: itemId, action: "delete", before: beforeValues, reason: editReason?.trim() || null });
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
