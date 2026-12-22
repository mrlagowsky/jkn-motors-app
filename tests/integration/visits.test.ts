import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { warsawTime } from "@/lib/calendar";
import { setClock } from "@/server/clock";
import { createCustomerWithVehicle } from "@/server/customers/service";
import { closeDb, db } from "@/server/db/client";
import { auditLog, mediaAssets, outboundMessages, reminders, vehicles, visitCounters, visits } from "@/server/db/schema";
import { getVehicleForStaff } from "@/server/vehicles/service";
import { stopProducer } from "@/server/jobs/boss";
import { deleteMedia, updateMedia } from "@/server/media/service";
import { addItem, updateItem, addRecommendation } from "@/server/visits/items";
import { getVisitForStaff } from "@/server/visits/queries";
import {
  changeStatus,
  checkIn,
  closeBackfill,
  handOver,
  overrideQualityCheck,
  parseApproval,
  recordQualityCheck,
  recordScopeApproval,
  setDiagnosisNoVideoReason,
  setIntakeChecklist,
  setIntakeProtocol,
} from "@/server/visits/service";
import { postProgressUpdate } from "@/server/visits/updates";
import { DEFAULT_EMPLOYEE_CAPABILITIES } from "@/server/authz/capabilities";
import { auditContext } from "@/server/authz/actor";
import { getSettings, updateSettings } from "@/server/settings/service";
import { actorFor, createStaff, dbErrorOf, resetDb, seedCatalog, useSimpleFlow } from "../helpers/db";

const INTAKE = ["Pokrowce na fotele", "Folia na kierownicę", "Dywaniki ochronne"];
const QUALITY = [
  "Momenty dokręcenia sprawdzone (koła, zawieszenie, hamulce)",
  "Brak wycieków płynów",
  "Poziomy płynów uzupełnione",
  "Brak kontrolek błędów na desce",
  "Jazda próbna wykonana",
  // 1.2.0 (owner 15.12.2026): old parts as agreed at check-in, not shown at pickup.
  "Stare części zgodnie z protokołem przyjęcia",
  "Auto czyste, zabezpieczenia zdjęte",
];

let action: Awaited<ReturnType<typeof seedCatalog>>;

async function setup() {
  action = await seedCatalog();
  const admin = await createStaff({ email: "kuba@t.test", role: "admin", firstName: "Kuba" });
  const mechanic = await createStaff({ email: "krzysztof@t.test", capabilities: DEFAULT_EMPLOYEE_CAPABILITIES, firstName: "Krzysztof" });
  const checker = await createStaff({ email: "bartek@t.test", capabilities: DEFAULT_EMPLOYEE_CAPABILITIES, firstName: "Bartek" });
  const assistant = await createStaff({ email: "asystent@t.test", capabilities: ["customers.create"], firstName: "Asystent" });
  const created = await createCustomerWithVehicle(actorFor(admin), {
    customer: { firstName: "Marcin", lastName: "Kowalski", phone: "600100200", email: "marcin@t.test" },
    vehicle: { make: "Porsche", model: "911", origin: "eu", plate: "WX 12345", mileage: { value: 60000, unit: "km" } },
    consents: null,
  });
  return { admin, mechanic, checker, assistant, customerId: created.userId, vehicleId: created.vehicleId! };
}

beforeEach(async () => {
  setClock(null);
  await resetDb();
});
afterAll(async () => {
  await stopProducer();
  await closeDb();
});

describe("visit and rules (build spec §15 scenario 2)", () => {
  it("enforces R7, R3, R1, R5, R2, R4, R6 in order and locks the closed visit", async () => {
    const s = await setup();
    const A = actorFor(s.mechanic);
    const B = actorFor(s.checker);

    // Check-in needs mileage.
    await expect(checkIn(A, s.vehicleId, {})).rejects.toMatchObject({ code: "mileage_required" });
    const visit = await checkIn(A, s.vehicleId, { mileage: { value: 60500, unit: "km" }, customerRequest: "Stuki z przodu" });
    expect(visit.number).toMatch(/^1\/\d{4}$/);
    expect(visit.status).toBe("checked_in");
    // checked_in notifies the customer by default (spec §4).
    const [checkinMsg] = await db.select().from(outboundMessages).where(eq(outboundMessages.templateKey, "visit_checked_in"));
    expect(checkinMsg?.to).toBe("marcin@t.test");
    expect(checkinMsg?.bodyRendered).toContain("/s/");
    // Only one active visit per car.
    await expect(checkIn(A, s.vehicleId, { mileage: { value: 60500, unit: "km" } })).rejects.toMatchObject({ code: "invalid_state" });

    // R7: protection checklist before leaving checked_in.
    await expect(changeStatus(A, visit.id, "diagnosing")).rejects.toMatchObject({ code: "rule_r7_protection" });
    await setIntakeChecklist(A, visit.id, INTAKE);
    await changeStatus(A, visit.id, "diagnosing");

    // R3: diagnosis closes with a video or a written reason.
    await expect(changeStatus(A, visit.id, "in_progress")).rejects.toMatchObject({ code: "rule_r3_diagnosis_video" });
    await setDiagnosisNoVideoReason(A, visit.id, "Usterka widoczna od razu, klient był przy diagnozie");
    // R1: scope approved before in_progress.
    await expect(changeStatus(A, visit.id, "in_progress")).rejects.toMatchObject({ code: "rule_r1_scope_approval" });
    // An item planned before approval is in scope.
    const oil = await addItem(A, visit.id, { serviceActionId: action("Olej silnikowy i filtr").id, name: "Olej silnikowy i filtr", kind: "replaced" });
    expect(oil.nextDueKm).toBe(60500 + 15000);
    expect(oil.nextDueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await recordScopeApproval(A, visit.id, { method: "phone" });
    await changeStatus(A, visit.id, "in_progress");

    // R2: work added after approval needs its own approval.
    const brakes = action("Kontrola hamulców (klocki, tarcze)");
    await expect(
      addItem(A, visit.id, { serviceActionId: brakes.id, name: brakes.namePl, kind: "inspected", torqueConfirmed: true }),
    ).rejects.toMatchObject({ code: "rule_r2_extra_approval" });
    // R5 (owner decision 26.11.2026): blocking only when the admin switches checklists.torqueRequired on.
    await updateSettings("checklists", { ...(await getSettings("checklists")), torqueRequired: true }, auditContext(actorFor(s.admin)));
    await expect(addItem(A, visit.id, { serviceActionId: brakes.id, name: brakes.namePl, kind: "inspected", extraApproval: { method: "sms" } })).rejects.toMatchObject({
      code: "rule_r5_torque",
      details: { issues: [{ field: "torqueConfirmed", code: "rule_r5_torque" }] },
    });
    await addItem(A, visit.id, {
      serviceActionId: brakes.id,
      name: brakes.namePl,
      kind: "inspected",
      torqueConfirmed: true,
      extraApproval: { method: "sms" },
    });
    // Part of the scope the customer already approved: the employee says so, on record (A-15).
    const wipers = await addItem(A, visit.id, { name: "Wymiana wycieraczek", kind: "replaced", extraApproval: { method: "in_scope", note: "W zakresie przeglądu" } });
    expect(wipers.extraApproval).toMatchObject({ method: "in_scope", employeeId: s.mechanic.id, note: "W zakresie przeglądu" });
    // ...but never as the customer's approval of the scope itself (R1).
    await expect(recordScopeApproval(A, visit.id, { method: "in_scope" })).rejects.toMatchObject({ code: "validation" });
    const itemReminders = await db.select().from(reminders).where(eq(reminders.sourceType, "item"));
    expect(itemReminders).toHaveLength(2);

    // ready only via the final quality check (R4), by an experienced person (owner, 02.11.2026).
    await changeStatus(A, visit.id, "quality_check");
    await expect(changeStatus(A, visit.id, "ready")).rejects.toMatchObject({ code: "transition_not_allowed" });
    await expect(recordQualityCheck(actorFor(s.assistant), visit.id, { checked: QUALITY })).rejects.toMatchObject({ code: "rule_r4_not_qualified" });
    // Incomplete checklist sends it back to the hall.
    expect(await recordQualityCheck(B, visit.id, { checked: QUALITY.slice(0, 3), comment: "Wyciek" })).toEqual({ passed: false });
    await changeStatus(A, visit.id, "quality_check");
    // The experienced mechanic may check his own work.
    expect(await recordQualityCheck(A, visit.id, { checked: QUALITY })).toEqual({ passed: true });
    const ready = await db.select().from(outboundMessages).where(eq(outboundMessages.templateKey, "visit_ready"));
    expect(ready.length).toBeGreaterThan(0);

    // R6: replaced parts shown (or a reason) at handover — only while the admin asks for it
    // (owner feedback 15.12.2026: off by default).
    await updateSettings("checklists", { ...(await getSettings("checklists")), partsShownRequired: true }, auditContext(actorFor(s.admin)));
    await expect(handOver(B, visit.id, { mileageOut: { value: 60510, unit: "km" }, partsShown: false })).rejects.toMatchObject({
      code: "rule_r6_parts_shown",
    });
    await expect(handOver(B, visit.id, { mileageOut: { value: 100, unit: "km" }, partsShown: true })).rejects.toMatchObject({
      code: "validation",
    });
    await handOver(B, visit.id, { mileageOut: { value: 60510, unit: "km" }, partsShown: true, summary: "Wymieniony olej, hamulce OK." });
    const [closed] = await db.select().from(visits).where(eq(visits.id, visit.id));
    expect(closed.status).toBe("delivered");
    expect(closed.lockedAt).not.toBeNull();
    const summary = await db.select().from(outboundMessages).where(eq(outboundMessages.templateKey, "visit_summary"));
    expect(summary).toHaveLength(1);

    // Closed visit: edits need records.edit_closed and a reason, kept in the audit log.
    const input = { name: "Olej silnikowy i filtr", kind: "replaced" as const, description: "Castrol 5W-30" };
    await expect(updateItem(A, oil.id, input)).rejects.toMatchObject({ code: "visit_locked" });
    const admin = actorFor(s.admin);
    await expect(updateItem(admin, oil.id, input)).rejects.toMatchObject({ code: "reason_required" });
    await updateItem(admin, oil.id, { ...input, editReason: "Uzupełnienie marki oleju" });
    const [edit] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, oil.id), eq(auditLog.action, "update")));
    expect(edit.reason).toBe("Uzupełnienie marki oleju");
    expect(edit.before).toBeTruthy();
  });

  it("an admin can override the quality check with a logged reason; an assistant can't do the check", async () => {
    const s = await setup();
    const A = actorFor(s.mechanic);
    const visit = await checkIn(A, s.vehicleId, { mileage: { value: 61000, unit: "km" }, intakeChecked: INTAKE });
    await recordScopeApproval(A, visit.id, { method: "in_person" });
    await changeStatus(A, visit.id, "in_progress");
    await changeStatus(A, visit.id, "quality_check");
    // The assistant isn't an experienced person (no "quality.check").
    await expect(recordQualityCheck(actorFor(s.assistant), visit.id, { checked: QUALITY })).rejects.toMatchObject({ code: "rule_r4_not_qualified" });
    await expect(overrideQualityCheck(actorFor(s.admin), visit.id, "")).rejects.toMatchObject({ code: "reason_required" });
    await overrideQualityCheck(actorFor(s.admin), visit.id, "Kontrolujący na urlopie, sprawdziłem osobiście");
    const [v] = await db.select().from(visits).where(eq(visits.id, visit.id));
    expect(v.status).toBe("ready");
    expect(v.qualityCheck?.overrideReason).toContain("urlopie");
  });

  it("order numbers N/YYYY: consecutive per Warsaw year at live check-in; historic entries get none (owner feedback 26.11.2026)", async () => {
    const s = await setup();
    const A = actorFor(s.mechanic);
    const second = await createCustomerWithVehicle(actorFor(s.admin), {
      customer: { firstName: "Ola", lastName: "Nowak", phone: "600100300" },
      vehicle: { make: "Mazda", model: "MX-5", origin: "eu", plate: "WX 54321" },
      consents: null,
    });
    const car2 = second.vehicleId!;
    const counter = async (year: number) => (await db.select().from(visitCounters).where(eq(visitCounters.year, year)))[0]?.last ?? 0;
    setClock(() => warsawTime("2026-06-01", "09:00"));

    const v1 = await checkIn(A, s.vehicleId, { mileage: { value: 60500, unit: "km" } });
    const v2 = await checkIn(A, car2, { mileage: { value: 10000, unit: "km" } });
    expect([v1.number, v2.number]).toEqual(["1/2026", "2/2026"]);

    // Historic entries (2025 or 2026): no number, the counter doesn't move.
    const past = await checkIn(A, s.vehicleId, { backfill: { date: "2025-03-01", externalWorkshopName: "Serwis X" } });
    const past2026 = await checkIn(A, s.vehicleId, { backfill: { date: "2026-02-01" } });
    expect([past.number, past2026.number]).toEqual([null, null]);
    expect(await counter(2025)).toBe(0);
    expect(await counter(2026)).toBe(2);
    const [audit] = await db.select().from(auditLog).where(and(eq(auditLog.entityId, past.id), eq(auditLog.action, "backfill")));
    expect(audit.after).toMatchObject({ number: null });

    // A cancelled order keeps its number; the next one is +1.
    await changeStatus(A, v1.id, "cancelled");
    expect((await db.select().from(visits).where(eq(visits.id, v1.id)))[0].number).toBe("1/2026");
    // A check-in that fails after taking a number leaves no gap.
    await expect(
      checkIn(A, s.vehicleId, { mileage: { value: 60600, unit: "km" }, assignedEmployeeIds: ["00000000-0000-0000-0000-000000000000"] }),
    ).rejects.toMatchObject({ code: "validation" });
    expect(await counter(2026)).toBe(2);
    const v3 = await checkIn(A, s.vehicleId, { mileage: { value: 60600, unit: "km" } });
    expect(v3.number).toBe("3/2026");

    // The year turns over at midnight Warsaw time (23:00 UTC in winter).
    await changeStatus(A, v2.id, "cancelled");
    await changeStatus(A, v3.id, "cancelled");
    setClock(() => new Date("2026-12-31T22:30:00Z"));
    const lastOf2026 = await checkIn(A, car2, { mileage: { value: 11000, unit: "km" } });
    expect(lastOf2026.number).toBe("4/2026");
    setClock(() => new Date("2026-12-31T23:30:00Z"));
    const firstOf2027 = await checkIn(A, s.vehicleId, { mileage: { value: 61000, unit: "km" } });
    expect(firstOf2027.number).toBe("1/2027");

    // The database refuses a workshop order without a number.
    const err = await dbErrorOf(db.insert(visits).values({ vehicleId: car2, customerId: second.userId, number: null, isBackfill: false }));
    expect(err).toMatch(/visits_number_present/);
  });

  it("a car without an owner can't be checked in, live or historic (vehicle_no_owner)", async () => {
    const s = await setup();
    const A = actorFor(s.mechanic);
    await db.update(vehicles).set({ currentOwnerId: null }).where(eq(vehicles.id, s.vehicleId));
    await expect(checkIn(A, s.vehicleId, { mileage: { value: 60500, unit: "km" } })).rejects.toMatchObject({ code: "vehicle_no_owner" });
    await expect(checkIn(A, s.vehicleId, { backfill: { date: "2025-03-01" } })).rejects.toMatchObject({ code: "vehicle_no_owner" });
    expect(await db.select().from(visitCounters)).toEqual([]);
    // Staff still open the car: the owner is null, not a 404.
    const page = await getVehicleForStaff(A, s.vehicleId);
    expect(page.owner).toBeNull();
    expect(page.vehicle.id).toBe(s.vehicleId);
  });

  it("past records: no rules for paper history, then they lock", async () => {
    const s = await setup();
    const A = actorFor(s.mechanic);
    const v = await checkIn(A, s.vehicleId, { backfill: { date: "2024-11-20", externalWorkshopName: "ASO Warszawa" } });
    expect(v.status).toBe("delivered");
    expect(v.externalWorkshopName).toBe("ASO Warszawa");
    await addItem(A, v.id, { name: "Rozrząd", kind: "replaced", nextDueKm: 150000 });
    await closeBackfill(A, v.id);
    await expect(addItem(A, v.id, { name: "X", kind: "other" })).rejects.toMatchObject({ code: "visit_locked" });
  });

  it("R5 (owner decision 26.11.2026): optional by default; when enforced, only on live zlecenia, never on a historic entry", async () => {
    const s = await setup();
    const A = actorFor(s.mechanic);
    const brakes = action("Kontrola hamulców (klocki, tarcze)");
    // New installs: brake fluid alone needs no torque wrench.
    expect(action("Płyn hamulcowy").requiresTorque).toBe(false);
    const v = await checkIn(A, s.vehicleId, { mileage: { value: 60500, unit: "km" } });
    const free = await addItem(A, v.id, { serviceActionId: brakes.id, name: brakes.namePl, kind: "inspected" });
    expect(free.torqueConfirmed).toBe(false);
    await updateItem(A, free.id, { name: brakes.namePl, kind: "inspected", description: "Klocki 60%" });
    const past = await checkIn(A, s.vehicleId, { backfill: { date: "2025-03-01" } });
    const old = await addItem(A, past.id, { serviceActionId: brakes.id, name: brakes.namePl, kind: "inspected" });

    await updateSettings("checklists", { ...(await getSettings("checklists")), torqueRequired: true }, auditContext(actorFor(s.admin)));
    await expect(addItem(A, v.id, { serviceActionId: brakes.id, name: brakes.namePl, kind: "repaired" })).rejects.toMatchObject({ code: "rule_r5_torque" });
    await expect(updateItem(A, free.id, { name: brakes.namePl, kind: "inspected" })).rejects.toMatchObject({ code: "rule_r5_torque" });
    await updateItem(A, free.id, { name: brakes.namePl, kind: "inspected", torqueConfirmed: true });
    // A paper card never asks for it, even while enforced.
    await updateItem(A, old.id, { name: brakes.namePl, kind: "inspected", description: "Z karty" });
    await addItem(A, past.id, { serviceActionId: action("Kontrola przed sezonem torowym").id, name: "Kontrola przed sezonem torowym", kind: "inspected" });
  });

  it("costs are hidden from staff without costs.view and only costs.edit can enter them", async () => {
    const s = await setup();
    const admin = actorFor(s.admin);
    const assistant = actorFor(s.assistant);
    const v = await checkIn(admin, s.vehicleId, { mileage: { value: 62000, unit: "km" } });
    await addItem(admin, v.id, { name: "Diagnostyka", kind: "inspected", labourNetGrosze: 20000, partsNetGrosze: 0, vatRate: 23 });
    const ignored = await addItem(assistant, v.id, { name: "Mycie", kind: "cleaned_protected", labourNetGrosze: 99999 });
    expect(ignored.labourNetGrosze).toBe(0);
    const asAdmin = await getVisitForStaff(admin, v.id);
    expect(asAdmin.totals?.gross).toBe(24600);
    const asAssistant = await getVisitForStaff(assistant, v.id);
    expect(asAssistant.totals).toBeNull();
    expect(asAssistant.items.every((i) => i.grossGrosze === 0)).toBe(true);
  });

  it("an item linked to a recommendation schedules it while proposed and marks it done once the scope is approved", async () => {
    const s = await setup();
    const A = actorFor(s.mechanic);
    const rec = await addRecommendation(A, s.vehicleId, null, { title: "Klocki hamulcowe, oś przednia", severity: "soon", dueKm: 70000 });
    const v = await checkIn(A, s.vehicleId, { mileage: { value: 63000, unit: "km" } });
    await addItem(A, v.id, { name: "Klocki", kind: "replaced", resolvesRecommendationId: rec.id });
    const proposed = await getVisitForStaff(actorFor(s.admin), v.id);
    expect(proposed.recommendations.find((r) => r.id === rec.id)?.status).toBe("scheduled");
    await recordScopeApproval(A, v.id, { method: "phone" });
    const staffView = await getVisitForStaff(actorFor(s.admin), v.id);
    expect(staffView.recommendations.find((r) => r.id === rec.id)?.status).toBe("done");
  });
});

describe("the simple process (owner feedback 15.12.2026, the default since 1.2.0)", () => {
  it("no diagnosis or quality check; the intake protocol is kept; 'ready' also by SMS; no R6 at handover", async () => {
    await useSimpleFlow();
    const s = await setup();
    const A = actorFor(s.mechanic);
    const visit = await checkIn(A, s.vehicleId, {
      mileage: { value: 60500, unit: "km" },
      intakeChecked: INTAKE,
      protocol: { testDrive: "yes", wash: "no", oldParts: "leave_in_car", dirty: true, notes: "Klient prosi o telefon przed jazdą" },
    });
    const [saved] = await db.select().from(visits).where(eq(visits.id, visit.id));
    expect(saved.intakeProtocol).toMatchObject({ testDrive: true, wash: false, oldParts: "leave_in_car", dirty: true, by: s.mechanic.id });

    // "Diagnoza w toku" is not offered; the car goes to the repair once the customer agreed (R1).
    await expect(changeStatus(A, visit.id, "diagnosing")).rejects.toMatchObject({ code: "transition_not_allowed" });
    await addItem(A, visit.id, { serviceActionId: action("Olej silnikowy i filtr").id, name: "Olej silnikowy i filtr", kind: "replaced" });
    await expect(changeStatus(A, visit.id, "in_progress")).rejects.toMatchObject({ code: "rule_r1_scope_approval" });
    await recordScopeApproval(A, visit.id, { method: "phone" });
    await changeStatus(A, visit.id, "in_progress");

    // No "Kontrola jakości": the repair is finished straight to "ready", and the customer hears it by e-mail and SMS.
    await expect(changeStatus(A, visit.id, "quality_check")).rejects.toMatchObject({ code: "transition_not_allowed" });
    await changeStatus(A, visit.id, "ready");
    const ready = await db.select().from(outboundMessages).where(eq(outboundMessages.templateKey, "visit_ready"));
    expect(ready.map((m) => m.channel).sort()).toEqual(["email", "sms"]);
    expect(ready.every((m) => !m.bodyRendered.includes("wymienione części"))).toBe(true);

    // R6 is off: a replaced part needs no "shown to the customer" at handover.
    await handOver(actorFor(s.checker), visit.id, { mileageOut: { value: 60510, unit: "km" }, partsShown: false });
    const [closed] = await db.select().from(visits).where(eq(visits.id, visit.id));
    expect(closed.status).toBe("delivered");
    // "Dziękujemy za wizytę" leads to Terminy, as its text says.
    const [summary] = await db.select().from(outboundMessages).where(eq(outboundMessages.templateKey, "visit_summary"));
    expect(summary.bodyRendered).toContain("Terminy");
  });

  it("the protocol can be changed later and is audited", async () => {
    await useSimpleFlow();
    const s = await setup();
    const A = actorFor(s.mechanic);
    const visit = await checkIn(A, s.vehicleId, { mileage: { value: 60500, unit: "km" } });
    await setIntakeProtocol(A, visit.id, { testDrive: "no", wash: "yes", oldParts: "dispose", dirty: false, notes: "" });
    const [saved] = await db.select().from(visits).where(eq(visits.id, visit.id));
    expect(saved.intakeProtocol).toMatchObject({ testDrive: false, wash: true, oldParts: "dispose", notes: null });
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.entityId, visit.id), eq(auditLog.action, "intake_protocol")));
    expect(audits).toHaveLength(1);
  });
});

describe("rules hold on every path; a closed record stays closed", () => {
  it("R7 and R3 can't be skipped by a stop in 'Wstrzymane'", async () => {
    const s = await setup();
    const A = actorFor(s.mechanic);
    const v = await checkIn(A, s.vehicleId, { mileage: { value: 60500, unit: "km" } });
    // Parking the car is fine without protection; starting work from there isn't.
    await changeStatus(A, v.id, "on_hold");
    await expect(changeStatus(A, v.id, "diagnosing")).rejects.toMatchObject({ code: "rule_r7_protection" });
    await recordScopeApproval(A, v.id, { method: "phone" });
    await expect(changeStatus(A, v.id, "in_progress")).rejects.toMatchObject({ code: "rule_r7_protection" });
    await setIntakeChecklist(A, v.id, INTAKE);
    await changeStatus(A, v.id, "diagnosing");

    // Diagnosed, parked, resumed: the video or a written reason is still owed.
    await changeStatus(A, v.id, "on_hold");
    await expect(changeStatus(A, v.id, "in_progress")).rejects.toMatchObject({ code: "rule_r3_diagnosis_video" });
    await expect(changeStatus(A, v.id, "waiting_parts")).rejects.toMatchObject({ code: "rule_r3_diagnosis_video" });
    await setDiagnosisNoVideoReason(A, v.id, "Usterka widoczna od razu");
    await changeStatus(A, v.id, "in_progress");
  });

  it("photos and videos of a closed visit: changing or deleting them needs records.edit_closed and a reason, kept in the audit", async () => {
    const s = await setup();
    const A = actorFor(s.mechanic);
    const admin = actorFor(s.admin);
    const v = await checkIn(A, s.vehicleId, { backfill: { date: "2025-03-01" } });
    const [video] = await db
      .insert(mediaAssets)
      .values({ type: "video", vehicleId: s.vehicleId, visitId: v.id, stage: "diagnosis", storageKey: `uploads/${crypto.randomUUID()}`, status: "ready", uploadedBy: s.mechanic.id })
      .returning();
    // While the record is open, the team edits freely.
    await updateMedia(A, video.id, { caption: "Wideo z diagnozy" });
    await closeBackfill(A, v.id);

    await expect(deleteMedia(A, video.id)).rejects.toMatchObject({ code: "visit_locked" });
    await expect(updateMedia(A, video.id, { visibleToCustomer: false })).rejects.toMatchObject({ code: "visit_locked" });
    await expect(deleteMedia(admin, video.id)).rejects.toMatchObject({ code: "reason_required" });
    await expect(updateMedia(admin, video.id, { caption: "Inny opis" })).rejects.toMatchObject({ code: "reason_required" });
    // The marketing flags (R8) aren't the record.
    await updateMedia(A, video.id, { platesBlurred: true });

    await updateMedia(admin, video.id, { caption: "Diagnoza zawieszenia", editReason: "Literówka w opisie" });
    await deleteMedia(admin, video.id, "Wideo innego auta");
    expect(await db.select().from(mediaAssets)).toHaveLength(0);
    const log = await db.select().from(auditLog).where(eq(auditLog.entityId, video.id));
    expect(log.find((l) => l.action === "delete")).toMatchObject({ reason: "Wideo innego auta", before: expect.objectContaining({ stage: "diagnosis", visitId: v.id }) });
    expect(log.filter((l) => l.action === "update").map((l) => l.reason)).toContain("Literówka w opisie");
    await expect(deleteMedia(admin, "nie-ma-takiego")).rejects.toMatchObject({ code: "not_found" });
  });

  it("an approval time typed on the form is Warsaw time, whatever the server's time zone", () => {
    const tz = process.env.TZ;
    process.env.TZ = "UTC";
    try {
      setClock(() => warsawTime("2026-11-18", "15:00"));
      expect(parseApproval({ method: "phone", at: "2026-11-18T14:30" }, "x")?.at).toBe(warsawTime("2026-11-18", "14:30").toISOString());
      // "Now" on the reception clock is not an hour in the future.
      expect(parseApproval({ method: "phone", at: "2026-11-18T15:00" }, "x")?.at).toBe("2026-11-18T14:00:00.000Z");
      expect(() => parseApproval({ method: "phone", at: "2026-11-18T16:00" }, "x")).toThrow();
      // A full ISO time is taken as it is.
      expect(parseApproval({ method: "phone", at: "2026-11-18T13:00:00.000Z" }, "x")?.at).toBe("2026-11-18T13:00:00.000Z");
    } finally {
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
      setClock(null);
    }
  });
});

describe("progress updates (spec §15 scenario 3, notifications)", () => {
  it("two updates posted 10 minutes apart produce one notification", async () => {
    const s = await setup();
    const A = actorFor(s.mechanic);
    const v = await checkIn(A, s.vehicleId, { mileage: { value: 64000, unit: "km" } });
    const t0 = new Date();
    setClock(() => t0);
    const first = await postProgressUpdate(A, v.id, { text: "Zdjęte koło", notify: "push_email", mediaQueued: 2 });
    setClock(() => new Date(t0.getTime() + 10 * 60_000));
    const second = await postProgressUpdate(A, v.id, { text: "Nowe tarcze", notify: "push_email", mediaQueued: 1 });
    expect(first.notified).toBe(true);
    expect(second.notified).toBe(false);
    const sent = await db.select().from(outboundMessages).where(eq(outboundMessages.templateKey, "progress_update"));
    expect(sent).toHaveLength(1);
    setClock(() => new Date(t0.getTime() + 45 * 60_000));
    expect((await postProgressUpdate(A, v.id, { text: "Gotowe do kontroli", notify: "sms", mediaQueued: 3 })).notified).toBe(true);
    const sms = await db.select().from(outboundMessages).where(and(eq(outboundMessages.templateKey, "progress_update"), eq(outboundMessages.channel, "sms")));
    expect(sms[0]?.bodyRendered).toMatch(/^Nowe zdjęcia z prac przy Porsche 911\. Zobacz: http/);
  });

  it("a text-only update does not promise photos", async () => {
    const s = await setup();
    const A = actorFor(s.mechanic);
    const v = await checkIn(A, s.vehicleId, { mileage: { value: 64000, unit: "km" } });
    expect((await postProgressUpdate(A, v.id, { text: "Czekamy na decyzję co do tarcz", notify: "sms" })).notified).toBe(true);
    const sms = await db.select().from(outboundMessages).where(and(eq(outboundMessages.templateKey, "progress_note"), eq(outboundMessages.channel, "sms")));
    expect(sms[0]?.bodyRendered).toMatch(/^JKN Motors: mamy nowe informacje z prac przy Porsche 911\. Zobacz: http/);
    await expect(postProgressUpdate(A, v.id, { text: "  ", notify: "sms" })).rejects.toMatchObject({ code: "validation" });
  });
});
