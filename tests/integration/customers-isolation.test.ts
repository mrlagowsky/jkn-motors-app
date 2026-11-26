import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { setClock } from "@/server/clock";
import { recordConsents } from "@/server/consents/service";
import { createCustomerWithVehicle } from "@/server/customers/service";
import { closeDb, db } from "@/server/db/client";
import { consents, mediaAssets, outboundMessages } from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import { signMediaPath, updateMedia, verifyMediaSignature } from "@/server/media/service";
import { openShortLink } from "@/server/notify/short-links";
import { findPossibleDuplicates, searchCustomers } from "@/server/search/service";
import { createVehicle, getVehicleForCustomer } from "@/server/vehicles/service";
import { customerVehiclePage, customerVisitPage } from "@/server/visits/queries";
import { checkIn } from "@/server/visits/service";
import { actorFor, createStaff, resetDb } from "../helpers/db";
import { users } from "@/server/db/schema";
import { createShortLink, findShortLink } from "@/server/notify/short-links";
import { mileageByShortLink, mileageLinkCars } from "@/server/vehicles/mileage-link";

beforeEach(async () => {
  setClock(null);
  await resetDb();
});
afterAll(async () => {
  await stopProducer();
  await closeDb();
});

async function customerActor(id: string) {
  const [u] = await db.select().from(users).where(eq(users.id, id));
  return actorFor(u);
}

describe("new customer at the counter (spec §3)", () => {
  it("creates customer + first car + consents on the staff phone, and sends the invite naming the car", async () => {
    const staff = await createStaff({ email: "s@t.test", role: "admin" });
    const res = await createCustomerWithVehicle(actorFor(staff), {
      customer: { firstName: "Łukasz", lastName: "Żółkiewski", phone: "601 222 333", email: "lukasz@t.test", vip: true, vipNote: "woli telefon" },
      vehicle: { vin: "1M8GDM9AXKP042788", make: "Ford", model: "Mustang", origin: "usa", plate: "wx-12345", mileage: { value: 10000, unit: "mi" } },
      consents: { service_reminders: true, marketing_sms: false, marketing_email: false, media_use: false },
    });
    expect(res.vinWarning).toBeNull(); // valid North American check digit
    const rows = await db.select().from(consents).where(eq(consents.userId, res.userId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: "service_reminders", method: "in_person_staff_device", witnessEmployeeId: staff.id });
    const [invite] = await db.select().from(outboundMessages).where(eq(outboundMessages.to, "lukasz@t.test"));
    expect(invite.bodyRendered).toContain("historię serwisową Ford Mustang");
  });

  it("blocks a VIN registered under another customer and warns on a bad North American check digit", async () => {
    const staff = actorFor(await createStaff({ email: "s2@t.test", role: "admin" }));
    await createCustomerWithVehicle(staff, {
      customer: { firstName: "A", lastName: "A", phone: "601000001" },
      vehicle: { vin: "WP0ZZZ99ZTS392124", make: "Porsche", model: "911", origin: "eu" },
    });
    await expect(
      createCustomerWithVehicle(staff, {
        customer: { firstName: "B", lastName: "B", phone: "601000002" },
        vehicle: { vin: "wp0zzz99zts392124", make: "Porsche", model: "911", origin: "eu" },
      }),
    ).rejects.toMatchObject({ code: "vin_registered" });
    // Rolled back: no half-created customer B.
    expect(await db.select().from(users).where(eq(users.phone, "+48601000002"))).toHaveLength(0);
    const r = await createCustomerWithVehicle(staff, {
      customer: { firstName: "C", lastName: "C", phone: "601000003" },
      vehicle: { vin: "1M8GDM9A1KP042788", make: "Ford", model: "F-150", origin: "usa" },
    });
    expect(r.vinWarning).toBe("check_digit_mismatch");
    await expect(
      createVehicle(staff, r.userId, { vin: "1M8GDM9AXKP04278O", make: "X", model: "Y", origin: "eu" }),
    ).rejects.toMatchObject({ code: "validation" });
  });
});

describe("staff lookup (spec §3)", () => {
  it("finds by name without diacritics, phone in any format, plate, VIN tail, make and model", async () => {
    const staff = actorFor(await createStaff({ email: "s3@t.test", role: "admin" }));
    await createCustomerWithVehicle(staff, {
      customer: { firstName: "Łukasz", lastName: "Wójcik", phone: "+48 602 345 678", email: "lw@t.test" },
      vehicle: { vin: "WP0ZZZ99ZTS392124", make: "Porsche", model: "911 Carrera", origin: "eu", plate: "WX 12345" },
    });
    await createCustomerWithVehicle(staff, {
      customer: { firstName: "Ola", lastName: "Nowak", phone: "603000000" },
      vehicle: { make: "Mazda", model: "MX-5", origin: "eu", plate: "WPR 9X11" },
    });
    const name = (q: string) => searchCustomers(staff, q).then((r) => r.map((x) => x.firstName));
    expect(await name("lukasz")).toEqual(["Łukasz"]);
    expect(await name("WOJCIK")).toEqual(["Łukasz"]);
    expect(await name("602-345")).toEqual(["Łukasz"]);
    expect(await name("wx12345")).toEqual(["Łukasz"]);
    expect(await name("392124")).toEqual(["Łukasz"]);
    expect(await name("mx-5")).toEqual(["Ola"]);
    expect(await name("porsche lukasz")).toEqual(["Łukasz"]);
    expect(await name("porsche ola")).toEqual([]);
    const [hit] = await searchCustomers(staff, "lukasz");
    expect(hit.vehicles[0]).toMatchObject({ make: "Porsche", plate: "WX 12345", inWorkshop: false });
    const dupes = await findPossibleDuplicates(staff, { phone: "602345678" });
    expect(dupes).toHaveLength(1);
  });
});

describe("customer data isolation (spec §15 scenario 5)", () => {
  it("customer B cannot open customer A's car, visit, media URL or short link", async () => {
    const staffUser = await createStaff({ email: "s4@t.test", role: "admin" });
    const staff = actorFor(staffUser);
    const a = await createCustomerWithVehicle(staff, {
      customer: { firstName: "A", lastName: "Owner", phone: "604000001", email: "a@t.test" },
      vehicle: { make: "BMW", model: "M3", origin: "eu" },
    });
    const b = await createCustomerWithVehicle(staff, {
      customer: { firstName: "B", lastName: "Other", phone: "604000002", email: "b@t.test" },
      vehicle: { make: "Audi", model: "RS4", origin: "eu" },
    });
    const visit = await checkIn(staff, a.vehicleId!, { mileage: { value: 1000, unit: "km" } });
    const A = await customerActor(a.userId);
    const B = await customerActor(b.userId);

    expect((await customerVehiclePage(A, a.vehicleId!)).vehicle.id).toBe(a.vehicleId);
    expect((await customerVisitPage(A, a.vehicleId!, visit.id)).visit.number).toBe(visit.number);
    await expect(customerVehiclePage(B, a.vehicleId!)).rejects.toMatchObject({ code: "not_found" });
    await expect(customerVisitPage(B, a.vehicleId!, visit.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(customerVisitPage(B, b.vehicleId!, visit.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(getVehicleForCustomer(B, a.vehicleId!)).rejects.toMatchObject({ code: "not_found" });
    // Staff ids are refused on customer endpoints.
    await expect(customerVehiclePage(staff, a.vehicleId!)).rejects.toMatchObject({ code: "not_found" });

    // Signed media URLs: tampering and expiry fail.
    const exp = Math.floor(Date.now() / 1000) + 60;
    const url = new URL(`http://x${signMediaPath("00000000-0000-0000-0000-000000000001", "display.webp", exp)}`);
    const s = url.searchParams.get("s");
    expect(verifyMediaSignature("00000000-0000-0000-0000-000000000001", "display.webp", String(exp), s)).toBe(true);
    expect(verifyMediaSignature("00000000-0000-0000-0000-000000000002", "display.webp", String(exp), s)).toBe(false);
    expect(verifyMediaSignature("00000000-0000-0000-0000-000000000001", "thumb.webp", String(exp), s)).toBe(false);
    setClock(() => new Date((exp + 5) * 1000));
    expect(verifyMediaSignature("00000000-0000-0000-0000-000000000001", "display.webp", String(exp), s)).toBe(false);
    setClock(null);

    // The check-in message carries a short link; it expires after 30 days.
    const [msg] = await db
      .select()
      .from(outboundMessages)
      .where(and(eq(outboundMessages.to, "a@t.test"), eq(outboundMessages.templateKey, "visit_checked_in")));
    const token = msg.bodyRendered.match(/\/s\/([A-Za-z0-9_-]+)/)?.[1];
    expect(token).toBeTruthy();
    const link = await openShortLink(token!);
    expect(link?.customerId).toBe(a.userId);
    expect(link?.scope).toEqual({ type: "visit", visitId: visit.id });
    setClock(() => new Date(Date.now() + 31 * 86_400_000));
    expect(await openShortLink(token!)).toBeNull();
    expect(await openShortLink("not-a-real-token-value")).toBeNull();
  });
});

describe("mileage-question links (F8)", () => {
  it("another signed-in customer gets nothing from a mileage link, nor can it reach their own car", async () => {
    const staff = actorFor(await createStaff({ email: "s6@t.test", role: "admin" }));
    const a = await createCustomerWithVehicle(staff, {
      customer: { firstName: "A", lastName: "Owner", phone: "606000001", email: "a6@t.test" },
      vehicle: { make: "BMW", model: "M3", origin: "eu", mileage: { value: 1000, unit: "km" } },
    });
    const b = await createCustomerWithVehicle(staff, {
      customer: { firstName: "B", lastName: "Other", phone: "606000002", email: "b6@t.test" },
      vehicle: { make: "Audi", model: "RS4", origin: "eu" },
    });
    const { token } = await createShortLink(db, { customerId: a.userId, target: `/garaz/${a.vehicleId}`, scope: { type: "mileage", vehicleIds: [a.vehicleId!] } });
    const B = await customerActor(b.userId);

    await expect(mileageByShortLink(token, { vehicleId: a.vehicleId!, value: 2000, unit: "km" }, { id: B.user.id, role: "customer" })).rejects.toMatchObject({ code: "not_found" });
    await expect(mileageByShortLink(token, { vehicleId: b.vehicleId!, value: 2000, unit: "km" })).rejects.toMatchObject({ code: "not_found" });
    // The link shows only its own customer's car.
    expect((await mileageLinkCars((await findShortLink(token))!)).map((c) => c.id)).toEqual([a.vehicleId]);
    // Signed out, the link stands for A, for A's car only.
    await mileageByShortLink(token, { vehicleId: a.vehicleId!, value: 2000, unit: "km" });
  });
});

describe("R8: marketing use of photos", () => {
  it("needs the customer's media consent and blurred plates", async () => {
    const staffUser = await createStaff({ email: "s5@t.test", role: "admin" });
    const staff = actorFor(staffUser);
    const a = await createCustomerWithVehicle(staff, {
      customer: { firstName: "M", lastName: "C", phone: "605000001" },
      vehicle: { make: "Mazda", model: "MX-5", origin: "eu" },
    });
    const [asset] = await db
      .insert(mediaAssets)
      .values({ type: "photo", vehicleId: a.vehicleId!, storageKey: "media/x/display.webp", status: "ready" })
      .returning();
    await expect(updateMedia(staff, asset.id, { marketingOk: true, platesBlurred: true })).rejects.toMatchObject({
      code: "rule_r8_media_consent",
    });
    await db.transaction((tx) => recordConsents(tx, a.userId, { media_use: true }, { method: "app" }, { actorId: a.userId }));
    await expect(updateMedia(staff, asset.id, { marketingOk: true })).rejects.toMatchObject({ code: "rule_r8_plates" });
    await updateMedia(staff, asset.id, { marketingOk: true, platesBlurred: true });
    const [row] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, asset.id));
    expect(row.marketingOk).toBe(true);
  });
});
