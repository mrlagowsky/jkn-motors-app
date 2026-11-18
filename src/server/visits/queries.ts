import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { warsawDay } from "@/lib/calendar";
import { sumTotals } from "@/lib/money";
import { assertStaff, type Actor } from "../authz/actor";
import { hasCapability } from "../authz/capabilities";
import { now } from "../clock";
import { db } from "../db/client";
import { customerProfiles, quotes, serviceItems, users, vehicles, visits, visitStatusChanges } from "../db/schema";
import { DomainError } from "../errors";
import { coverUrlFor, mediaForVehicle, mediaForVisit } from "../media/service";
import { openRemindersForVehicle, openRemindersForVehicles } from "../reminders/service";
import { latestMileage, ownershipWindow } from "../vehicles/service";
import { recommendationsForVehicle } from "./items";
import { ACTIVE_STATUSES } from "./rules";
import { updatesForVisit } from "./updates";

type Item = typeof serviceItems.$inferSelect;

/** Strip money from items for staff without costs.view (spec §2). */
function maskCosts<T extends Item>(items: T[], canSee: boolean) {
  if (canSee) return items;
  return items.map((i) => ({ ...i, labourNetGrosze: 0, partsNetGrosze: 0, grossGrosze: 0, vatRate: 0, costsHidden: true as const }));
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

export async function staffDirectory() {
  return db
    .select({ id: users.id, firstName: users.firstName, lastName: users.lastName, role: users.role })
    .from(users)
    .where(and(inArray(users.role, ["employee", "admin"]), eq(users.status, "active")))
    .orderBy(asc(users.firstName));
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
  const names = await namesFor([
    ...items.map((i) => i.performedBy),
    ...changes.map((c) => c.by),
    ...row.visit.assignedEmployeeIds,
    row.visit.qualityCheck?.checkedBy,
    row.visit.scopeApproval?.employeeId,
    ...media.map((m) => m.uploadedBy),
  ]);
  // Work the customer hasn't approved (or declined) is neither billed nor performed.
  const approved = items.filter((i) => i.approvalStatus === "approved");
  return {
    ...row,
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
    .orderBy(asc(visits.eta), asc(visits.checkedInAt));
  if (!opts.mine) return rows;
  const mine = await db
    .selectDistinct({ visitId: serviceItems.visitId })
    .from(serviceItems)
    .where(and(eq(serviceItems.performedBy, actor.user.id), inArray(serviceItems.visitId, rows.map((r) => r.id).concat("00000000-0000-0000-0000-000000000000"))));
  const mineIds = new Set(mine.map((m) => m.visitId));
  return rows.filter((r) => r.assignedEmployeeIds.includes(actor.user.id) || mineIds.has(r.id));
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
  const where = and(
    eq(visits.status, "delivered"),
    isNull(visits.externalWorkshopName),
    q
      ? sql`unaccent(concat_ws(' ', ${vehicles.make}, ${vehicles.model}, ${vehicles.plate}, replace(coalesce(${vehicles.plate}, ''), ' ', ''), ${users.firstName}, ${users.lastName}, ${visits.number})) ilike unaccent(${`%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`})`
      : undefined,
  );
  const base = db
    .select({
      id: visits.id,
      number: visits.number,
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
      .orderBy(opts.oldestFirst ? asc(visits.deliveredAt) : desc(visits.deliveredAt), opts.oldestFirst ? asc(visits.number) : desc(visits.number))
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
      return { ...r, itemNames: its.map((i) => i.name), gross: canSeeCosts ? sumTotals(its).gross : null };
    }),
    total,
    page,
    pages: Math.max(1, Math.ceil(total / pageSize)),
  };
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

function customerMoney(items: Item[], isCompany: boolean) {
  const t = sumTotals(items);
  return { gross: t.gross, net: isCompany ? t.net : null, vat: isCompany ? t.vat : null };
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
  return visitViewForCustomer(row.visit, row.vehicle, actor.user.id, { withCosts: true });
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
          gross: l.grossGrosze,
          net: isCompany ? l.labourNetGrosze + l.partsNetGrosze : null,
          vatRate: isCompany ? l.vatRate : null,
        })),
        gross: q.grossGrosze,
        net: isCompany ? q.netGrosze : null,
        vat: isCompany ? q.grossGrosze - q.netGrosze : null,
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
  const customerItems = items.map((i) => ({
    id: i.id,
    name: i.name,
    kind: i.kind,
    component: i.component,
    description: i.description,
    parts: i.parts,
    performedBy: i.performedBy ? team.get(i.performedBy)?.firstName ?? null : null,
    performedAt: i.performedAt,
    torqueConfirmed: i.torqueConfirmed,
    gross: opts.withCosts ? i.grossGrosze : null,
    net: opts.withCosts && isCompany ? i.labourNetGrosze + i.partsNetGrosze : null,
    vatRate: opts.withCosts && isCompany ? i.vatRate : null,
  }));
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
