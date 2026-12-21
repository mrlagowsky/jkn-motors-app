import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { warsawDay } from "@/lib/calendar";
import { priceOrNull, pricedTotals, rangeTopOf, sumTotals } from "@/lib/money";
import { assertStaff, type Actor } from "../authz/actor";
import { hasCapability } from "../authz/capabilities";
import { maskPerson, seesCustomerData } from "../authz/privacy";
import { now } from "../clock";
import { db } from "../db/client";
import { customerProfiles, quotes, serviceItems, users, vehicles, visits, visitStatusChanges } from "../db/schema";
import { DomainError } from "../errors";
import { coverUrlFor, mediaForVehicle, mediaForVisit } from "../media/service";
import { openRemindersForVehicle, openRemindersForVehicles } from "../reminders/service";
import { latestMileage, ownershipWindow } from "../vehicles/service";
import { recommendationsForVehicle } from "./items";
import { getSettings } from "../settings/service";
import { ACTIVE_STATUSES, compareTasks, nextStepFor, parseVisitNumberQuery, type NextStep, type VisitStatus } from "./rules";
import { updatesForVisit } from "./updates";

type Item = typeof serviceItems.$inferSelect;

/** Strip money from items for staff without costs.view (spec §2). */
function maskCosts<T extends Item>(items: T[], canSee: boolean) {
  if (canSee) return items;
  return items.map((i) => ({ ...i, labourNetGrosze: 0, partsNetGrosze: 0, grossGrosze: 0, grossMaxGrosze: null, vatRate: 0, costsHidden: true as const }));
}

async function namesFor(ids: (string | null | undefined)[]) {
  const list = [...new Set(ids.filter((x): x is string => !!x))];
  if (!list.length) return new Map<string, { firstName: string; lastName: string; photoUrl: string | null }>();
  const rows = await db
    .select({ id: users.id, firstName: users.firstName, lastName: users.lastName, photoUrl: users.photoUrl })
    .from(users)
    .where(inArray(users.id, list));
  return new Map(rows.map((r) => [r.id, r]));
}

/** Active staff. With an actor in the workshop view, colleagues come by first name only (lastName ""). */
export async function staffDirectory(actor?: Actor) {
  const rows = await db
    .select({ id: users.id, firstName: users.firstName, lastName: users.lastName, role: users.role })
    .from(users)
    .where(and(inArray(users.role, ["employee", "admin"]), eq(users.status, "active")))
    .orderBy(asc(users.firstName));
  if (!actor || seesCustomerData(actor)) return rows;
  return rows.map((r) => ({ ...r, lastName: "" }));
}

/** namesFor, with colleagues' surnames blanked for the workshop view. */
async function namesForViewer(actor: Actor, ids: (string | null | undefined)[]) {
  const names = await namesFor(ids);
  if (seesCustomerData(actor)) return names;
  return new Map([...names].map(([id, n]) => [id, { ...n, lastName: "" }]));
}

/** Everything the staff visit screen needs (tabs: Przegląd, Pozycje, Media, Aktualności, Kontrola). */
export async function getVisitForStaff(actor: Actor, visitId: string) {
  assertStaff(actor);
  if (!/^[0-9a-f-]{36}$/i.test(visitId)) throw new DomainError("not_found");
  const [row] = await db
    .select({ visit: visits, vehicle: vehicles, customer: { id: users.id, firstName: users.firstName, lastName: users.lastName, phone: users.phone, email: users.email } , profile: { vip: customerProfiles.vip, type: customerProfiles.type } })
    .from(visits)
    .innerJoin(vehicles, eq(vehicles.id, visits.vehicleId))
    .innerJoin(users, eq(users.id, visits.customerId))
    .innerJoin(customerProfiles, eq(customerProfiles.userId, users.id))
    .where(eq(visits.id, visitId))
    .limit(1);
  if (!row) throw new DomainError("not_found");
  const canSeeCosts = hasCapability(actor.user, "costs.view");
  const [items, changes, media, updates, recs] = await Promise.all([
    db.select().from(serviceItems).where(eq(serviceItems.visitId, visitId)).orderBy(asc(serviceItems.sortOrder), asc(serviceItems.createdAt)),
    db.select().from(visitStatusChanges).where(eq(visitStatusChanges.visitId, visitId)).orderBy(desc(visitStatusChanges.at)),
    mediaForVisit(visitId),
    updatesForVisit(visitId),
    recommendationsForVehicle(row.vehicle.id),
  ]);
  const names = await namesForViewer(actor, [
    ...items.map((i) => i.performedBy),
    ...changes.map((c) => c.by),
    ...row.visit.assignedEmployeeIds,
    row.visit.qualityCheck?.checkedBy,
    row.visit.scopeApproval?.employeeId,
    row.visit.intakeProtocol?.by,
    ...media.map((m) => m.uploadedBy),
  ]);
  // Work the customer hasn't approved (or declined) is neither billed nor performed.
  const approved = items.filter((i) => i.approvalStatus === "approved");
  return {
    ...row,
    // Workshop view: the customer's first name only (owner feedback 26.11.2026).
    customer: maskPerson(actor, row.customer),
    items: maskCosts(items, canSeeCosts),
    totals: canSeeCosts ? sumTotals(approved) : null,
    canSeeCosts,
    changes,
    media,
    updates,
    recommendations: recs,
    names,
  };
}

/** "W warsztacie": cars currently in, grouped by status in the UI; filter "Moje" (spec §9). */
export async function workshopBoard(actor: Actor, opts: { mine?: boolean } = {}) {
  assertStaff(actor);
  const rows = await db
    .select({
      id: visits.id,
      number: visits.number,
      status: visits.status,
      eta: visits.eta,
      checkedInAt: visits.checkedInAt,
      customerRequest: visits.customerRequest,
      assignedEmployeeIds: visits.assignedEmployeeIds,
      // The customer accepted a quote and the car waits for the repair to be planned (owner 22.12.2026).
      quoteAccepted: sql<boolean>`coalesce(${visits.scopeApproval}->>'quoteId', '') <> ''`,
      vehicleId: vehicles.id,
      make: vehicles.make,
      model: vehicles.model,
      plate: vehicles.plate,
      customerFirst: users.firstName,
      customerLast: users.lastName,
      vip: customerProfiles.vip,
    })
    .from(visits)
    .innerJoin(vehicles, eq(vehicles.id, visits.vehicleId))
    .innerJoin(users, eq(users.id, visits.customerId))
    .innerJoin(customerProfiles, eq(customerProfiles.userId, users.id))
    .where(and(inArray(visits.status, ACTIVE_STATUSES), eq(visits.isBackfill, false)))
    .orderBy(asc(visits.eta), asc(visits.checkedInAt))
    // Workshop view: the customer's first name only.
    .then((list) => (seesCustomerData(actor) ? list : list.map((r) => ({ ...r, customerLast: "" }))));
  if (!opts.mine) return rows;
  const mine = await db
    .selectDistinct({ visitId: serviceItems.visitId })
    .from(serviceItems)
    .where(and(eq(serviceItems.performedBy, actor.user.id), inArray(serviceItems.visitId, rows.map((r) => r.id).concat("00000000-0000-0000-0000-000000000000"))));
  const mineIds = new Set(mine.map((m) => m.visitId));
  return rows.filter((r) => r.assignedEmployeeIds.includes(actor.user.id) || mineIds.has(r.id));
}

export type WorkshopTask = {
  id: string;
  number: string | null;
  status: VisitStatus;
  eta: string | null;
  checkedInAt: Date;
  customerRequest: string | null;
  vehicleId: string;
  make: string;
  model: string;
  plate: string | null;
  /** The customer's first name only — never surname, phone or e-mail (owner decision 3). */
  customerFirst: string;
  vip: boolean;
  /** Assigned to me, or I performed one of its items. */
  mine: boolean;
  /** Colleagues on the car, first names only. */
  assigned: string[];
  next: NextStep;
  overdue: boolean;
};

/**
 * "Zadania" (owner feedback 26.11.2026, F13): every car in the workshop with its
 * next step, mine first, in task order (compareTasks). No customer data beyond
 * the first name.
 */
export async function workshopTasks(actor: Actor): Promise<{ mine: WorkshopTask[]; others: WorkshopTask[] }> {
  assertStaff(actor);
  const rows = await db
    .select({
      id: visits.id,
      number: visits.number,
      status: visits.status,
      eta: visits.eta,
      checkedInAt: visits.checkedInAt,
      customerRequest: visits.customerRequest,
      assignedEmployeeIds: visits.assignedEmployeeIds,
      intakeChecked: sql<string[] | null>`${visits.intakeChecklist}->'checked'`,
      hasScopeApproval: sql<boolean>`${visits.scopeApproval} IS NOT NULL`,
      hasNoVideoReason: sql<boolean>`coalesce(btrim(${visits.diagnosisNoVideoReason}), '') <> ''`,
      hasDiagnosisVideo: sql<boolean>`EXISTS (SELECT 1 FROM media_assets m WHERE m.visit_id = ${visits.id} AND m.type = 'video' AND m.stage = 'diagnosis' AND m.status <> 'failed')`,
      diagnosed: sql<boolean>`(${visits.status} = 'diagnosing' OR EXISTS (SELECT 1 FROM visit_status_changes c WHERE c.visit_id = ${visits.id} AND c."to" = 'diagnosing'))`,
      pendingItems: sql<number>`(SELECT count(*)::int FROM service_items i WHERE i.visit_id = ${visits.id} AND i.approval_status = 'pending')`,
      performedByMe: sql<boolean>`EXISTS (SELECT 1 FROM service_items i WHERE i.visit_id = ${visits.id} AND i.performed_by = ${actor.user.id})`,
      vehicleId: vehicles.id,
      make: vehicles.make,
      model: vehicles.model,
      plate: vehicles.plate,
      customerFirst: users.firstName,
      vip: customerProfiles.vip,
    })
    .from(visits)
    .innerJoin(vehicles, eq(vehicles.id, visits.vehicleId))
    .innerJoin(users, eq(users.id, visits.customerId))
    .innerJoin(customerProfiles, eq(customerProfiles.userId, users.id))
    .where(and(inArray(visits.status, ACTIVE_STATUSES), eq(visits.isBackfill, false)));
  const [{ intake }, workflow, names] = await Promise.all([
    getSettings("checklists"),
    getSettings("workflow"),
    namesFor(rows.flatMap((r) => r.assignedEmployeeIds)),
  ]);
  const flow = { diagnosis: workflow.diagnosisStep, qualityCheck: workflow.qualityCheckStep };
  const caps = { canQc: hasCapability(actor.user, "quality.check"), canClose: hasCapability(actor.user, "records.close") };
  const today = warsawDay(now());
  const tasks: WorkshopTask[] = rows.map((r) => {
    const checked = Array.isArray(r.intakeChecked) ? r.intakeChecked : [];
    return {
      id: r.id,
      number: r.number,
      status: r.status,
      eta: r.eta,
      checkedInAt: r.checkedInAt,
      customerRequest: r.customerRequest,
      vehicleId: r.vehicleId,
      make: r.make,
      model: r.model,
      plate: r.plate,
      customerFirst: r.customerFirst,
      vip: r.vip,
      mine: r.assignedEmployeeIds.includes(actor.user.id) || r.performedByMe,
      assigned: r.assignedEmployeeIds.map((id) => names.get(id)?.firstName).filter((n): n is string => !!n),
      next: nextStepFor(
        {
          status: r.status,
          protected: intake.every((i) => checked.includes(i)),
          hasScopeApproval: r.hasScopeApproval,
          diagnosed: r.diagnosed,
          hasDiagnosisVideo: r.hasDiagnosisVideo,
          hasNoVideoReason: r.hasNoVideoReason,
          pendingItems: Number(r.pendingItems),
        },
        caps,
        flow,
      ),
      overdue: r.eta !== null && r.eta < today,
    };
  });
  tasks.sort((a, b) => compareTasks(a, b, { today, canQc: caps.canQc }));
  return { mine: tasks.filter((t) => t.mine), others: tasks.filter((t) => !t.mine) };
}

/**
 * Archiwum (owner, 02.11.2026): the cars handed over, one after another by
 * the date of handover — newest or oldest first — with what was done. Past
 * records from paper cards are included; work done at other workshops isn't.
 * Search by car, plate, customer or visit number (Polish letters optional).
 */
export async function deliveredArchive(actor: Actor, opts: { q?: string | null; oldestFirst?: boolean; page?: number; pageSize?: number } = {}) {
  assertStaff(actor);
  const pageSize = opts.pageSize ?? 30;
  const page = Math.max(1, Math.floor(opts.page ?? 1));
  const q = opts.q?.trim().slice(0, 80) ?? "";
  // An order number ("15/2026", or the old "JKN-2026-0003") matches exactly, so "5/2026" doesn't find "15/2026".
  const asNumber = q ? parseVisitNumberQuery(q) : null;
  // Workshop view: no search by the customer's name (and only first names come back).
  const office = seesCustomerData(actor);
  const nameFields = office ? sql`${users.firstName}, ${users.lastName},` : sql``;
  const where = and(
    eq(visits.status, "delivered"),
    isNull(visits.externalWorkshopName),
    asNumber
      ? "number" in asNumber
        ? eq(visits.number, asNumber.number)
        : eq(visits.previousNumber, asNumber.previous)
      : q
        ? sql`unaccent(concat_ws(' ', ${vehicles.make}, ${vehicles.model}, ${vehicles.plate}, replace(coalesce(${vehicles.plate}, ''), ' ', ''), ${nameFields} ${visits.number}, ${visits.previousNumber})) ilike unaccent(${`%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`})`
        : undefined,
  );
  const base = db
    .select({
      id: visits.id,
      number: visits.number,
      previousNumber: visits.previousNumber,
      deliveredAt: visits.deliveredAt,
      checkedInAt: visits.checkedInAt,
      mileageOutKm: visits.mileageOutKm,
      isBackfill: visits.isBackfill,
      vehicleId: vehicles.id,
      make: vehicles.make,
      model: vehicles.model,
      plate: vehicles.plate,
      customerId: users.id,
      customerFirst: users.firstName,
      customerLast: users.lastName,
    })
    .from(visits)
    .innerJoin(vehicles, eq(vehicles.id, visits.vehicleId))
    .innerJoin(users, eq(users.id, visits.customerId))
    .where(where);
  const [rows, [{ total }]] = await Promise.all([
    base
      // Never by the number text ("10/2026" < "9/2026"): the check-in time breaks ties.
      .orderBy(opts.oldestFirst ? asc(visits.deliveredAt) : desc(visits.deliveredAt), opts.oldestFirst ? asc(visits.checkedInAt) : desc(visits.checkedInAt))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(visits)
      .innerJoin(vehicles, eq(vehicles.id, visits.vehicleId))
      .innerJoin(users, eq(users.id, visits.customerId))
      .where(where),
  ]);
  const items = rows.length
    ? await db
        .select()
        .from(serviceItems)
        .where(and(inArray(serviceItems.visitId, rows.map((r) => r.id)), eq(serviceItems.approvalStatus, "approved")))
        .orderBy(asc(serviceItems.sortOrder))
    : [];
  const canSeeCosts = hasCapability(actor.user, "costs.view");
  return {
    rows: rows.map((r) => {
      const its = items.filter((i) => i.visitId === r.id);
      return { ...r, customerLast: office ? r.customerLast : "", itemNames: its.map((i) => i.name), gross: canSeeCosts ? sumTotals(its).gross : null };
    }),
    total,
    page,
    pages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

/**
 * Staff search by order number (owner feedback 26.11.2026): "15/2026", "nr 15/2026" or
 * the old "JKN-2026-0003" opens that zlecenie. Exact match on number or previous_number;
 * null when the query isn't an order number or nothing matches. No customer fields.
 */
export async function findVisitByNumber(actor: Actor, raw: string) {
  assertStaff(actor);
  const parsed = parseVisitNumberQuery(raw.slice(0, 80));
  if (!parsed) return null;
  const [row] = await db
    .select({ id: visits.id, number: visits.number, make: vehicles.make, model: vehicles.model, plate: vehicles.plate })
    .from(visits)
    .innerJoin(vehicles, eq(vehicles.id, visits.vehicleId))
    .where("number" in parsed ? eq(visits.number, parsed.number) : eq(visits.previousNumber, parsed.previous))
    .limit(1);
  return row ?? null;
}

export async function vehicleHistoryForStaff(actor: Actor, vehicleId: string) {
  assertStaff(actor);
  const list = await db.select().from(visits).where(eq(visits.vehicleId, vehicleId)).orderBy(desc(visits.checkedInAt));
  const items = list.length
    ? await db
        .select()
        .from(serviceItems)
        .where(and(inArray(serviceItems.visitId, list.map((v) => v.id)), eq(serviceItems.approvalStatus, "approved")))
    : [];
  const canSeeCosts = hasCapability(actor.user, "costs.view");
  return list.map((v) => {
    const its = items.filter((i) => i.visitId === v.id);
    return { ...v, itemCount: its.length, itemNames: its.map((i) => i.name), total: canSeeCosts ? sumTotals(its).gross : null };
  });
}

export async function staffCounts(actor: Actor) {
  assertStaff(actor);
  const [rows, open] = await Promise.all([
    db
      .select({ status: visits.status })
      .from(visits)
      .where(and(inArray(visits.status, ACTIVE_STATUSES), eq(visits.isBackfill, false))),
    db
      .selectDistinct({ visitId: quotes.visitId })
      .from(quotes)
      .innerJoin(visits, eq(visits.id, quotes.visitId))
      .where(and(eq(quotes.status, "sent"), isNull(visits.lockedAt))),
  ]);
  return { inWorkshop: rows.length, ready: rows.filter((r) => r.status === "ready").length, awaitingDecision: open.length };
}

// ------------------------------------------------------------------ customer

/** Customer total, or null when nothing is priced (F4: 0 grosze = no price, never shown). */
function customerMoney(items: Item[], isCompany: boolean): { gross: number; grossMax: number | null; net: number | null; vat: number | null } | null {
  const t = pricedTotals(items);
  // With a price range the net/VAT split is of the "od" amount: only the gross range is shown then.
  const top = rangeTopOf(items);
  return t ? { gross: t.gross, grossMax: top, net: isCompany && !top ? t.net : null, vat: isCompany && !top ? t.vat : null } : null;
}

/** Garaż (home): one card per car, the workshop banner and next reminders. */
export async function customerGarage(actor: Actor) {
  if (actor.user.role !== "customer") throw new DomainError("forbidden");
  const cars = await db
    .select()
    .from(vehicles)
    .where(and(eq(vehicles.currentOwnerId, actor.user.id), eq(vehicles.status, "active")))
    .orderBy(asc(vehicles.createdAt));
  const ids = cars.map((c) => c.id);
  const [active, covers, reminders] = await Promise.all([
    ids.length
      ? db
          .select()
          .from(visits)
          .where(and(inArray(visits.vehicleId, ids), eq(visits.customerId, actor.user.id), inArray(visits.status, ACTIVE_STATUSES), eq(visits.isBackfill, false)))
      : Promise.resolve([]),
    coverUrlFor(cars.map((c) => c.coverPhotoId)),
    openRemindersForVehicles(ids),
  ]);
  return cars.map((c) => ({
    ...c,
    coverUrl: c.coverPhotoId ? covers.get(c.coverPhotoId) ?? null : null,
    activeVisit: active.find((v) => v.vehicleId === c.id) ?? null,
    nextReminder: reminders.find((r) => r.vehicleId === c.id) ?? null,
  }));
}

/** Car page for its owner: data, current visit, next reminders, recommendations, history, photos. */
export async function customerVehiclePage(actor: Actor, vehicleId: string) {
  if (actor.user.role !== "customer" || !/^[0-9a-f-]{36}$/i.test(vehicleId)) throw new DomainError("not_found");
  const [vehicle] = await db
    .select()
    .from(vehicles)
    .where(and(eq(vehicles.id, vehicleId), eq(vehicles.currentOwnerId, actor.user.id)))
    .limit(1);
  if (!vehicle) throw new DomainError("not_found");
  const window = await ownershipWindow(vehicleId, actor.user.id);
  const myVisits = await db
    .select()
    .from(visits)
    .where(and(eq(visits.vehicleId, vehicleId), eq(visits.customerId, actor.user.id)))
    .orderBy(desc(visits.checkedInAt));
  const [profile] = await db.select({ type: customerProfiles.type }).from(customerProfiles).where(eq(customerProfiles.userId, actor.user.id));
  const visitIds = myVisits.map((v) => v.id);
  const [items, reminders, recs, mileage, photos, covers] = await Promise.all([
    visitIds.length
      ? db
          .select()
          .from(serviceItems)
          .where(and(inArray(serviceItems.visitId, visitIds), eq(serviceItems.visibleToCustomer, true), eq(serviceItems.approvalStatus, "approved")))
      : Promise.resolve([] as Item[]),
    openRemindersForVehicle(vehicleId, 3),
    recommendationsForVehicle(vehicleId, { customerView: true }),
    latestMileage(db, vehicleId),
    mediaForVehicle(vehicleId, { customerView: true, visitIds, limit: 24 }),
    coverUrlFor([vehicle.coverPhotoId]),
  ]);
  const isCompany = profile?.type === "company";
  return {
    vehicle,
    coverUrl: vehicle.coverPhotoId ? covers.get(vehicle.coverPhotoId) ?? null : null,
    ownedSince: window?.from ?? null,
    mileage,
    activeVisit: myVisits.find((v) => ACTIVE_STATUSES.includes(v.status) && !v.isBackfill) ?? null,
    reminders,
    recommendations: recs,
    history: myVisits
      .filter((v) => v.status === "delivered")
      .map((v) => {
        const its = items.filter((i) => i.visitId === v.id);
        return { ...v, summary: its.map((i) => i.name).join(", "), money: customerMoney(its, isCompany), categories: [...new Set(its.map((i) => i.categoryId).filter(Boolean))] };
      }),
    photos,
    isCompany,
  };
}

/** One visit for its customer: timeline, ETA, progress feed, items (gross), media, team (spec §8). */
export async function customerVisitPage(actor: Actor, vehicleId: string, visitId: string) {
  if (actor.user.role !== "customer" || !/^[0-9a-f-]{36}$/i.test(visitId)) throw new DomainError("not_found");
  const [row] = await db
    .select({ visit: visits, vehicle: vehicles })
    .from(visits)
    .innerJoin(vehicles, eq(vehicles.id, visits.vehicleId))
    .where(and(eq(visits.id, visitId), eq(visits.vehicleId, vehicleId), eq(visits.customerId, actor.user.id)))
    .limit(1);
  if (!row) throw new DomainError("not_found");
  return visitViewForCustomer(row.visit, vehicleAsSeenBy(row.vehicle, actor.user.id), actor.user.id, { withCosts: true });
}

/**
 * A former owner keeps their own visits, but the car's nickname and plate
 * are now the current owner's (who may have renamed or re-registered it).
 */
export function vehicleAsSeenBy<V extends { currentOwnerId: string | null; nickname: string | null; plate: string | null }>(
  vehicle: V,
  customerId: string,
): V {
  return vehicle.currentOwnerId === customerId ? vehicle : { ...vehicle, nickname: null, plate: null };
}

/** Shared by the signed-in view and read-only short links (which never show costs). */
export async function visitViewForCustomer(
  visit: typeof visits.$inferSelect,
  vehicle: typeof vehicles.$inferSelect,
  customerId: string,
  opts: { withCosts: boolean },
) {
  const [profile] = await db.select({ type: customerProfiles.type }).from(customerProfiles).where(eq(customerProfiles.userId, customerId));
  const isCompany = profile?.type === "company";
  const [items, changes, media, updates, quoteRows] = await Promise.all([
    // Pending extra work appears in its quote, not as work done.
    db
      .select()
      .from(serviceItems)
      .where(and(eq(serviceItems.visitId, visit.id), eq(serviceItems.visibleToCustomer, true), eq(serviceItems.approvalStatus, "approved")))
      .orderBy(asc(serviceItems.sortOrder)),
    db.select().from(visitStatusChanges).where(eq(visitStatusChanges.visitId, visit.id)).orderBy(asc(visitStatusChanges.at)),
    mediaForVisit(visit.id, { customerView: true }),
    updatesForVisit(visit.id, { customerView: true }),
    db
      .select()
      .from(quotes)
      .where(and(eq(quotes.visitId, visit.id), inArray(quotes.status, ["sent", "accepted", "rejected", "expired"])))
      .orderBy(desc(quotes.version)),
  ]);
  const team = await namesFor([...visit.assignedEmployeeIds, ...items.map((i) => i.performedBy)]);
  // Quotes are prices: read-only links only say one is waiting (to decide, sign in).
  const today = warsawDay(now());
  // A cancelled or closed visit has nothing left to decide: a quote still marked waiting isn't offered.
  const visitOpen = !visit.lockedAt && ACTIVE_STATUSES.includes(visit.status);
  const shownQuotes = visitOpen ? quoteRows : quoteRows.filter((q) => q.status !== "sent");
  const customerQuotes = opts.withCosts
    ? shownQuotes.map((q) => ({
        id: q.id,
        version: q.version,
        type: q.type,
        // Past its date but not yet swept by the daily job: already expired for the customer.
        status: q.status === "sent" && q.validUntil < today ? ("expired" as const) : q.status,
        lines: q.lines.map((l) => ({
          itemId: l.itemId,
          name: l.name,
          kind: l.kind,
          component: l.component,
          description: l.description,
          parts: l.parts,
          // F4: an unpriced line (0 grosze) carries no amount.
          gross: priceOrNull(l.grossGrosze),
          // A range ("od–do") and "koszt szacunkowy" (owner 15.12.2026).
          grossMax: l.grossGrosze > 0 && l.grossMaxGrosze != null && l.grossMaxGrosze > l.grossGrosze ? l.grossMaxGrosze : null,
          estimated: !!l.priceEstimated && l.grossGrosze > 0,
          net: isCompany && l.grossGrosze > 0 && !l.grossMaxGrosze ? l.labourNetGrosze + l.partsNetGrosze : null,
          vatRate: isCompany && l.grossGrosze > 0 ? l.vatRate : null,
        })),
        gross: priceOrNull(q.grossGrosze),
        grossMax: q.grossGrosze > 0 && q.grossMaxGrosze != null && q.grossMaxGrosze > q.grossGrosze ? q.grossMaxGrosze : null,
        net: isCompany && q.grossGrosze > 0 && !q.grossMaxGrosze ? q.netGrosze : null,
        vat: isCompany && q.grossGrosze > 0 && !q.grossMaxGrosze ? q.grossGrosze - q.netGrosze : null,
        reason: q.reason,
        message: q.message,
        media: media.filter((m) => q.mediaIds.includes(m.id)),
        validUntil: q.validUntil,
        sentAt: q.sentAt,
        decidedAt: q.decidedAt,
      }))
    : [];
  const quoteWaiting = shownQuotes.some((q) => q.status === "sent" && q.validUntil >= today);
  const qcBy = visit.qualityCheck?.checkedBy ? (await namesFor([visit.qualityCheck.checkedBy])).get(visit.qualityCheck.checkedBy) : null;
  const customerItems = items.map((i) => {
    // F4: an unpriced item (0 grosze) shows no amount, never "0,00 zł".
    const priced = opts.withCosts && i.grossGrosze > 0;
    return {
      id: i.id,
      name: i.name,
      kind: i.kind,
      component: i.component,
      description: i.description,
      parts: i.parts,
      performedBy: i.performedBy ? team.get(i.performedBy)?.firstName ?? null : null,
      performedAt: i.performedAt,
      torqueConfirmed: i.torqueConfirmed,
      gross: priced ? i.grossGrosze : null,
      grossMax: priced && i.grossMaxGrosze != null && i.grossMaxGrosze > i.grossGrosze ? i.grossMaxGrosze : null,
      estimated: priced && i.priceEstimated,
      net: priced && isCompany && !i.grossMaxGrosze ? i.labourNetGrosze + i.partsNetGrosze : null,
      vatRate: priced && isCompany ? i.vatRate : null,
    };
  });
  return {
    visit: {
      id: visit.id,
      number: visit.number,
      status: visit.status,
      checkedInAt: visit.checkedInAt,
      eta: visit.eta,
      deliveredAt: visit.deliveredAt,
      mileageInKm: visit.mileageInKm,
      mileageOutKm: visit.mileageOutKm,
      customerRequest: visit.customerRequest,
      summaryForCustomer: visit.summaryForCustomer,
      partsShown: visit.partsShown,
      // What was agreed at check-in (owner 15.12.2026): the customer sees it too; who recorded it stays internal.
      intakeProtocol: visit.intakeProtocol ? { ...visit.intakeProtocol, by: "" } : null,
      isBackfill: visit.isBackfill,
      externalWorkshopName: visit.externalWorkshopName,
      qualityCheckedBy: qcBy?.firstName ?? null,
      // Until the customer agrees to the scope, the items are a proposal, not work done.
      workProposed: !visit.isBackfill && !visit.scopeApproval,
    },
    vehicle: { id: vehicle.id, make: vehicle.make, model: vehicle.model, nickname: vehicle.nickname, plate: vehicle.plate },
    items: customerItems,
    totals: opts.withCosts ? customerMoney(items, isCompany) : null,
    changes: changes.map((c) => ({ to: c.to, at: c.at })),
    media,
    updates,
    team: [...new Map([...visit.assignedEmployeeIds, ...items.map((i) => i.performedBy)].filter((x): x is string => !!x).map((id) => [id, team.get(id)])).values()]
      .filter((x): x is NonNullable<typeof x> => !!x)
      .map((t) => ({ firstName: t.firstName, photoUrl: t.photoUrl })),
    isCompany,
    quotes: customerQuotes,
    quoteWaiting,
  };
}
