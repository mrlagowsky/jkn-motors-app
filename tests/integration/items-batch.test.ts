import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { warsawDay, warsawTime } from "@/lib/calendar";
import { ASSISTANT_CAPABILITIES, DEFAULT_EMPLOYEE_CAPABILITIES } from "@/server/authz/capabilities";
import { setClock } from "@/server/clock";
import { createCustomerWithVehicle } from "@/server/customers/service";
import { closeDb, db } from "@/server/db/client";
import { auditLog, reminders, serviceItems, vehicleServiceIntervals, visits } from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import { sendQuote } from "@/server/quotes/service";
import { getSettings } from "@/server/settings/service";
import { addBackfillEntry, addItem, addItems, deleteItem, MAX_LINES, updateItem, type ItemLineInput } from "@/server/visits/items";
import {
  changeStatus,
  checkIn,
  closeBackfill,
  handOver,
  recordQualityCheck,
  recordScopeApproval,
  setDiagnosisNoVideoReason,
} from "@/server/visits/service";
import { actorFor, createStaff, resetDb, seedCatalog } from "../helpers/db";

/**
 * Several pozycje at once (owner feedback 26.11.2026, main priority): one
 * service_item per line, one transaction, one R2 choice per batch, the
 * historic entry on one screen, per-car intervals, idempotent re-sends.
 */

let action: Awaited<ReturnType<typeof seedCatalog>>;

async function world() {
  setClock(() => warsawTime("2026-11-26", "10:00"));
  action = await seedCatalog();
  const admin = await createStaff({ email: "kuba@t.test", role: "admin", firstName: "Kuba" });
  const mechanic = await createStaff({ email: "krzysztof@t.test", capabilities: DEFAULT_EMPLOYEE_CAPABILITIES, firstName: "Krzysztof" });
  const assistant = await createStaff({ email: "asystent@t.test", capabilities: ASSISTANT_CAPABILITIES, firstName: "Ola" });
  const created = await createCustomerWithVehicle(actorFor(admin), {
    customer: { firstName: "Marcin", lastName: "Kowalski", phone: "600100200", email: "marcin@t.test" },
    vehicle: { make: "Porsche", model: "911", origin: "eu", plate: "WX 12345", mileage: { value: 60000, unit: "km" } },
    consents: null,
  });
  return { admin, mechanic, assistant, A: actorFor(mechanic), K: actorFor(admin), vehicleId: created.vehicleId! };
}

const line = (name: string, extra: Partial<ItemLineInput> = {}): ItemLineInput => {
  const a = action(name);
  return { serviceActionId: a.id, name: a.namePl, kind: a.defaultKind, ...extra };
};
const itemsOf = (visitId: string) => db.select().from(serviceItems).where(eq(serviceItems.visitId, visitId)).orderBy(asc(serviceItems.sortOrder));

async function inProgress(w: Awaited<ReturnType<typeof world>>) {
  const { intake } = await getSettings("checklists");
  const visit = await checkIn(w.A, w.vehicleId, { mileage: { value: 61000, unit: "km" }, intakeChecked: intake });
  await recordScopeApproval(w.A, visit.id, { method: "phone" });
  await changeStatus(w.A, visit.id, "in_progress");
  return visit;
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

describe("historic entry on one screen", () => {
  it("creates the entry and its pozycje together: the entry's date, per-car intervals, reminders, one audit row each", async () => {
    const w = await world();
    // This car changes oil every 10 000 km / 6 months (F7).
    await db.insert(vehicleServiceIntervals).values({ vehicleId: w.vehicleId, serviceActionId: action("Olej silnikowy i filtr").id, intervalKm: 10000, intervalMonths: 6, createdBy: w.admin.id });
    const batchId = crypto.randomUUID();
    const { visitId, items } = await addBackfillEntry(w.A, w.vehicleId, {
      date: "2024-05-10",
      externalWorkshopName: "ASO Warszawa",
      mileage: { value: 50000, unit: "km" },
      items: {
        batchId,
        lines: [line("Płyn hamulcowy"), line("Olej silnikowy i filtr"), line("Filtr powietrza"), { name: "Wymiana wycieraczek", kind: "replaced" }],
      },
    });
    const [visit] = await db.select().from(visits).where(eq(visits.id, visitId));
    expect(visit).toMatchObject({ isBackfill: true, number: null, status: "delivered", externalWorkshopName: "ASO Warszawa", mileageInKm: 50000 });
    expect(items.map((i) => i.name)).toEqual(["Płyn hamulcowy", "Olej silnikowy i filtr", "Filtr powietrza", "Wymiana wycieraczek"]);
    const saved = await itemsOf(visitId);
    expect(saved.map((i) => i.sortOrder)).toEqual([0, 1, 2, 3]);
    // F5: all on the entry's day; unknown performer, never the person typing.
    expect(saved.every((i) => warsawDay(i.performedAt!) === "2024-05-10" && i.performedBy === null)).toBe(true);
    expect(saved.map((i) => [i.nextDueDate, i.nextDueKm])).toEqual([
      ["2026-05-10", null],
      ["2024-11-10", 60000], // the car's own interval
      ["2026-05-10", 80000],
      [null, null],
    ]);
    expect(saved.every((i) => i.approvalStatus === "approved" && i.extraApproval === null && i.batchId === batchId)).toBe(true);
    const itemReminders = await db.select().from(reminders).where(eq(reminders.sourceType, "item"));
    expect(itemReminders.map((r) => r.sourceId).sort()).toEqual(saved.slice(0, 3).map((i) => i.id).sort());
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.entity, "service_item"), eq(auditLog.action, "create")));
    expect(audits).toHaveLength(4);
    expect(audits.every((a) => (a.after as { batchId: string; batchSize: number }).batchId === batchId && (a.after as { batchSize: number }).batchSize === 4 && a.reason === null)).toBe(true);
  });

  it("an entry may have no pozycje yet; adding them later takes the entry's date even when a date is sent", async () => {
    const w = await world();
    const { visitId, items } = await addBackfillEntry(w.A, w.vehicleId, { date: "2023-03-01" });
    expect(items).toEqual([]);
    await addItems(w.A, visitId, { shared: { performedAt: "2026-01-01" }, lines: [line("Filtr kabinowy")] });
    const [item] = await itemsOf(visitId);
    expect(warsawDay(item.performedAt!)).toBe("2023-03-01");
    expect(item.nextDueDate).toBe("2024-03-01");
  });

  it("one invalid line saves neither the entry nor its pozycje; field issues name the line", async () => {
    const w = await world();
    await expect(
      addBackfillEntry(w.A, w.vehicleId, { date: "2024-05-10", items: { lines: [line("Płyn hamulcowy"), { name: " ", kind: "other" }] } }),
    ).rejects.toMatchObject({ code: "validation", details: { issues: [{ field: "lines.1.name", code: "required" }] } });
    // A bad date and a bad line are reported together.
    await expect(addBackfillEntry(w.A, w.vehicleId, { date: "2099-01-01", items: { lines: [{ name: "", kind: "other" }] } })).rejects.toMatchObject({
      details: { issues: [{ field: "backfillDate" }, { field: "lines.0.name" }] },
    });
    // Found only inside the transaction (an archived/removed action): the entry rolls back too.
    await expect(
      addBackfillEntry(w.A, w.vehicleId, { date: "2024-05-10", items: { lines: [line("Płyn hamulcowy"), { serviceActionId: crypto.randomUUID(), name: "X", kind: "other" }] } }),
    ).rejects.toMatchObject({ details: { issues: [{ field: "lines.1.serviceActionId", code: "invalid" }] } });
    expect(await db.select().from(visits)).toEqual([]);
    expect(await db.select().from(serviceItems)).toEqual([]);
  });

  it("sending the same form twice returns the entry already saved", async () => {
    const w = await world();
    const input = { date: "2024-05-10", items: { batchId: crypto.randomUUID(), lines: [line("Płyn hamulcowy"), line("Filtr kabinowy")] } };
    const first = await addBackfillEntry(w.A, w.vehicleId, input);
    const again = await addBackfillEntry(w.A, w.vehicleId, input);
    expect(again.visitId).toBe(first.visitId);
    expect(again.items.map((i) => i.id)).toEqual(first.items.map((i) => i.id));
    expect(await db.select().from(visits)).toHaveLength(1);
    expect(await db.select().from(serviceItems)).toHaveLength(2);
  });

  it("the same form sent again with a change (a line, the date, the mileage) is refused, never half-saved", async () => {
    const w = await world();
    const batchId = crypto.randomUUID();
    const lines = [line("Płyn hamulcowy"), { name: "Wymiana wycieraczek", kind: "replaced" as const }];
    const input = { date: "2024-05-10", externalWorkshopName: "ASO Warszawa", mileage: { value: 50000, unit: "km" as const }, items: { batchId, lines } };
    const first = await addBackfillEntry(w.A, w.vehicleId, input);
    const refused = { code: "batch_already_saved", details: { savedCount: 2 } };
    // A line added after the lost response.
    await expect(addBackfillEntry(w.A, w.vehicleId, { ...input, items: { batchId, lines: [...lines, line("Filtr kabinowy")] } })).rejects.toMatchObject(refused);
    // A line changed (another catalogue action, a renamed own line).
    await expect(addBackfillEntry(w.A, w.vehicleId, { ...input, items: { batchId, lines: [line("Filtr kabinowy"), lines[1]] } })).rejects.toMatchObject(refused);
    await expect(addBackfillEntry(w.A, w.vehicleId, { ...input, items: { batchId, lines: [lines[0], { ...lines[1], name: "Wycieraczki Bosch" }] } })).rejects.toMatchObject(refused);
    // The entry itself changed.
    await expect(addBackfillEntry(w.A, w.vehicleId, { ...input, date: "2024-05-11" })).rejects.toMatchObject(refused);
    await expect(addBackfillEntry(w.A, w.vehicleId, { ...input, mileage: { value: 51000, unit: "km" } })).rejects.toMatchObject(refused);
    await expect(addBackfillEntry(w.A, w.vehicleId, { ...input, mileage: null })).rejects.toMatchObject(refused);
    await expect(addBackfillEntry(w.A, w.vehicleId, { ...input, externalWorkshopName: "Inny warsztat" })).rejects.toMatchObject(refused);
    expect(await db.select().from(visits)).toHaveLength(1);
    expect(await db.select().from(serviceItems)).toHaveLength(2);
    // A plain retry (blank-padded workshop name, same lines) still returns the saved entry.
    const again = await addBackfillEntry(w.A, w.vehicleId, { ...input, externalWorkshopName: " ASO Warszawa " });
    expect(again.visitId).toBe(first.visitId);
    expect(again.items.map((i) => i.id)).toEqual(first.items.map((i) => i.id));
  });

  it("asks no reason, R2 or R5 on a historic entry, open or closed", async () => {
    const w = await world();
    const { visitId } = await addBackfillEntry(w.A, w.vehicleId, { date: "2024-05-10", items: { lines: [line("Kontrola hamulców (klocki, tarcze)")] } });
    await closeBackfill(w.A, visitId);
    // A mechanic without records.edit_closed can't touch a closed entry...
    await expect(addItems(w.A, visitId, { lines: [line("Filtr kabinowy")] })).rejects.toMatchObject({ code: "visit_locked" });
    // ...the admin adds, edits and deletes without a reason (owner decision 26.11.2026); the audit keeps it all.
    const [added] = await addItems(w.K, visitId, { lines: [line("Filtr kabinowy")] });
    await updateItem(w.K, added.id, { name: "Filtr kabinowy (węglowy)", kind: "replaced" });
    await deleteItem(w.K, added.id);
    const log = await db.select().from(auditLog).where(eq(auditLog.entityId, added.id));
    expect(log.map((l) => l.action).sort()).toEqual(["create", "delete", "update"]);
  });
});

describe("several pozycje on a zlecenie", () => {
  it("after the scope approval: one R2 choice for the whole batch; nothing saved without it", async () => {
    const w = await world();
    const visit = await inProgress(w);
    const lines = [line("Filtr kabinowy"), line("Filtr powietrza"), { name: "Wymiana wycieraczek", kind: "replaced" as const }];
    await expect(addItems(w.A, visit.id, { lines })).rejects.toMatchObject({ code: "rule_r2_extra_approval", details: { issues: [{ field: "extraMethod" }] } });
    expect(await itemsOf(visit.id)).toEqual([]);

    const inScope = await addItems(w.A, visit.id, { shared: { extraApproval: { method: "in_scope" } }, lines });
    expect(inScope).toHaveLength(3);
    const approval = inScope[0].extraApproval;
    expect(approval).toMatchObject({ method: "in_scope", employeeId: w.mechanic.id });
    expect(inScope.every((i) => i.approvalStatus === "approved" && JSON.stringify(i.extraApproval) === JSON.stringify(approval))).toBe(true);
    // After R1, work recorded now is done now, by whoever records it.
    expect(inScope.every((i) => i.performedBy === w.mechanic.id && warsawDay(i.performedAt!) === "2026-11-26")).toBe(true);
    expect(inScope.map((i) => i.nextDueKm)).toEqual([null, 61000 + 30000, null]);

    // "Wycena dodatkowa": all wait for the customer, visible to them.
    const quoted = await addItems(w.A, visit.id, { shared: { extraApproval: { method: "quote" } }, lines: [line("Świece zapłonowe", { visibleToCustomer: false }), line("Płyn chłodniczy")] });
    expect(quoted.every((i) => i.approvalStatus === "pending" && i.visibleToCustomer)).toBe(true);
    expect((await itemsOf(visit.id)).map((i) => i.sortOrder)).toEqual([0, 1, 2, 3, 4]);
  });

  it("validates every line first: nothing saved, issues keyed by line", async () => {
    const w = await world();
    const visit = await checkIn(w.A, w.vehicleId, { mileage: { value: 61000, unit: "km" } });
    await expect(
      addItems(w.A, visit.id, {
        lines: [
          line("Filtr kabinowy"),
          { name: "Klocki", kind: "replaced", parts: [{ name: "Klocki ATE", qty: 0 }] },
          { name: "Robota", kind: "other", labourNetGrosze: -100 },
          line("Filtr powietrza", { nextDueDate: "10.05.2025" }),
        ],
      }),
    ).rejects.toMatchObject({
      code: "validation",
      details: {
        issues: [
          { field: "lines.1.parts", code: "invalid_qty" },
          { field: "lines.2.labourNetGrosze", code: "invalid_amount" },
          { field: "lines.3.nextDueDate", code: "invalid_date" },
        ],
      },
    });
    await expect(addItems(w.A, visit.id, { lines: [line("Filtr kabinowy"), { serviceActionId: "nie-ma", name: "X", kind: "other" }] })).rejects.toMatchObject({
      details: { issues: [{ field: "lines.1.serviceActionId", code: "invalid" }] },
    });
    expect(await itemsOf(visit.id)).toEqual([]);
  });

  it("1 to 30 lines, each catalogue action once", async () => {
    const w = await world();
    const visit = await checkIn(w.A, w.vehicleId, { mileage: { value: 61000, unit: "km" } });
    await expect(addItems(w.A, visit.id, { lines: [] })).rejects.toMatchObject({ code: "lines_required" });
    const many = Array.from({ length: MAX_LINES + 1 }, (_, i) => ({ name: `Pozycja ${i + 1}`, kind: "other" as const }));
    await expect(addItems(w.A, visit.id, { lines: many })).rejects.toMatchObject({ code: "too_many_lines" });
    await expect(addItems(w.A, visit.id, { lines: [line("Filtr kabinowy"), line("Płyn hamulcowy"), line("Filtr kabinowy")] })).rejects.toMatchObject({
      code: "duplicate_line",
      details: { issues: [{ field: "lines.2.serviceActionId", code: "duplicate_line" }] },
    });
    // Two own pozycje with the same name are fine (no catalogue action).
    expect(await addItems(w.A, visit.id, { lines: many.slice(0, MAX_LINES) })).toHaveLength(MAX_LINES);
  });

  it("explicit next due wins (null clears); without costs.edit the money is ignored on every line", async () => {
    const w = await world();
    const visit = await checkIn(w.A, w.vehicleId, { mileage: { value: 61000, unit: "km" } });
    const [a, b] = await addItems(w.K, visit.id, {
      shared: { vatRate: 8 },
      lines: [line("Filtr powietrza", { nextDueDate: null, nextDueKm: 100000, labourNetGrosze: 10000 }), line("Filtr kabinowy", { partsNetGrosze: 5000 })],
    });
    expect([a.nextDueDate, a.nextDueKm, a.grossGrosze, a.vatRate]).toEqual([null, 100000, 10800, 8]);
    expect(b.nextDueDate).toBe("2027-11-26");
    const byAssistant = await addItems(actorFor(w.assistant), visit.id, {
      lines: [line("Świece zapłonowe", { labourNetGrosze: 99999 }), { name: "Mycie", kind: "cleaned_protected", partsNetGrosze: 5000 }],
    });
    expect(byAssistant.every((i) => i.labourNetGrosze === 0 && i.partsNetGrosze === 0 && i.grossGrosze === 0)).toBe(true);
  });

  it("an open initial quote freezes the pozycje; a cancelled zlecenie takes none", async () => {
    const w = await world();
    const { intake } = await getSettings("checklists");
    const visit = await checkIn(w.A, w.vehicleId, { mileage: { value: 61000, unit: "km" }, intakeChecked: intake });
    await changeStatus(w.A, visit.id, "diagnosing");
    await addItem(w.A, visit.id, { name: "Klocki", kind: "replaced", labourNetGrosze: 30000 });
    await setDiagnosisNoVideoReason(w.A, visit.id, "Widać na zdjęciach");
    await sendQuote(w.A, visit.id, { type: "initial" });
    await expect(addItems(w.A, visit.id, { lines: [line("Filtr kabinowy")] })).rejects.toMatchObject({ code: "quote_open_locked" });

    const other = await world2(w);
    await changeStatus(w.A, other.id, "cancelled");
    await expect(addItems(w.K, other.id, { lines: [line("Filtr kabinowy")] })).rejects.toMatchObject({ code: "invalid_state" });
  });

  it("a handed-over zlecenie: adding needs no reason; editing or deleting existing work still does", async () => {
    const w = await world();
    const visit = await inProgress(w);
    const [oil] = await addItems(w.A, visit.id, { shared: { extraApproval: { method: "in_scope" } }, lines: [line("Olej silnikowy i filtr")] });
    await changeStatus(w.A, visit.id, "quality_check");
    await recordQualityCheck(w.A, visit.id, { checked: (await getSettings("checklists")).quality });
    await handOver(w.A, visit.id, { mileageOut: { value: 61010, unit: "km" }, partsShown: true });

    // A mechanic without records.edit_closed: locked.
    await expect(addItems(w.A, visit.id, { shared: { extraApproval: { method: "in_scope" } }, lines: [line("Filtr kabinowy")] })).rejects.toMatchObject({ code: "visit_locked" });
    // The admin adds a forgotten pozycja: no reason, R2 still once ("W ramach zatwierdzonego zakresu").
    const [late] = await addItems(w.K, visit.id, { shared: { extraApproval: { method: "in_scope" } }, lines: [line("Filtr kabinowy")] });
    const [created] = await db.select().from(auditLog).where(and(eq(auditLog.entityId, late.id), eq(auditLog.action, "create")));
    expect(created.reason).toBeNull();
    // Changing what the customer already has in the summary: a reason.
    await expect(updateItem(w.K, oil.id, { name: "Olej 5W-30", kind: "replaced" })).rejects.toMatchObject({ code: "reason_required" });
    await expect(deleteItem(w.K, late.id)).rejects.toMatchObject({ code: "reason_required" });
    await deleteItem(w.K, late.id, "Dodane do złego zlecenia");
    const [deleted] = await db.select().from(auditLog).where(and(eq(auditLog.entityId, late.id), eq(auditLog.action, "delete")));
    expect(deleted.reason).toBe("Dodane do złego zlecenia");
  });

  it("sending the same batch twice (a retry after a timeout) saves it once", async () => {
    const w = await world();
    const visit = await checkIn(w.A, w.vehicleId, { mileage: { value: 61000, unit: "km" } });
    const input = { batchId: crypto.randomUUID(), lines: [line("Filtr kabinowy"), line("Filtr powietrza")] };
    const first = await addItems(w.A, visit.id, input);
    const again = await addItems(w.A, visit.id, input);
    expect(again.map((i) => i.id)).toEqual(first.map((i) => i.id));
    expect(await itemsOf(visit.id)).toHaveLength(2);
    // Another form instance is another batch.
    await addItems(w.A, visit.id, { batchId: crypto.randomUUID(), lines: [line("Świece zapłonowe")] });
    expect(await itemsOf(visit.id)).toHaveLength(3);
  });

  it("the same batch sent again with other lines is refused instead of silently dropping the change", async () => {
    const w = await world();
    const visit = await checkIn(w.A, w.vehicleId, { mileage: { value: 61000, unit: "km" } });
    const batchId = crypto.randomUUID();
    const lines = [line("Filtr kabinowy"), { name: "Mycie silnika", kind: "cleaned_protected" as const }];
    const first = await addItems(w.A, visit.id, { batchId, lines });
    const refused = { code: "batch_already_saved", details: { savedCount: 2 } };
    // Saved, the response was lost, then a line was added / changed / removed / reordered.
    await expect(addItems(w.A, visit.id, { batchId, lines: [...lines, line("Filtr powietrza")] })).rejects.toMatchObject(refused);
    await expect(addItems(w.A, visit.id, { batchId, lines: [line("Filtr powietrza"), lines[1]] })).rejects.toMatchObject(refused);
    await expect(addItems(w.A, visit.id, { batchId, lines: [lines[0], { ...lines[1], name: "Mycie podwozia" }] })).rejects.toMatchObject(refused);
    await expect(addItems(w.A, visit.id, { batchId, lines: [lines[0]] })).rejects.toMatchObject(refused);
    await expect(addItems(w.A, visit.id, { batchId, lines: [lines[1], lines[0]] })).rejects.toMatchObject(refused);
    expect((await itemsOf(visit.id)).map((i) => i.id)).toEqual(first.map((i) => i.id));
    // The same lines (names trimmed as on save) are a plain retry.
    const again = await addItems(w.A, visit.id, { batchId, lines: [lines[0], { ...lines[1], name: "  Mycie silnika " }] });
    expect(again.map((i) => i.id)).toEqual(first.map((i) => i.id));
  });
});

/** A second car's open zlecenie (the first car has one already). */
async function world2(w: Awaited<ReturnType<typeof world>>) {
  const created = await createCustomerWithVehicle(w.K, {
    customer: { firstName: "Ola", lastName: "Nowak", phone: "600100300" },
    vehicle: { make: "Mazda", model: "MX-5", origin: "eu", plate: "WX 54321" },
    consents: null,
  });
  return checkIn(w.A, created.vehicleId!, { mileage: { value: 10000, unit: "km" } });
}
