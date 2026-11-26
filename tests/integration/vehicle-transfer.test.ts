import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { setClock } from "@/server/clock";
import { closeDb, db } from "@/server/db/client";
import { appointments, auditLog, vehicleOwnerships, vehicles } from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import { createShortLink, findShortLink } from "@/server/notify/short-links";
import { createVehicle, getVehicleForCustomer } from "@/server/vehicles/service";
import { transferVehicle } from "@/server/vehicles/transfer";
import { customerVehiclePage } from "@/server/visits/queries";
import { checkIn } from "@/server/visits/service";
import { actorFor, createCustomerRow, createStaff, resetDb } from "../helpers/db";

beforeEach(async () => {
  setClock(null);
  await resetDb();
});
afterAll(async () => {
  setClock(null);
  await stopProducer();
  await closeDb();
});

const VIN = "JM1NDAD75J0123456";

/** Marta's MX-5 with a past visit, links in her messages and a booking ahead; Piotr has bought it. */
async function world() {
  const kuba = await createStaff({ email: "kuba@t.test", role: "admin", firstName: "Kuba" });
  const bartek = await createStaff({ email: "bartek@t.test", firstName: "Bartek" });
  const marta = await createCustomerRow({ phone: "+48600700100", firstName: "Marta" });
  const piotr = await createCustomerRow({ phone: "+48600700101", firstName: "Piotr" });
  const admin = actorFor(kuba);
  const { vehicle } = await createVehicle(admin, marta.id, { make: "Mazda", model: "MX-5", origin: "eu", vin: VIN, plate: "WX 5MX5" });
  await db.update(vehicles).set({ nickname: "Fioletowa" }).where(eq(vehicles.id, vehicle.id));
  const past = await checkIn(admin, vehicle.id, { backfill: { date: "2025-03-01" } });
  const carLink = await createShortLink(db, { customerId: marta.id, target: `/garaz/${vehicle.id}`, scope: { type: "vehicle", vehicleId: vehicle.id } });
  const visitLink = await createShortLink(db, { customerId: marta.id, target: `/garaz/${vehicle.id}/wizyty/${past.id}`, scope: { type: "visit", visitId: past.id } });
  const garageLink = await createShortLink(db, { customerId: marta.id, target: "/garaz", scope: { type: "garage" } });
  const [booking] = await db
    .insert(appointments)
    .values({ customerId: marta.id, vehicleId: vehicle.id, day: "2030-01-07", part: "morning", endDay: "2030-01-07", endPart: "afternoon", halfDays: 2, services: ["serwis"], what: "", source: "online" })
    .returning();
  return { kuba, bartek, marta, piotr, admin, vehicle, past, links: { carLink, visitLink, garageLink }, booking };
}

/** Tokens are stored hashed: a revoked (or expired) link no longer resolves. */
const linkRevoked = async (token: string) => (await findShortLink(token)) === null;

describe("ownership transfer: history follows the VIN (spec §3)", () => {
  it("an admin moves a sold car to its new owner, with 2FA and a reason; the old owner's access, links and bookings end", async () => {
    const w = await world();
    const input = { vin: VIN.toLowerCase(), reason: "Sprzedaż auta 15.11.2026" };
    await expect(transferVehicle(actorFor(w.bartek), w.piotr.id, input)).rejects.toMatchObject({ code: "forbidden" });
    await expect(transferVehicle(actorFor(w.kuba, { mfaAt: new Date(Date.now() - 60 * 60_000) }), w.piotr.id, input)).rejects.toMatchObject({ code: "step_up_required" });
    await expect(transferVehicle(w.admin, w.piotr.id, { vin: "WP0ZZZ99ZTS392124", reason: "x" })).rejects.toMatchObject({ details: { issues: [{ field: "vin", code: "vin_unknown" }] } });
    await expect(transferVehicle(w.admin, w.piotr.id, { vin: "JM1NDAD75J012345" })).rejects.toMatchObject({ details: { issues: [{ field: "vin", code: "vin_length" }] } });
    await expect(transferVehicle(w.admin, w.marta.id, input)).rejects.toMatchObject({ details: { issues: [{ field: "vin", code: "vin_same_owner" }] } });

    const r = await transferVehicle(w.admin, w.piotr.id, input);
    expect(r).toEqual({ vehicleId: w.vehicle.id, fromCustomerId: w.marta.id, cancelledBookings: 1 });
    const [car] = await db.select().from(vehicles).where(eq(vehicles.id, w.vehicle.id));
    expect(car).toMatchObject({ currentOwnerId: w.piotr.id, status: "active", nickname: null, vin: VIN, plate: "WX 5MX5" });
    const periods = await db.select().from(vehicleOwnerships).where(eq(vehicleOwnerships.vehicleId, w.vehicle.id));
    expect(periods.find((p) => p.customerId === w.marta.id)?.to).not.toBeNull();
    expect(periods.find((p) => p.customerId === w.piotr.id)?.to).toBeNull();
    expect((await db.select().from(appointments).where(eq(appointments.id, w.booking.id)))[0]).toMatchObject({ status: "cancelled", cancelReason: "vehicle_transferred" });
    expect(await linkRevoked(w.links.carLink.token)).toBe(true);
    expect(await linkRevoked(w.links.visitLink.token)).toBe(true);
    expect(await linkRevoked(w.links.garageLink.token)).toBe(false);
    const [audit] = await db.select().from(auditLog).where(and(eq(auditLog.entityId, w.vehicle.id), eq(auditLog.action, "transfer")));
    expect(audit).toMatchObject({ reason: "Sprzedaż auta 15.11.2026", before: { ownerId: w.marta.id } });

    // Marta no longer reaches the car; Piotr sees it without her visits.
    await expect(getVehicleForCustomer(actorFor(w.marta), w.vehicle.id)).rejects.toMatchObject({ code: "not_found" });
    const page = await customerVehiclePage(actorFor(w.piotr), w.vehicle.id);
    expect(page.history).toHaveLength(0);
  });

  it("a reason is optional (owner feedback 26.11.2026); the period ends as a transfer", async () => {
    const w = await world();
    await transferVehicle(w.admin, w.piotr.id, { vin: VIN, reason: "  " });
    const [audit] = await db.select().from(auditLog).where(and(eq(auditLog.entityId, w.vehicle.id), eq(auditLog.action, "transfer")));
    expect(audit.reason).toBeNull();
    const [ended] = await db.select().from(vehicleOwnerships).where(and(eq(vehicleOwnerships.vehicleId, w.vehicle.id), eq(vehicleOwnerships.customerId, w.marta.id)));
    expect(ended.endReason).toBe("transfer");
  });

  it("a car in the workshop moves only after its visit is handed over or cancelled", async () => {
    const w = await world();
    await checkIn(w.admin, w.vehicle.id, { mileage: { value: 81000, unit: "km" } });
    await expect(transferVehicle(w.admin, w.piotr.id, { vin: VIN, reason: "Sprzedaż" })).rejects.toMatchObject({
      details: { issues: [{ field: "vin", code: "vin_car_in_workshop" }] },
    });
    expect((await db.select().from(vehicles).where(eq(vehicles.id, w.vehicle.id)))[0].currentOwnerId).toBe(w.marta.id);
  });
});
