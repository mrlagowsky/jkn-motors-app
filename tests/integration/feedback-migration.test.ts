import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, asc, eq, sql } from "drizzle-orm";
import { warsawTime } from "@/lib/calendar";
import { setClock } from "@/server/clock";
import { closeDb, db } from "@/server/db/client";
import { auditLog, serviceActions, users, visitCounters, visits } from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import { deliveredArchive } from "@/server/visits/queries";
import { checkIn } from "@/server/visits/service";
import { actorFor, createCustomerRow, createStaff, resetDb } from "../helpers/db";

/**
 * Release 1.1.0 data migration (drizzle/0011_*.sql, owner feedback 26.11.2026) run on
 * data in the pre-release shape, as it is on the live server: JKN-YYYY-NNNN numbers
 * (historic entries numbered too), the seeded brake-fluid torque flag, the old
 * capability presets.
 */
const MIGRATION = path.join("drizzle", readdirSync("drizzle").find((f) => /^0011_.*\.sql$/.test(f))!);

async function runMigration() {
  const statements = readFileSync(MIGRATION, "utf8")
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean);
  await db.transaction(async (tx) => {
    for (const s of statements) await tx.execute(sql.raw(s));
  });
}

const OLD_ALL = ["customers.create", "customers.vip", "costs.view", "costs.edit", "sms.send", "records.close", "records.edit_closed", "quality.check"];
const OLD_DEFAULT = ["customers.create", "customers.vip", "costs.view", "costs.edit", "sms.send", "records.close", "quality.check"];
const OLD_NO_COSTS = ["customers.create", "customers.vip", "sms.send", "records.close"];

async function preReleaseShape() {
  const customer = await createCustomerRow({ phone: "+48600100200", email: "marcin@t.test", firstName: "Marcin" });
  const { rows: cars } = await db.execute<{ id: string }>(sql`
    INSERT INTO vehicles (current_owner_id, make, model, plate, plate_normalized) VALUES
      (${customer.id}, 'Porsche', '911', 'WX 12345', 'WX12345'),
      (${customer.id}, 'Mazda', 'MX-5', 'WX 54321', 'WX54321')
    RETURNING id`);
  const [car, car2] = cars.map((c) => c.id);
  const visit = (number: string, vehicleId: string, at: string, opts: { status?: string; backfill?: boolean } = {}) => sql`
    (${number}, ${vehicleId}, ${customer.id}, ${opts.status ?? "delivered"}::visit_status, ${at}::timestamptz,
     ${opts.status === "cancelled" ? null : at}::timestamptz, ${opts.backfill ?? false})`;
  const { rows } = await db.execute<{ id: string; number: string }>(sql`
    INSERT INTO visits (number, vehicle_id, customer_id, status, checked_in_at, delivered_at, is_backfill) VALUES
      ${visit("JKN-2026-0002", car, "2026-01-10T09:00:00Z")},
      ${visit("JKN-2026-0003", car, "2026-02-01T10:00:00Z", { backfill: true })},
      ${visit("JKN-2026-0005", car2, "2026-03-05T08:30:00Z", { status: "cancelled" })},
      ${visit("JKN-2026-0009", car2, "2026-11-20T07:15:00Z")},
      ${visit("JKN-2019-0001", car, "2019-05-10T10:00:00Z", { backfill: true })}
    RETURNING id, number`);
  const id = (n: string) => rows.find((r) => r.number === n)!.id;
  await db.execute(sql`INSERT INTO visit_counters (year, last) VALUES (2026, 9), (2019, 1)`);
  await db.execute(sql`INSERT INTO service_categories (id, name) VALUES ('mechanika', 'Mechanika')`);
  await db.execute(sql`
    INSERT INTO service_actions (name_pl, category_id, default_kind, interval_months, requires_torque) VALUES
      ('Płyn hamulcowy', 'mechanika', 'replaced', 24, true),
      ('Kontrola hamulców (klocki, tarcze)', 'mechanika', 'inspected', 12, true)`);
  const bartek = await createStaff({ email: "bartek@t.test", capabilities: OLD_ALL, firstName: "Bartek" });
  const mechanic = await createStaff({ email: "krzysztof@t.test", capabilities: OLD_DEFAULT, firstName: "Krzysztof" });
  const assistant = await createStaff({ email: "asystent@t.test", capabilities: OLD_NO_COSTS, firstName: "Asystent" });
  const admin = await createStaff({ email: "kuba@t.test", role: "admin", firstName: "Kuba" });
  return { customer, car, car2, id, bartek, mechanic, assistant, admin };
}

async function snapshot() {
  const [v, c, a, u, log] = await Promise.all([
    db.select({ id: visits.id, number: visits.number, previous: visits.previousNumber }).from(visits).orderBy(asc(visits.id)),
    db.select().from(visitCounters).orderBy(asc(visitCounters.year)),
    db.select({ name: serviceActions.namePl, torque: serviceActions.requiresTorque }).from(serviceActions).orderBy(asc(serviceActions.namePl)),
    db.select({ id: users.id, caps: users.capabilities }).from(users).orderBy(asc(users.id)),
    db.select({ id: auditLog.id }).from(auditLog),
  ]);
  return { v, c, a, u, log: log.length };
}

beforeEach(async () => {
  setClock(null);
  await resetDb();
});
afterAll(async () => {
  setClock(null);
  await stopProducer();
  await closeDb();
});

describe("release 1.1.0 data migration (owner feedback 26.11.2026)", () => {
  it("is a no-op on an empty database (fresh install, tests)", async () => {
    await runMigration();
    expect(await db.select().from(visitCounters)).toEqual([]);
    expect(await db.select().from(auditLog)).toEqual([]);
  });

  it("renumbers orders N/YYYY, clears historic numbers, fixes the torque flag and migrates employees — once", async () => {
    const s = await preReleaseShape();
    await runMigration();

    const byId = async (id: string) => (await db.select().from(visits).where(eq(visits.id, id)))[0];
    // Workshop orders, cancelled included, 1..n per Warsaw year by check-in time.
    expect(await byId(s.id("JKN-2026-0002"))).toMatchObject({ number: "1/2026", previousNumber: "JKN-2026-0002" });
    expect(await byId(s.id("JKN-2026-0005"))).toMatchObject({ number: "2/2026", previousNumber: "JKN-2026-0005", status: "cancelled" });
    expect(await byId(s.id("JKN-2026-0009"))).toMatchObject({ number: "3/2026", previousNumber: "JKN-2026-0009" });
    // Historic entries: no number, the old one kept.
    expect(await byId(s.id("JKN-2026-0003"))).toMatchObject({ number: null, previousNumber: "JKN-2026-0003" });
    expect(await byId(s.id("JKN-2019-0001"))).toMatchObject({ number: null, previousNumber: "JKN-2019-0001" });

    // One System audit row per changed visit, with the numbers before and after.
    const renumbered = await db.select().from(auditLog).where(and(eq(auditLog.entity, "visit"), eq(auditLog.action, "renumber")));
    expect(renumbered).toHaveLength(5);
    expect(renumbered.every((r) => r.actorId === null)).toBe(true);
    const row = (id: string) => renumbered.find((r) => r.entityId === id);
    expect(row(s.id("JKN-2026-0009"))).toMatchObject({ before: { number: "JKN-2026-0009" }, after: { number: "3/2026" } });
    expect(row(s.id("JKN-2019-0001"))).toMatchObject({ before: { number: "JKN-2019-0001" }, after: { number: null } });

    // Counters continue after each year's highest number; 2019 had only a historic entry.
    expect(await db.select().from(visitCounters)).toEqual([{ year: 2026, last: 3 }]);

    // R5: the optional torque tick is gone from brake fluid only, audited.
    const actions = await db.select().from(serviceActions);
    expect(actions.find((a) => a.namePl === "Płyn hamulcowy")?.requiresTorque).toBe(false);
    expect(actions.find((a) => a.namePl.startsWith("Kontrola hamulców"))?.requiresTorque).toBe(true);
    const [torque] = await db.select().from(auditLog).where(eq(auditLog.entity, "service_action"));
    expect(torque).toMatchObject({ action: "update", actorId: null, before: { requiresTorque: true }, after: { requiresTorque: false } });

    // Workshop view: the all-capabilities employee stays in the office (+customers.view), the others lose customer work.
    const caps = async (id: string) => (await db.select({ c: users.capabilities }).from(users).where(eq(users.id, id)))[0].c;
    expect(await caps(s.bartek.id)).toEqual(["customers.view", ...OLD_ALL]);
    expect(await caps(s.mechanic.id)).toEqual(["costs.view", "costs.edit", "records.close", "quality.check"]);
    expect(await caps(s.assistant.id)).toEqual(["records.close"]);
    expect(await caps(s.admin.id)).toEqual([]);
    const employees = await db.select().from(auditLog).where(eq(auditLog.entity, "employee"));
    expect(employees).toHaveLength(3);
    expect(employees.find((e) => e.entityId === s.assistant.id)).toMatchObject({ before: { capabilities: OLD_NO_COSTS }, after: { capabilities: ["records.close"] } });

    // A second run changes nothing.
    const before = await snapshot();
    await runMigration();
    expect(await snapshot()).toEqual(before);

    // The app continues the 2026 numbering.
    setClock(() => warsawTime("2026-11-27", "09:00"));
    const next = await checkIn(actorFor(s.admin), s.car, { mileage: { value: 70000, unit: "km" } });
    expect(next.number).toBe("4/2026");

    // Archive search: the old and the new number find the same order; "3/2026" is not "13/2026".
    await db.execute(sql`
      INSERT INTO visits (number, vehicle_id, customer_id, status, checked_in_at, delivered_at)
      VALUES ('13/2025', ${s.car2}, ${s.customer.id}, 'delivered', '2025-06-01T09:00:00Z', '2025-06-01T15:00:00Z'),
             ('13/2026', ${s.car2}, ${s.customer.id}, 'delivered', '2026-11-25T09:00:00Z', '2026-11-25T15:00:00Z')`);
    const admin = actorFor(s.admin);
    const found = async (q: string) => (await deliveredArchive(admin, { q })).rows.map((r) => r.number);
    expect(await found("JKN-2026-0009")).toEqual(["3/2026"]);
    expect(await found("jkn-2026-9")).toEqual(["3/2026"]);
    expect(await found("3/2026")).toEqual(["3/2026"]);
    expect(await found("nr 13/2026")).toEqual(["13/2026"]);
  });
});
