import { and, asc, desc, eq, inArray, ne, or, sql, type SQL } from "drizzle-orm";
import { normalizeEmail, toE164 } from "@/lib/identity";
import { checkVin } from "@/lib/vehicle";
import { assertCapability, assertStaff, type Actor } from "../authz/actor";
import { assertCustomerData, seesCustomerData } from "../authz/privacy";
import { now } from "../clock";
import { db } from "../db/client";
import { customerProfiles, recentViews, users, vehicles } from "../db/schema";
import { activeVisitsByVehicle } from "../vehicles/service";

export type SearchVehicle = {
  id: string;
  make: string;
  model: string;
  plate: string | null;
  status: "active" | "archived";
  inWorkshop: boolean;
};

export type SearchResult = {
  id: string;
  firstName: string;
  lastName: string;
  companyName: string | null;
  phone: string | null;
  email: string | null;
  vip: boolean;
  vehicles: SearchVehicle[];
};

function escapeLike(s: string) {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * Staff lookup (spec §3): searches as you type across name, company, phone in
 * any format, e-mail, plate, full VIN or its last characters, make and model.
 * Polish diacritics are ignored. Every word must match something.
 */
export async function searchCustomers(actor: Actor, raw: string, limit = 15): Promise<SearchResult[]> {
  assertStaff(actor);
  // Office view only: the workshop view searches cars (searchVehicles), never people.
  assertCustomerData(actor);
  const tokens = raw.trim().split(/\s+/).filter((t) => t.length > 0).slice(0, 5);
  if (tokens.length === 0 || raw.trim().length < 2) return [];

  const conditions = tokens.map((tok) => {
    const esc = escapeLike(tok);
    const digits = tok.replace(/\D/g, "");
    const alnum = tok.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const parts: SQL[] = [
      sql`jkn_fold(${users.firstName} || ' ' || ${users.lastName}) LIKE '%' || jkn_fold(${esc}) || '%'`,
      sql`jkn_fold(coalesce(${customerProfiles.companyName}, '')) LIKE '%' || jkn_fold(${esc}) || '%'`,
      sql`coalesce(${users.email}, '') LIKE '%' || lower(${esc}) || '%'`,
    ];
    if (digits.length >= 3) {
      // "\\D" in JS → \D in SQL (non-digits).
      parts.push(sql`regexp_replace(coalesce(${users.phone}, ''), '\\D', '', 'g') LIKE '%' || ${digits} || '%'`);
    }
    const vehicleMatch =
      alnum.length >= 2
        ? sql`(jkn_fold(v.make || ' ' || v.model) LIKE '%' || jkn_fold(${esc}) || '%' OR coalesce(v.plate_normalized, '') LIKE '%' || ${alnum} || '%' OR coalesce(v.vin, '') LIKE '%' || ${alnum} || '%')`
        : sql`jkn_fold(v.make || ' ' || v.model) LIKE '%' || jkn_fold(${esc}) || '%'`;
    parts.push(sql`EXISTS (SELECT 1 FROM vehicles v WHERE v.current_owner_id = ${users.id} AND ${vehicleMatch})`);
    return or(...parts)!;
  });

  const rows = await db
    .select({
      id: users.id,
      firstName: users.firstName,
      lastName: users.lastName,
      phone: users.phone,
      email: users.email,
      companyName: customerProfiles.companyName,
      vip: customerProfiles.vip,
    })
    .from(users)
    .innerJoin(customerProfiles, eq(customerProfiles.userId, users.id))
    .where(and(eq(users.role, "customer"), ne(users.status, "deactivated"), ...conditions))
    .orderBy(
      desc(sql`similarity(jkn_fold(${users.firstName} || ' ' || ${users.lastName}), jkn_fold(${raw.trim()}))`),
      asc(users.lastName),
    )
    .limit(limit);

  return attachVehicles(rows);
}

export type VehicleSearchRow = {
  id: string;
  make: string;
  model: string;
  plate: string | null;
  modelYear: number | null;
  status: "active" | "archived";
  /** Null for a car without an owner. Workshop view: first name only (lastName ""). */
  owner: { firstName: string; lastName: string } | null;
  activeVisit: { id: string; number: string | null } | null;
};

/**
 * Car lookup for check-in and the workshop view (owner feedback 26.11.2026): plate,
 * VIN (or its tail), make and model only — never the owner's name or phone.
 * Every word must match. Includes cars without an owner; `ownerless` limits the
 * result to them (an empty query then lists them, newest first).
 */
export async function searchVehicles(
  actor: Actor,
  raw: string,
  opts: { ownerless?: boolean; limit?: number } = {},
): Promise<VehicleSearchRow[]> {
  assertStaff(actor);
  const q = raw.trim();
  const tokens = q.split(/\s+/).filter((t) => t.length > 0).slice(0, 5);
  if (!opts.ownerless && (tokens.length === 0 || q.length < 2)) return [];

  const conditions: SQL[] = tokens.map((tok) => {
    const esc = escapeLike(tok);
    const alnum = tok.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const parts: SQL[] = [sql`jkn_fold(${vehicles.make} || ' ' || ${vehicles.model}) LIKE '%' || jkn_fold(${esc}) || '%'`];
    if (alnum.length >= 2) {
      parts.push(sql`coalesce(${vehicles.plateNormalized}, '') LIKE '%' || ${alnum} || '%'`);
      parts.push(sql`coalesce(${vehicles.vin}, '') LIKE '%' || ${alnum} || '%'`);
    }
    return or(...parts)!;
  });
  if (opts.ownerless) conditions.push(sql`${vehicles.currentOwnerId} IS NULL`);

  const alnumAll = q.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return loadVehicleRows(actor, conditions.length ? and(...conditions) : undefined, [
    asc(vehicles.status),
    // An exact plate match first, then a plate that starts with the query.
    desc(sql`coalesce(${vehicles.plateNormalized} = ${alnumAll}, false)`),
    desc(sql`(coalesce(${vehicles.plateNormalized}, '') LIKE ${escapeLike(alnumAll)} || '%')`),
    desc(vehicles.updatedAt),
  ], opts.limit ?? 20);
}

/** The cars this person opened last (for the check-in picker), newest first, as search rows. */
export async function recentVehicles(actor: Actor, limit = 6): Promise<VehicleSearchRow[]> {
  assertStaff(actor);
  const views = await db
    .select({ id: recentViews.entityId })
    .from(recentViews)
    .where(and(eq(recentViews.userId, actor.user.id), eq(recentViews.entity, "vehicle")))
    .orderBy(desc(recentViews.viewedAt))
    .limit(limit);
  if (views.length === 0) return [];
  const rows = await loadVehicleRows(actor, inArray(vehicles.id, views.map((v) => v.id)), [asc(vehicles.id)], limit);
  return views.map((v) => rows.find((r) => r.id === v.id)).filter((r): r is VehicleSearchRow => !!r);
}

async function loadVehicleRows(actor: Actor, where: SQL | undefined, orderBy: SQL[], limit: number): Promise<VehicleSearchRow[]> {
  const rows = await db
    .select({
      id: vehicles.id,
      make: vehicles.make,
      model: vehicles.model,
      plate: vehicles.plate,
      modelYear: vehicles.modelYear,
      status: vehicles.status,
      ownerId: vehicles.currentOwnerId,
      ownerFirst: users.firstName,
      ownerLast: users.lastName,
    })
    .from(vehicles)
    .leftJoin(users, eq(users.id, vehicles.currentOwnerId))
    .where(where)
    .orderBy(...orderBy)
    .limit(limit);

  const active = await activeVisitsByVehicle(rows.map((r) => r.id));
  const office = seesCustomerData(actor);
  return rows.map((r) => {
    const visit = active.get(r.id);
    return {
      id: r.id,
      make: r.make,
      model: r.model,
      plate: r.plate,
      modelYear: r.modelYear,
      status: r.status,
      owner:
        r.ownerId && r.ownerFirst !== null
          ? { firstName: r.ownerFirst, lastName: office ? (r.ownerLast ?? "") : "" }
          : null,
      activeVisit: visit ? { id: visit.id, number: visit.number } : null,
    };
  });
}

async function attachVehicles<T extends { id: string }>(rows: T[]): Promise<(T & { vehicles: SearchVehicle[] })[]> {
  if (rows.length === 0) return [];
  const cars = await db
    .select({
      id: vehicles.id,
      ownerId: vehicles.currentOwnerId,
      make: vehicles.make,
      model: vehicles.model,
      plate: vehicles.plate,
      status: vehicles.status,
    })
    .from(vehicles)
    .where(inArray(vehicles.currentOwnerId, rows.map((r) => r.id)))
    .orderBy(asc(vehicles.status), asc(vehicles.createdAt));
  const active = await activeVisitsByVehicle(cars.map((c) => c.id));
  return rows.map((r) => ({
    ...r,
    vehicles: cars
      .filter((c) => c.ownerId === r.id)
      .map(({ ownerId: _o, ...c }) => ({ ...c, inWorkshop: active.has(c.id) })),
  }));
}

/**
 * "Search first" (spec §3): an exact match on phone, e-mail or VIN shows
 * "This customer may already exist".
 */
export async function findPossibleDuplicates(actor: Actor, input: { phone?: string; email?: string; vin?: string }) {
  assertStaff(actor);
  // Used only by the new-customer flow, which needs customers.create.
  assertCapability(actor, "customers.create");
  const phone = input.phone ? toE164(input.phone) : null;
  const email = input.email ? normalizeEmail(input.email) : null;
  const vinCheck = input.vin ? checkVin(input.vin) : null;
  const vin = vinCheck?.ok ? vinCheck.vin : null;
  const conds: SQL[] = [];
  if (phone) conds.push(eq(users.phone, phone));
  if (email) conds.push(eq(users.email, email));
  if (vin) conds.push(sql`EXISTS (SELECT 1 FROM vehicles v WHERE v.current_owner_id = ${users.id} AND v.vin = ${vin})`);
  if (conds.length === 0) return [];
  const rows = await db
    .select({
      id: users.id,
      firstName: users.firstName,
      lastName: users.lastName,
      phone: users.phone,
      email: users.email,
      companyName: customerProfiles.companyName,
      vip: customerProfiles.vip,
    })
    .from(users)
    .innerJoin(customerProfiles, eq(customerProfiles.userId, users.id))
    .where(and(eq(users.role, "customer"), or(...conds)))
    .limit(5);
  return attachVehicles(rows);
}

export async function recordRecentView(actor: Actor, entity: "customer" | "vehicle", entityId: string) {
  if (actor.user.role === "customer") return;
  await db
    .insert(recentViews)
    .values({ userId: actor.user.id, entity, entityId, viewedAt: now() })
    .onConflictDoUpdate({ target: [recentViews.userId, recentViews.entity, recentViews.entityId], set: { viewedAt: now() } });
}

/** The last 10 customers and cars this employee opened (spec §3). The workshop view gets cars only. */
export async function recentFor(actor: Actor) {
  assertStaff(actor);
  const office = seesCustomerData(actor);
  const views = await db
    .select()
    .from(recentViews)
    .where(office ? eq(recentViews.userId, actor.user.id) : and(eq(recentViews.userId, actor.user.id), eq(recentViews.entity, "vehicle")))
    .orderBy(desc(recentViews.viewedAt))
    .limit(10);
  const customerIds = views.filter((v) => v.entity === "customer").map((v) => v.entityId);
  const vehicleIds = views.filter((v) => v.entity === "vehicle").map((v) => v.entityId);
  const [cs, vs] = await Promise.all([
    customerIds.length
      ? db.select({ id: users.id, firstName: users.firstName, lastName: users.lastName }).from(users).where(inArray(users.id, customerIds))
      : Promise.resolve([]),
    vehicleIds.length
      ? db
          .select({ id: vehicles.id, make: vehicles.make, model: vehicles.model, plate: vehicles.plate })
          .from(vehicles)
          .where(inArray(vehicles.id, vehicleIds))
      : Promise.resolve([]),
  ]);
  return views
    .map((v) => {
      if (v.entity === "customer") {
        const c = cs.find((x) => x.id === v.entityId);
        return c ? { type: "customer" as const, id: c.id, label: `${c.firstName} ${c.lastName}`.trim(), sub: null } : null;
      }
      const car = vs.find((x) => x.id === v.entityId);
      return car ? { type: "vehicle" as const, id: car.id, label: `${car.make} ${car.model}`, sub: car.plate } : null;
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
}
