import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { warsawTime } from "@/lib/calendar";
import { DEFAULT_EMPLOYEE_CAPABILITIES, OFFICE_CAPABILITIES } from "@/server/authz/capabilities";
import { appointmentForStaff, bookAppointment, dayBoard, plannedArrivals } from "@/server/booking/service";
import { setClock } from "@/server/clock";
import { createCustomerWithVehicle, getCustomerCard, recordConsentsOnStaffDevice, resendInvite, updateCustomer } from "@/server/customers/service";
import { closeDb, db } from "@/server/db/client";
import { appointments, auditLog, settings, vehicles, visits } from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import { callList, confirmedDates, contactLogFor, openRequests, problems, toContactCounts } from "@/server/requests/queries";
import { consentHistory } from "@/server/rodo/service";
import { getSettings } from "@/server/settings/service";
import { findPossibleDuplicates, recentFor, recentVehicles, recordRecentView, searchCustomers, searchVehicles } from "@/server/search/service";
import { createVehicle, getVehicleForStaff } from "@/server/vehicles/service";
import { deliveredArchive, findVisitByNumber, getVisitForStaff, staffDirectory, workshopBoard, workshopTasks } from "@/server/visits/queries";
import { changeStatus, checkIn, setIntakeChecklist, setSelfAssigned } from "@/server/visits/service";
import { actorFor, createStaff, resetDb } from "../helpers/db";

/**
 * The simple workshop view (owner feedback 26.11.2026, F13): employees without
 * customers.view see a customer's first name only — never the surname, phone,
 * e-mail or company — in every staff query, and can't reach office functions.
 */

const MONDAY = "2027-02-01";
const THU = "2027-02-04";
const SECRETS = ["Kowalski", "600100200", "jan@t.test", "Nowak", "603000000", "Pracownik"];

/** Nothing the workshop view must not see, anywhere in a serialised result (Maps included). */
function expectNoSecrets(value: unknown, label: string) {
  const json = JSON.stringify(value, (_k, v) => (v instanceof Map ? Object.fromEntries(v) : v));
  for (const s of SECRETS) expect(json, `${label} leaks "${s}"`).not.toContain(s);
}

async function world() {
  setClock(() => warsawTime(MONDAY, "10:00"));
  await db.insert(settings).values({ key: "booking", value: { days: [1, 2, 3, 4, 5] } });
  const admin = await createStaff({ email: "kuba@t.test", role: "admin", firstName: "Kuba" });
  const mechanic = await createStaff({ email: "krzysztof@t.test", capabilities: DEFAULT_EMPLOYEE_CAPABILITIES, firstName: "Krzysztof" });
  const officeUser = await createStaff({ email: "bartek@t.test", capabilities: OFFICE_CAPABILITIES, firstName: "Bartek" });
  const A = actorFor(admin);
  const jan = await createCustomerWithVehicle(A, {
    customer: { firstName: "Jan", lastName: "Kowalski", phone: "600100200", email: "jan@t.test" },
    vehicle: { vin: "WP0ZZZ99ZTS392124", make: "Porsche", model: "911", origin: "eu", plate: "WX 12345", mileage: { value: 60000, unit: "km" } },
    consents: null,
  });
  const ola = await createCustomerWithVehicle(A, {
    customer: { firstName: "Ola", lastName: "Nowak", phone: "603000000" },
    vehicle: { make: "Mazda", model: "MX-5", origin: "eu", plate: "WPR 9X11" },
    consents: null,
  });
  const M = actorFor(mechanic);
  const visit = await checkIn(M, jan.vehicleId!, { mileage: { value: 60500, unit: "km" }, customerRequest: "Stuki z przodu" });
  await bookAppointment(A, { vehicleId: ola.vehicleId!, services: ["serwis"], what: "Wymiana oleju", arrival: { day: THU, time: "08:00" } });
  const [appt] = await db.select().from(appointments).where(eq(appointments.vehicleId, ola.vehicleId!));
  return { admin, mechanic, officeUser, A, M, O: actorFor(officeUser), jan, ola, visit, appt };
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

describe("workshop view privacy (owner decision 3)", () => {
  it("staff queries give the workshop view the first name only — and the office everything", async () => {
    const w = await world();
    const M = w.M;

    const staffVisit = await getVisitForStaff(M, w.visit.id);
    expect(staffVisit.customer).toMatchObject({ firstName: "Jan", lastName: "", phone: null, email: null });
    expectNoSecrets(staffVisit, "getVisitForStaff");
    // Colleagues by first name only.
    expect([...staffVisit.names.values()].every((n) => n.lastName === "")).toBe(true);

    const car = await getVehicleForStaff(M, w.jan.vehicleId!);
    expect(car.owner).toMatchObject({ firstName: "Jan", lastName: "", phone: null });
    expectNoSecrets(car, "getVehicleForStaff");

    const board = await workshopBoard(M);
    expect(board[0]).toMatchObject({ customerFirst: "Jan", customerLast: "" });
    expectNoSecrets(board, "workshopBoard");

    const tasks = await workshopTasks(M);
    expect([...tasks.mine, ...tasks.others][0]).toMatchObject({ customerFirst: "Jan", plate: "WX 12345" });
    expectNoSecrets(tasks, "workshopTasks");

    const arrivals = await plannedArrivals(M);
    expect(arrivals[0]).toMatchObject({ customerFirst: "Ola", customerLast: "" });
    expectNoSecrets(arrivals, "plannedArrivals");

    const day = await dayBoard(M, THU);
    expect(day.bookings[0]).toMatchObject({ customerFirst: "Ola", customerLast: "", customerPhone: null });
    expectNoSecrets(day.bookings, "dayBoard");

    const one = await appointmentForStaff(M, w.appt.id);
    expect(one).toMatchObject({ customerFirst: "Ola", customerLast: "", customerPhone: null });
    expectNoSecrets({ ...one, bays: [] }, "appointmentForStaff");

    const colleagues = await staffDirectory(M);
    expect(colleagues.map((c) => c.lastName)).toEqual(colleagues.map(() => ""));
    expectNoSecrets(colleagues, "staffDirectory");

    const cars = await searchVehicles(M, "porsche");
    expect(cars[0].owner).toEqual({ firstName: "Jan", lastName: "" });
    expectNoSecrets(cars, "searchVehicles");

    // The office and the admin see the full picture.
    for (const office of [w.A, w.O]) {
      expect((await getVisitForStaff(office, w.visit.id)).customer).toMatchObject({ lastName: "Kowalski", phone: "+48600100200", email: "jan@t.test" });
      expect((await getVehicleForStaff(office, w.jan.vehicleId!)).owner).toMatchObject({ lastName: "Kowalski", phone: "+48600100200" });
      expect((await plannedArrivals(office))[0].customerLast).toBe("Nowak");
      expect((await dayBoard(office, THU)).bookings[0].customerPhone).toBe("+48603000000");
      expect((await staffDirectory(office)).some((c) => c.lastName === "Pracownik")).toBe(true);
      expect((await searchVehicles(office, "porsche"))[0].owner).toEqual({ firstName: "Jan", lastName: "Kowalski" });
    }
    // Without an actor (older callers) nothing changes.
    expect((await staffDirectory()).some((c) => c.lastName === "Pracownik")).toBe(true);
  });

  it("the archive: no search by the customer's name in the workshop view, surnames blanked", async () => {
    const w = await world();
    await db.insert(visits).values({
      number: "99/2026",
      vehicleId: w.jan.vehicleId!,
      customerId: w.jan.userId,
      status: "delivered",
      checkedInAt: warsawTime("2026-12-01", "09:00"),
      deliveredAt: warsawTime("2026-12-02", "15:00"),
      lockedAt: warsawTime("2026-12-02", "15:00"),
    });
    expect((await deliveredArchive(w.A, { q: "Kowalski" })).rows).toHaveLength(1);
    expect((await deliveredArchive(w.M, { q: "Kowalski" })).rows).toHaveLength(0);
    expect((await deliveredArchive(w.M, { q: "Jan" })).rows).toHaveLength(0);
    const byPlate = await deliveredArchive(w.M, { q: "WX 12345" });
    expect(byPlate.rows).toHaveLength(1);
    expect(byPlate.rows[0]).toMatchObject({ customerFirst: "Jan", customerLast: "" });
    expectNoSecrets(byPlate, "deliveredArchive");
  });

  it("office functions are forbidden in the workshop view and allowed for the office", async () => {
    const w = await world();
    const M = w.M;
    const forbidden = { code: "forbidden" };
    await expect(searchCustomers(M, "kowalski")).rejects.toMatchObject(forbidden);
    await expect(getCustomerCard(M, w.jan.userId)).rejects.toMatchObject(forbidden);
    await expect(updateCustomer(M, w.jan.userId, { firstName: "Jan", lastName: "K", phone: "600100200" })).rejects.toMatchObject(forbidden);
    await expect(resendInvite(M, w.jan.userId)).rejects.toMatchObject(forbidden);
    await expect(recordConsentsOnStaffDevice(M, w.jan.userId, { service_reminders: true })).rejects.toMatchObject(forbidden);
    await expect(callList(M)).rejects.toMatchObject(forbidden);
    await expect(openRequests(M)).rejects.toMatchObject(forbidden);
    await expect(confirmedDates(M)).rejects.toMatchObject(forbidden);
    await expect(problems(M)).rejects.toMatchObject(forbidden);
    await expect(contactLogFor(M, w.jan.userId)).rejects.toMatchObject(forbidden);
    await expect(consentHistory(M, w.jan.userId)).rejects.toMatchObject(forbidden);
    // Adding cars needs customers.create (build spec §2), the duplicate check is the new-customer flow's.
    await expect(createVehicle(M, w.jan.userId, { make: "BMW", model: "M3", origin: "eu" })).rejects.toMatchObject({ code: "forbidden", details: { capability: "customers.create" } });
    await expect(findPossibleDuplicates(M, { phone: "600100200" })).rejects.toMatchObject(forbidden);
    // The navigation badge just counts nothing.
    expect(await toContactCounts(M)).toEqual({ calls: 0, requests: 0, problems: 0 });

    // The office (Biuro preset) can.
    expect((await searchCustomers(w.O, "kowalski")).map((r) => r.lastName)).toEqual(["Kowalski"]);
    expect((await getCustomerCard(w.O, w.jan.userId)).user.lastName).toBe("Kowalski");
    await expect(callList(w.O)).resolves.toBeDefined();
    const { vehicle } = await createVehicle(w.O, w.jan.userId, { make: "BMW", model: "M3", origin: "eu" });
    expect(vehicle.make).toBe("BMW");
    expect(await findPossibleDuplicates(w.O, { phone: "600100200" })).toHaveLength(1);
  });
});

describe("car search for check-in (searchVehicles)", () => {
  it("finds by plate, VIN tail, make and model — never by the owner's name or phone — incl. cars without an owner", async () => {
    const w = await world();
    const ids = async (q: string, opts?: { ownerless?: boolean }) => (await searchVehicles(w.M, q, opts)).map((r) => `${r.make} ${r.model}`);
    expect(await ids("wx12345")).toEqual(["Porsche 911"]);
    expect(await ids("WX 123")).toEqual(["Porsche 911"]);
    expect(await ids("392124")).toEqual(["Porsche 911"]);
    expect(await ids("mazda")).toEqual(["Mazda MX-5"]);
    expect(await ids("mx-5")).toEqual(["Mazda MX-5"]);
    expect(await ids("kowalski")).toEqual([]);
    expect(await ids("600100")).toEqual([]);
    expect(await ids("j")).toEqual([]);

    const [porsche] = await searchVehicles(w.M, "porsche");
    expect(porsche).toMatchObject({ plate: "WX 12345", status: "active", activeVisit: { id: w.visit.id, number: w.visit.number } });
    const [mazda] = await searchVehicles(w.M, "mazda");
    expect(mazda.activeVisit).toBeNull();

    // A detached car (owner feedback 26.11.2026, F6) is still found, with no owner.
    await db.update(vehicles).set({ currentOwnerId: null }).where(eq(vehicles.id, w.ola.vehicleId!));
    expect((await searchVehicles(w.M, "mazda"))[0].owner).toBeNull();
    expect(await ids("", { ownerless: true })).toEqual(["Mazda MX-5"]);
    expect(await ids("porsche", { ownerless: true })).toEqual([]);
  });

  it("an order number opens that zlecenie", async () => {
    const w = await world();
    expect(w.visit.number).toBe("1/2027");
    expect(await findVisitByNumber(w.M, "1/2027")).toMatchObject({ id: w.visit.id, make: "Porsche", plate: "WX 12345" });
    expect(await findVisitByNumber(w.M, "nr 1 / 2027")).toMatchObject({ id: w.visit.id });
    expect(await findVisitByNumber(w.M, "2/2027")).toBeNull();
    expect(await findVisitByNumber(w.M, "porsche")).toBeNull();
  });

  it("recently opened: cars only in the workshop view", async () => {
    const w = await world();
    for (const a of [w.M, w.A]) {
      await recordRecentView(a, "customer", w.jan.userId);
      await recordRecentView(a, "vehicle", w.jan.vehicleId!);
    }
    const mine = await recentFor(w.M);
    expect(mine.map((r) => r.type)).toEqual(["vehicle"]);
    expectNoSecrets(mine, "recentFor");
    expect((await recentFor(w.A)).map((r) => r.type).sort()).toEqual(["customer", "vehicle"]);
    const cars = await recentVehicles(w.M);
    expect(cars).toHaveLength(1);
    expect(cars[0]).toMatchObject({ id: w.jan.vehicleId, activeVisit: { id: w.visit.id } });
  });
});

describe("Zadania and 'Biorę to auto'", () => {
  it("setSelfAssigned adds and removes only me, audited in the same transaction", async () => {
    const w = await world();
    const me = w.mechanic.id;
    expect(await setSelfAssigned(w.M, w.visit.id, true)).toEqual([me]);
    // Twice is a no-op, not a second audit row.
    expect(await setSelfAssigned(w.M, w.visit.id, true)).toEqual([me]);
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.entityId, w.visit.id), eq(auditLog.action, "assign_self")));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorId: me, before: { assignedEmployeeIds: [] }, after: { assignedEmployeeIds: [me] } });

    // Someone else's assignment stays when I take or give back the car.
    await setSelfAssigned(w.A, w.visit.id, true);
    expect(await setSelfAssigned(w.M, w.visit.id, false)).toEqual([w.admin.id]);
    const [row] = await db.select().from(visits).where(eq(visits.id, w.visit.id));
    expect(row.assignedEmployeeIds).toEqual([w.admin.id]);
    expect(await db.select().from(auditLog).where(and(eq(auditLog.entityId, w.visit.id), eq(auditLog.action, "assign_self")))).toHaveLength(3);
  });

  it("workshopTasks: my cars first, each with the next step that the rules allow", async () => {
    const w = await world();
    let tasks = await workshopTasks(w.M);
    expect(tasks.mine).toHaveLength(0);
    expect(tasks.others[0]).toMatchObject({ id: w.visit.id, next: { step: "protect", actionable: true }, mine: false, assigned: [] });

    await setSelfAssigned(w.M, w.visit.id, true);
    const { intake } = await getSettings("checklists");
    await setIntakeChecklist(w.M, w.visit.id, intake);
    tasks = await workshopTasks(w.M);
    expect(tasks.mine[0]).toMatchObject({ id: w.visit.id, mine: true, assigned: ["Krzysztof"], next: { step: "start" } });

    await changeStatus(w.M, w.visit.id, "diagnosing");
    tasks = await workshopTasks(w.M);
    expect(tasks.mine[0].next).toEqual({ step: "diagnosisVideo", actionable: true });
    // Someone else sees it among the others.
    expect((await workshopTasks(w.A)).others.map((t) => t.id)).toEqual([w.visit.id]);
  });

  it("a car checked in from a booking: the booking leaves plannedArrivals", async () => {
    const w = await world();
    const before = await plannedArrivals(w.M);
    expect(before.map((p) => p.vehicleId)).toEqual([w.ola.vehicleId]);
    await checkIn(w.M, w.ola.vehicleId!, { mileage: { value: 1000, unit: "km" }, appointmentId: w.appt.id });
    expect((await plannedArrivals(w.M)).map((p) => p.vehicleId)).toEqual([]);
  });
});
