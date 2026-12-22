import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { warsawTime } from "@/lib/calendar";
import { DEFAULT_EMPLOYEE_CAPABILITIES, NO_COSTS_CAPABILITIES, OFFICE_CAPABILITIES } from "@/server/authz/capabilities";
import { setClock } from "@/server/clock";
import { createCustomerWithVehicle } from "@/server/customers/service";
import { closeDb, db } from "@/server/db/client";
import { customerRequests, outboundMessages, quotes, reminders, serviceItems, settings, users, visits } from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import { decideQuote, expireQuotes, quotesBoard, quotesForStaff, recordQuoteDecision, sendQuote, withdrawQuote } from "@/server/quotes/service";
import { addItem, updateItem } from "@/server/visits/items";
import { customerVisitPage, getVisitForStaff, staffCounts } from "@/server/visits/queries";
import { changeStatus, checkIn, recordScopeApproval, setDiagnosisNoVideoReason } from "@/server/visits/service";
import { actorFor, createCustomerRow, createStaff, resetDb, seedCatalog } from "../helpers/db";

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

/** Monday 1 Feb 2027: a Porsche in diagnosis with two items found. */
async function world() {
  setClock(() => warsawTime("2027-02-01", "10:00"));
  const action = await seedCatalog();
  const admin = await createStaff({ email: "kuba@t.test", role: "admin", firstName: "Kuba" });
  const mechanic = await createStaff({ email: "krzysztof@t.test", capabilities: DEFAULT_EMPLOYEE_CAPABILITIES, firstName: "Krzysztof" });
  const created = await createCustomerWithVehicle(actorFor(admin), {
    customer: { firstName: "Marcin", lastName: "Kowalski", phone: "600100200", email: "marcin@t.test" },
    vehicle: { make: "Porsche", model: "911", origin: "eu", plate: "WX 12345", mileage: { value: 60000, unit: "km" } },
    consents: null,
  });
  const [customer] = await db.select().from(users).where(eq(users.id, created.userId));
  const A = actorFor(mechanic);
  const visit = await checkIn(A, created.vehicleId!, { mileage: { value: 61000, unit: "km" }, intakeChecked: INTAKE });
  await changeStatus(A, visit.id, "diagnosing");
  const brakes = action("Kontrola hamulców (klocki, tarcze)");
  const pads = await addItem(A, visit.id, { serviceActionId: brakes.id, name: "Klocki i tarcze przód", kind: "replaced", torqueConfirmed: true, labourNetGrosze: 30000, partsNetGrosze: 90000 });
  const oil = await addItem(A, visit.id, { name: "Olej silnikowy i filtr", kind: "replaced", labourNetGrosze: 10000, partsNetGrosze: 25000 });
  return { admin, mechanic, A, customer, C: actorFor(customer), visit, pads, oil, vehicleId: created.vehicleId! };
}

const visitRow = async (id: string) => (await db.select().from(visits).where(eq(visits.id, id)))[0];

describe("online quotes (phase 3, package US-C06/C07)", () => {
  it("initial quote: R3 first; sent to the customer; items frozen; accepting records R1 from the app, tells the office and leaves the car to be planned", async () => {
    const { A, C, visit, oil, admin } = await world();

    // R3: the diagnosis video (or a reason) comes before the quote.
    await expect(sendQuote(A, visit.id, { type: "initial" })).rejects.toMatchObject({ code: "rule_r3_diagnosis_video" });
    await setDiagnosisNoVideoReason(A, visit.id, "Zużycie widać na zdjęciach");
    const quote = await sendQuote(A, visit.id, { type: "initial", message: "Hamulce do wymiany od razu, olej przy okazji." });
    expect(quote).toMatchObject({ version: 1, type: "initial", status: "sent", validUntil: "2027-02-08", grossGrosze: Math.round(120000 * 1.23) + Math.round(35000 * 1.23) });
    expect(quote.lines.map((l) => l.name)).toEqual(["Klocki i tarcze przód", "Olej silnikowy i filtr"]);
    expect((await visitRow(visit.id)).status).toBe("quote_pending");
    const sent = await db.select().from(outboundMessages).where(eq(outboundMessages.templateKey, "quote_ready"));
    expect(sent.length).toBeGreaterThan(0);
    expect(sent[0].bodyRendered).toMatch(/1 906,50 zł/);

    // What the customer is looking at can't change under them.
    await expect(addItem(A, visit.id, { name: "Wycieraczki", kind: "replaced" })).rejects.toMatchObject({ code: "quote_open_locked" });
    await expect(updateItem(A, oil.id, { name: "Olej 5W40", kind: "replaced" })).rejects.toMatchObject({ code: "quote_open_locked" });
    // Nobody else decides for the customer.
    await expect(decideQuote(A, quote.id, { accept: true })).rejects.toMatchObject({ code: "forbidden" });
    const other = actorFor(await createCustomerRow({ phone: "+48600100999", firstName: "Obcy" }));
    await expect(decideQuote(other, quote.id, { accept: true })).rejects.toMatchObject({ code: "not_found" });

    // An office employee who may not see costs (spec §2).
    const clerk = await createStaff({
      email: "biuro@t.test",
      firstName: "Basia",
      capabilities: OFFICE_CAPABILITIES.filter((c) => c !== "costs.view" && c !== "costs.edit"),
    });
    const accepted = await decideQuote(C, quote.id, { accept: true });
    expect(accepted).toMatchObject({ status: "accepted", decision: { by: C.user.id, method: "app", ip: "127.0.0.1", userAgent: "vitest" } });
    const v = await visitRow(visit.id);
    // Not straight into the repair (owner 22.12.2026): the car waits until the office plans it.
    expect(v.status).toBe("checked_in");
    expect(v.scopeApproval).toMatchObject({ method: "app", employeeId: null, customerId: C.user.id, quoteId: quote.id });
    await expect(decideQuote(C, quote.id, { accept: false })).rejects.toMatchObject({ code: "quote_not_open" });
    // The office is told — e-mails (no push device here), none to the mechanic's workshop view;
    // the amount only for those who may see costs.
    const office = await db.select().from(outboundMessages).where(eq(outboundMessages.templateKey, "quote_accepted_office"));
    expect(office.map((m) => [m.userId, m.channel]).sort()).toEqual([[admin.id, "email"], [clerk.id, "email"]].sort());
    const toAdmin = office.find((m) => m.userId === admin.id)!;
    expect(toAdmin.bodyRendered).toContain("Marcin Kowalski");
    expect(toAdmin.bodyRendered).toContain(`/wizyty/${visit.id}`);
    expect(toAdmin.bodyRendered).toMatch(/Kwota: 1 906,50 zł\./);
    const toClerk = office.find((m) => m.userId === clerk.id)!;
    expect(toClerk.bodyRendered).toContain("Marcin Kowalski");
    expect(toClerk.bodyRendered).not.toMatch(/Kwota|zł/);
    // On "W warsztacie → Wyceny" (an office screen) until the repair starts; then the repair can start.
    const O = actorFor(admin);
    await expect(quotesBoard(A)).rejects.toMatchObject({ code: "forbidden" });
    expect((await quotesBoard(O)).accepted.map((q) => q.id)).toEqual([quote.id]);
    expect((await quotesBoard(actorFor(clerk))).accepted[0]).toMatchObject({ grossGrosze: null, grossMaxGrosze: null });
    await changeStatus(A, visit.id, "in_progress");
    expect((await quotesBoard(O)).accepted).toHaveLength(0);
  });

  it("a quote accepted by phone tells nobody; with both office channels off, an app acceptance doesn't either", async () => {
    const { A, C, visit, admin } = await world();
    await setDiagnosisNoVideoReason(A, visit.id, "Widać gołym okiem");
    const quote = await sendQuote(A, visit.id, { type: "initial" });
    expect((await quotesBoard(actorFor(admin))).waiting.map((q) => q.id)).toEqual([quote.id]);
    await recordQuoteDecision(A, quote.id, { accept: true, method: "phone" });
    expect(await db.select().from(outboundMessages).where(eq(outboundMessages.templateKey, "quote_accepted_office"))).toHaveLength(0);

    await changeStatus(A, visit.id, "in_progress");
    await db.insert(settings).values({ key: "notifications", value: { officeQuoteAccepted: { push: false, email: false } } });
    await addItem(A, visit.id, { name: "Pióra wycieraczek", kind: "replaced", partsNetGrosze: 8000, extraApproval: { method: "quote" } });
    const extra = await sendQuote(A, visit.id, { type: "additional", reason: "Smugi na szybie" });
    await decideQuote(C, extra.id, { accept: true });
    expect(await db.select().from(outboundMessages).where(eq(outboundMessages.templateKey, "quote_accepted_office"))).toHaveLength(0);
  });

  it("additional quote: pending work blocks the quality check; a rejection declines it, keeps it off the bill and asks staff to call", async () => {
    const { A, C, visit } = await world();
    await setDiagnosisNoVideoReason(A, visit.id, "Widać gołym okiem");
    await decideQuote(C, (await sendQuote(A, visit.id, { type: "initial" })).id, { accept: true });
    await changeStatus(A, visit.id, "in_progress");

    // Found during the repair: it waits for the customer instead of needing a phone approval.
    const extra = await addItem(A, visit.id, { name: "Tuleje wahacza", kind: "replaced", labourNetGrosze: 40000, partsNetGrosze: 20000, extraApproval: { method: "quote" } });
    expect(extra).toMatchObject({ approvalStatus: "pending", extraApproval: null });
    expect(await db.select().from(reminders).where(and(eq(reminders.sourceType, "item"), eq(reminders.sourceId, extra.id)))).toHaveLength(0);
    await expect(changeStatus(A, visit.id, "quality_check")).rejects.toMatchObject({ code: "rule_r2_pending" });

    await expect(sendQuote(A, visit.id, { type: "additional" })).rejects.toMatchObject({ code: "validation" });
    const q2 = await sendQuote(A, visit.id, { type: "additional", reason: "Luz na tulejach przy wymianie hamulców" });
    expect(q2).toMatchObject({ version: 2, type: "additional", lines: [expect.objectContaining({ itemId: extra.id })] });
    expect((await db.select().from(outboundMessages).where(eq(outboundMessages.templateKey, "quote_additional"))).length).toBeGreaterThan(0);

    await decideQuote(C, q2.id, { accept: false, note: "Zrobię przy następnej wizycie" });
    const [declined] = await db.select().from(serviceItems).where(eq(serviceItems.id, extra.id));
    expect(declined.approvalStatus).toBe("declined");
    const [request] = await db.select().from(customerRequests).where(eq(customerRequests.type, "quote"));
    expect(request.payload).toMatchObject({ quoteId: q2.id, note: "Zrobię przy następnej wizycie" });
    const staffView = await getVisitForStaff(A, visit.id);
    expect(staffView.totals?.gross).toBe(Math.round(120000 * 1.23) + Math.round(35000 * 1.23));
    await changeStatus(A, visit.id, "quality_check");
  });

  it("expired quotes can't be accepted; a withdrawn one returns the visit to diagnosis; a phone 'yes' recorded by staff closes the quote", async () => {
    const { A, C, visit } = await world();
    await setDiagnosisNoVideoReason(A, visit.id, "Widać gołym okiem");
    const first = await sendQuote(A, visit.id, { type: "initial" });

    setClock(() => warsawTime("2027-02-09", "10:00"));
    await expect(decideQuote(C, first.id, { accept: true })).rejects.toMatchObject({ code: "quote_expired" });
    expect(await expireQuotes()).toBe(1);

    const second = await sendQuote(A, visit.id, { type: "initial" });
    expect(second.version).toBe(2);
    await withdrawQuote(A, second.id);
    expect((await visitRow(visit.id)).status).toBe("diagnosing");

    const third = await sendQuote(A, visit.id, { type: "initial" });
    await recordScopeApproval(A, visit.id, { method: "phone", note: "Zgoda telefoniczna" });
    const [q3] = await db.select().from(quotes).where(eq(quotes.id, third.id));
    expect(q3).toMatchObject({ status: "accepted", decision: { method: "phone", by: A.user.id } });
    expect((await visitRow(visit.id)).scopeApproval).toMatchObject({ method: "phone", quoteId: third.id });

    // Staff can also record a decision on an additional quote.
    await changeStatus(A, visit.id, "in_progress");
    await addItem(A, visit.id, { name: "Pióra wycieraczek", kind: "replaced", partsNetGrosze: 8000, extraApproval: { method: "quote" } });
    const extra = await sendQuote(A, visit.id, { type: "additional", reason: "Smugi na szybie" });
    await recordQuoteDecision(A, extra.id, { accept: true, method: "in_person", note: "Przy odbiorze kluczyków" });
    const items = await db.select().from(serviceItems).where(eq(serviceItems.visitId, visit.id));
    expect(items.find((i) => i.name === "Pióra wycieraczek")).toMatchObject({ approvalStatus: "approved", extraApproval: { method: "in_person", quoteId: extra.id } });
  });

  it("staff without costs.view see the quote's lines and history, never its amounts (spec §2)", async () => {
    const { A, visit } = await world();
    const assistant = actorFor(await createStaff({ email: "asystent@t.test", capabilities: NO_COSTS_CAPABILITIES, firstName: "Asystent" }));
    const preview = await quotesForStaff(assistant, visit.id);
    expect(preview.canSeeCosts).toBe(false);
    expect(preview.next.initial.lines.map((l) => l.name)).toEqual(["Klocki i tarcze przód", "Olej silnikowy i filtr"]);
    expect(preview.next.initial.totals).toBeNull();
    expect(preview.next.initial.lines.every((l) => l.grossGrosze === 0 && l.labourNetGrosze === 0 && l.partsNetGrosze === 0)).toBe(true);

    await setDiagnosisNoVideoReason(A, visit.id, "Widać gołym okiem");
    await sendQuote(A, visit.id, { type: "initial" });
    const sent = await quotesForStaff(assistant, visit.id);
    expect(sent.quotes).toHaveLength(1);
    expect(sent.quotes[0]).toMatchObject({ status: "sent", grossGrosze: 0, netGrosze: 0 });
    expect(sent.quotes[0].lines.every((l) => l.grossGrosze === 0)).toBe(true);
    // With costs.view the amounts are there.
    const full = await quotesForStaff(A, visit.id);
    expect(full.canSeeCosts).toBe(true);
    expect(full.quotes[0].grossGrosze).toBe(Math.round(120000 * 1.23) + Math.round(35000 * 1.23));
  });

  it("cancelling a visit withdraws its waiting quotes: the customer can't accept work on a cancelled visit", async () => {
    const { A, C, visit } = await world();
    await setDiagnosisNoVideoReason(A, visit.id, "Widać gołym okiem");
    const quote = await sendQuote(A, visit.id, { type: "initial" });
    expect((await staffCounts(A)).awaitingDecision).toBe(1);

    await changeStatus(A, visit.id, "cancelled", { comment: "Klient zabrał auto" });
    expect((await db.select().from(quotes).where(eq(quotes.id, quote.id)))[0].status).toBe("withdrawn");
    await expect(decideQuote(C, quote.id, { accept: true })).rejects.toMatchObject({ code: "quote_not_open" });
    expect((await visitRow(visit.id)).scopeApproval).toBeNull();
    expect((await staffCounts(A)).awaitingDecision).toBe(0);
    const view = await customerVisitPage(C, visit.vehicleId, visit.id);
    expect(view.quoteWaiting).toBe(false);
    expect(view.quotes.some((q) => q.status === "sent")).toBe(false);
  });

  it("a quote still marked waiting on a closed visit (left from before) can't be decided or shown as open", async () => {
    const { A, C, visit } = await world();
    await setDiagnosisNoVideoReason(A, visit.id, "Widać gołym okiem");
    const quote = await sendQuote(A, visit.id, { type: "initial" });
    // As the data could look if a visit was cancelled before quotes were withdrawn with it.
    await db.update(visits).set({ status: "cancelled", lockedAt: new Date() }).where(eq(visits.id, visit.id));
    await expect(recordQuoteDecision(A, quote.id, { accept: true, method: "phone" })).rejects.toMatchObject({ code: "quote_not_open" });
    await expect(decideQuote(C, quote.id, { accept: false })).rejects.toMatchObject({ code: "quote_not_open" });
    expect(await db.select().from(customerRequests).where(eq(customerRequests.type, "quote"))).toHaveLength(0);
    const view = await customerVisitPage(C, visit.vehicleId, visit.id);
    expect(view.quoteWaiting).toBe(false);
    expect(view.quotes).toHaveLength(0);
  });

  it("R3 and R7 hold for a quote sent after a stop in 'Wstrzymane'", async () => {
    const { A, visit } = await world();
    // Diagnosed, parked, then quoted: still needs the video or a reason.
    await changeStatus(A, visit.id, "on_hold");
    await expect(sendQuote(A, visit.id, { type: "initial" })).rejects.toMatchObject({ code: "rule_r3_diagnosis_video" });
    await setDiagnosisNoVideoReason(A, visit.id, "Widać gołym okiem");
    expect((await sendQuote(A, visit.id, { type: "initial" })).status).toBe("sent");
  });
});
