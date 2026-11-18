import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { recordAudit } from "@/server/audit/log";
import { exportAuditCsv, searchAudit } from "@/server/audit/query";
import { saveServiceAction, setServiceActionActive, type ServiceActionInput } from "@/server/catalog/service";
import { setClock } from "@/server/clock";
import { closeDb, db } from "@/server/db/client";
import { auditLog, messageTemplates } from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import { resetTemplate, updateTemplate } from "@/server/messaging/template-admin";
import { LEGACY_TEXTS, TEMPLATE_DEFAULTS } from "@/server/messaging/template-defaults";
import { renderTemplate } from "@/server/messaging/templates";
import { seedTemplates } from "@/server/seed/templates";
import { quickAddActions } from "@/server/visits/items";
import { actorFor, createStaff, resetDb, seedCatalog } from "../helpers/db";

beforeEach(async () => {
  setClock(null);
  await resetDb();
});
afterAll(async () => {
  await stopProducer();
  await closeDb();
});

const base: ServiceActionInput = {
  namePl: "Wymiana opon sezonowa",
  categoryId: "mechanika",
  defaultKind: "replaced",
  intervalMonths: 6,
  intervalKm: null,
  seasonStart: null,
  seasonEnd: null,
  requiresTorque: true,
  quickAdd: true,
  reminderTemplateKey: null,
  whyItMattersPl: "Opony dopasowane do pory roku skracają drogę hamowania.",
  notePl: null,
};

describe("catalogue editing (spec §9)", () => {
  it("is admin-only, validates, audits, and archived actions leave quick add", async () => {
    await seedCatalog();
    const admin = actorFor(await createStaff({ email: "a@t.test", role: "admin" }));
    const employee = actorFor(await createStaff({ email: "e@t.test" }));
    await expect(saveServiceAction(employee, null, base)).rejects.toMatchObject({ code: "forbidden" });
    await expect(saveServiceAction(admin, null, { ...base, namePl: "Filtr powietrza" })).rejects.toMatchObject({ code: "validation" });
    await expect(saveServiceAction(admin, null, { ...base, seasonStart: "03-01" })).rejects.toMatchObject({ code: "validation" });
    await expect(saveServiceAction(admin, null, { ...base, seasonStart: "13-01", seasonEnd: "04-30" })).rejects.toMatchObject({ code: "validation" });

    const row = await saveServiceAction(admin, null, base);
    expect((await quickAddActions(50)).some((a) => a.id === row.id)).toBe(true);
    await saveServiceAction(admin, row.id, { ...base, intervalMonths: 12 });
    await setServiceActionActive(admin, row.id, false);
    expect((await quickAddActions(50)).some((a) => a.id === row.id)).toBe(false);
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.entity, "service_action"), eq(auditLog.entityId, row.id)));
    expect(audits.map((a) => a.action).sort()).toEqual(["archive", "create", "update"]);
  });
});

describe("template editing (spec §9: preview and placeholder checks)", () => {
  async function template(key: string, channel: "sms" | "email" | "push") {
    const [row] = await db.select().from(messageTemplates).where(and(eq(messageTemplates.key, key), eq(messageTemplates.channel, channel)));
    return row;
  }

  it("rejects unknown placeholders and a missing link or code; the edit is what gets sent", async () => {
    await seedTemplates();
    const admin = actorFor(await createStaff({ email: "a@t.test", role: "admin" }));
    const ready = await template("visit_ready", "sms");
    await expect(updateTemplate(admin, ready.id, { subject: null, bodyPl: "{pojazd} gotowe, {imie}. {link}", active: true })).rejects.toMatchObject({ code: "validation" });
    await expect(updateTemplate(admin, ready.id, { subject: null, bodyPl: "{pojazd} gotowe.", active: true })).rejects.toMatchObject({ code: "validation" });
    await expect(updateTemplate(admin, ready.id, { subject: null, bodyPl: "{pojazd} gotowe.[[ {godziny} {link}", active: true })).rejects.toMatchObject({ code: "validation" });

    await updateTemplate(admin, ready.id, { subject: null, bodyPl: "JKN Motors: {pojazd} gotowe do odbioru. {link}", active: true });
    expect((await renderTemplate("visit_ready", "sms", { pojazd: "Porsche 911", link: "L" }))?.body).toBe("JKN Motors: Porsche 911 gotowe do odbioru. L");

    await resetTemplate(admin, ready.id);
    expect((await template("visit_ready", "sms")).bodyPl).toBe(TEMPLATE_DEFAULTS.find((t) => t.key === "visit_ready" && t.channel === "sms")!.bodyPl);
  });

  it("the seed upgrades only untouched earlier built-in texts — never an admin's edit, not even of the title alone", async () => {
    expect(await seedTemplates()).toMatchObject({ added: TEMPLATE_DEFAULTS.length, upgraded: 0 });
    expect(await seedTemplates()).toMatchObject({ added: 0, upgraded: 0 });
    const admin = actorFor(await createStaff({ email: "a@t.test", role: "admin" }));
    // Installed before the reminder text changed, never edited.
    const reminder = await template("appointment_reminder", "sms");
    await db.update(messageTemplates).set({ bodyPl: LEGACY_TEXTS["appointment_reminder:sms"][1].body }).where(eq(messageTemplates.id, reminder.id));
    // An earlier push text whose title an admin changed, keeping the old body.
    const old = LEGACY_TEXTS["visit_waiting_parts:push"][0];
    const parts = await template("visit_waiting_parts", "push");
    await db.update(messageTemplates).set({ subject: old.subject, bodyPl: old.body }).where(eq(messageTemplates.id, parts.id));
    await updateTemplate(admin, parts.id, { subject: "Części w drodze", bodyPl: old.body, active: true });
    // Today's text with only the title edited.
    const event = await template("event_reminder", "push");
    await updateTemplate(admin, event.id, { subject: "Już niedługo: {wydarzenie}", bodyPl: event.bodyPl, active: true });

    expect(await seedTemplates()).toMatchObject({ added: 0, upgraded: 1 });
    expect((await template("appointment_reminder", "sms")).bodyPl).toBe(reminder.bodyPl);
    expect(await template("visit_waiting_parts", "push")).toMatchObject({ subject: "Części w drodze", bodyPl: old.body });
    expect(await template("event_reminder", "push")).toMatchObject({ subject: "Już niedługo: {wydarzenie}", bodyPl: event.bodyPl });
    expect(await seedTemplates()).toMatchObject({ added: 0, upgraded: 0 });
  });

  it("never lets sign-in messages be switched off", async () => {
    await seedTemplates();
    const admin = actorFor(await createStaff({ email: "a@t.test", role: "admin" }));
    const code = await template("sign_in_code", "sms");
    await updateTemplate(admin, code.id, { subject: null, bodyPl: "{kod} — Twój kod do JKN Motors.", active: false });
    expect((await template("sign_in_code", "sms")).active).toBe(true);
    await expect(updateTemplate(admin, code.id, { subject: null, bodyPl: "Twój kod do JKN Motors.", active: true })).rejects.toMatchObject({ code: "validation" });
  });
});

describe("audit log search and CSV (spec §9)", () => {
  it("filters by text, entity and actor, and the export is itself audited", async () => {
    await seedCatalog();
    const admin = actorFor(await createStaff({ email: "a@t.test", role: "admin", firstName: "Kuba" }));
    const row = await saveServiceAction(admin, null, base);
    await saveServiceAction(admin, row.id, { ...base, intervalMonths: 12 });
    await recordAudit(db, { actorId: admin.user.id }, { entity: "service_action", entityId: row.id, action: "note", reason: '=HYPERLINK("x")' });

    const byText = await searchAudit(admin, { q: "opon sezonowa" });
    expect(byText.rows.length).toBe(2);
    expect((await searchAudit(admin, { entity: "service_action", actorId: "system" })).rows).toHaveLength(0);
    expect((await searchAudit(admin, { q: row.id })).rows).toHaveLength(3);
    await expect(searchAudit(actorFor(await createStaff({ email: "e@t.test" })), {})).rejects.toMatchObject({ code: "forbidden" });

    const { csv, rows } = await exportAuditCsv(admin, { entity: "service_action" });
    expect(rows).toBe(3);
    expect(csv.startsWith("﻿\"at_utc\";")).toBe(true);
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`); // a cell never starts a formula
    const [exported] = await db.select().from(auditLog).where(and(eq(auditLog.entity, "audit_log"), eq(auditLog.action, "export")));
    expect(exported.actorId).toBe(admin.user.id);
  });
});
