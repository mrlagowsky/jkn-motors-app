import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { warsawTime } from "@/lib/calendar";
import { ASSISTANT_CAPABILITIES, DEFAULT_EMPLOYEE_CAPABILITIES } from "@/server/authz/capabilities";
import { setClock } from "@/server/clock";
import { createCustomerWithVehicle } from "@/server/customers/service";
import { closeDb, db } from "@/server/db/client";
import { outboundMessages, quotes, users, vehicles, visits } from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import { sendQuote } from "@/server/quotes/service";
import { addItem } from "@/server/visits/items";
import { customerVehiclePage, customerVisitPage, getVisitForStaff, visitViewForCustomer } from "@/server/visits/queries";
import { changeStatus, checkIn, closeBackfill, setDiagnosisNoVideoReason } from "@/server/visits/service";
import { actorFor, createStaff, resetDb, seedCatalog } from "../helpers/db";

/**
 * F4 (release 1.1.0): 0 grosze means "no price entered". The customer never
 * sees an amount for it — not per item, not as a total, not in history or a
 * quote — and a quote with no amount at all can't be sent.
 */

const INTAKE = ["Pokrowce na fotele", "Folia na kierownicę", "Dywaniki ochronne"];

beforeEach(async () => {
  setClock(null);
  await resetDb();
});
afterAll(async () => {
  setClock(null);
  await stopProducer();
  await closeDb();
});

async function world(opts: { company?: boolean } = {}) {
  setClock(() => warsawTime("2027-02-01", "10:00"));
  await seedCatalog();
  const admin = await createStaff({ email: "kuba@t.test", role: "admin", firstName: "Kuba" });
  const mechanic = await createStaff({ email: "krzysztof@t.test", capabilities: DEFAULT_EMPLOYEE_CAPABILITIES, firstName: "Krzysztof" });
  const assistant = await createStaff({ email: "asystent@t.test", capabilities: ASSISTANT_CAPABILITIES, firstName: "Asystent" });
  const created = await createCustomerWithVehicle(actorFor(admin), {
    customer: opts.company
      ? { firstName: "Marcin", lastName: "Kowalski", phone: "600100200", email: "marcin@t.test", type: "company", companyName: "Import USA", nip: "1234567883" }
      : { firstName: "Marcin", lastName: "Kowalski", phone: "600100200", email: "marcin@t.test" },
    vehicle: { make: "Porsche", model: "911", origin: "eu", plate: "WX 12345", mileage: { value: 60000, unit: "km" } },
    consents: null,
  });
  const [customer] = await db.select().from(users).where(eq(users.id, created.userId));
  return { K: actorFor(admin), A: actorFor(mechanic), S: actorFor(assistant), C: actorFor(customer), vehicleId: created.vehicleId! };
}

async function liveInDiagnosis(w: Awaited<ReturnType<typeof world>>) {
  const visit = await checkIn(w.A, w.vehicleId, { mileage: { value: 61000, unit: "km" }, intakeChecked: INTAKE });
  await changeStatus(w.A, visit.id, "diagnosing");
  await setDiagnosisNoVideoReason(w.A, visit.id, "Widać na zdjęciach");
  return visit;
}

describe("F4: no price shown to the customer when none was entered", () => {
  for (const company of [false, true]) {
    it(`historic entry without prices: no amounts on the visit or in history (${company ? "company" : "private"} customer)`, async () => {
      const w = await world({ company });
      const past = await checkIn(w.K, w.vehicleId, { backfill: { date: "2024-11-20", externalWorkshopName: "ASO Warszawa" } });
      await addItem(w.K, past.id, { name: "Olej silnikowy i filtr", kind: "replaced" });
      await addItem(w.K, past.id, { name: "Klocki hamulcowe przód", kind: "replaced" });
      await closeBackfill(w.K, past.id);

      const view = await customerVisitPage(w.C, w.vehicleId, past.id);
      expect(view.isCompany).toBe(company);
      expect(view.items).toHaveLength(2);
      for (const i of view.items) expect(i).toMatchObject({ gross: null, net: null, vatRate: null });
      expect(view.totals).toBeNull();

      const page = await customerVehiclePage(w.C, w.vehicleId);
      expect(page.history).toHaveLength(1);
      expect(page.history[0].money).toBeNull();
    });
  }

  it("mixed visit: the priced item and the total show, the unpriced item has no amount (company: no net/VAT either)", async () => {
    const w = await world({ company: true });
    const past = await checkIn(w.K, w.vehicleId, { backfill: { date: "2024-11-20" } });
    const priced = await addItem(w.K, past.id, { name: "Rozrząd", kind: "replaced", labourNetGrosze: 10000, vatRate: 23 });
    const free = await addItem(w.K, past.id, { name: "Kontrola płynów", kind: "inspected" });
    await closeBackfill(w.K, past.id);

    const view = await customerVisitPage(w.C, w.vehicleId, past.id);
    expect(view.items.find((i) => i.id === priced.id)).toMatchObject({ gross: 12300, net: 10000, vatRate: 23 });
    expect(view.items.find((i) => i.id === free.id)).toMatchObject({ gross: null, net: null, vatRate: null });
    // No "do" price anywhere: no range (owner 15.12.2026).
    expect(view.totals).toEqual({ gross: 12300, grossMax: null, net: 10000, vat: 2300 });

    const page = await customerVehiclePage(w.C, w.vehicleId);
    expect(page.history[0].money).toEqual({ gross: 12300, grossMax: null, net: 10000, vat: 2300 });
  });

  it("live visit: an item added by an assistant (no costs.edit) shows no amount to the customer", async () => {
    const w = await world();
    const visit = await checkIn(w.A, w.vehicleId, { mileage: { value: 61000, unit: "km" }, intakeChecked: INTAKE });
    const item = await addItem(w.S, visit.id, { name: "Wycieraczki", kind: "replaced", labourNetGrosze: 5000 });
    expect(item.grossGrosze).toBe(0);
    const view = await customerVisitPage(w.C, w.vehicleId, visit.id);
    expect(view.items.find((i) => i.id === item.id)?.gross).toBeNull();
    expect(view.totals).toBeNull();
  });

  it("a quote with no amount can't be sent and queues nothing", async () => {
    const w = await world();
    const visit = await liveInDiagnosis(w);
    await addItem(w.A, visit.id, { name: "Olej silnikowy i filtr", kind: "replaced" });
    await addItem(w.A, visit.id, { name: "Klocki hamulcowe tył", kind: "replaced" });
    const before = await db.select().from(outboundMessages);

    await expect(sendQuote(w.A, visit.id, { type: "initial" })).rejects.toMatchObject({ code: "quote_no_price" });
    expect(await db.select().from(quotes)).toEqual([]);
    expect(await db.select().from(outboundMessages)).toHaveLength(before.length);
    expect((await db.select().from(visits).where(eq(visits.id, visit.id)))[0].status).toBe("diagnosing");
  });

  it("mixed quote: the customer's unpriced line has no amount, the quote total is shown", async () => {
    const w = await world({ company: true });
    const visit = await liveInDiagnosis(w);
    const priced = await addItem(w.A, visit.id, { name: "Klocki i tarcze przód", kind: "replaced", labourNetGrosze: 30000, partsNetGrosze: 70000 });
    const free = await addItem(w.A, visit.id, { name: "Kontrola płynów", kind: "inspected" });
    const quote = await sendQuote(w.A, visit.id, { type: "initial" });
    expect(quote.grossGrosze).toBe(123000);
    const [msg] = await db.select().from(outboundMessages).where(eq(outboundMessages.templateKey, "quote_ready"));
    expect(msg.bodyRendered).toMatch(/1 230,00 zł/);
    expect(msg.bodyRendered).not.toMatch(/(^|\s)0,00\s*zł/);

    const view = await customerVisitPage(w.C, w.vehicleId, visit.id);
    const [q] = view.quotes;
    expect(q).toMatchObject({ gross: 123000, net: 100000, vat: 23000 });
    expect(q.lines.find((l) => l.itemId === priced.id)).toMatchObject({ gross: 123000, net: 100000, vatRate: 23 });
    expect(q.lines.find((l) => l.itemId === free.id)).toMatchObject({ gross: null, net: null, vatRate: null });
  });

  it("read-only link view still carries no money at all (regression)", async () => {
    const w = await world();
    const past = await checkIn(w.K, w.vehicleId, { backfill: { date: "2024-11-20" } });
    await addItem(w.K, past.id, { name: "Rozrząd", kind: "replaced", labourNetGrosze: 10000 });
    const [v] = await db.select().from(visits).where(eq(visits.id, past.id));
    const [car] = await db.select().from(vehicles).where(eq(vehicles.id, w.vehicleId));
    const view = await visitViewForCustomer(v, car, w.C.user.id, { withCosts: false });
    expect(view.items.every((i) => i.gross === null && i.net === null && i.vatRate === null)).toBe(true);
    expect(view.totals).toBeNull();
    expect(view.quotes).toEqual([]);
  });

  it("staff totals are unchanged: costs.view gets 0 (not null) on an unpriced visit, no costs.view gets null", async () => {
    const w = await world();
    const visit = await checkIn(w.A, w.vehicleId, { mileage: { value: 61000, unit: "km" }, intakeChecked: INTAKE });
    await addItem(w.A, visit.id, { name: "Diagnostyka", kind: "inspected" });
    expect((await getVisitForStaff(w.K, visit.id)).totals).toEqual({ net: 0, vat: 0, gross: 0 });
    expect((await getVisitForStaff(w.S, visit.id)).totals).toBeNull();
  });
});
