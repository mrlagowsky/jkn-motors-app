import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { auditContext } from "@/server/authz/actor";
import { closeDb, db } from "@/server/db/client";
import { auditLog, settings } from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import { settingsDefaults } from "@/server/settings/registry";
import { getSettings, getSettingsOverview, SettingsValidationError, updateSettings } from "@/server/settings/service";
import { actorFor, createStaff, resetDb } from "../helpers/db";

beforeEach(async () => {
  await resetDb();
});
afterAll(async () => {
  await stopProducer();
  await closeDb();
});

const stored = async (key: string) => (await db.select().from(settings).where(eq(settings.key, key)))[0]?.value;

async function admin() {
  return auditContext(actorFor(await createStaff({ email: "kuba@t.test", role: "admin" })));
}

describe("settings (spec §9 Ustawienia, §12)", () => {
  it("an invalid stored value falls back alone; the other stored values keep working and the admin screen names it", async () => {
    // As if a later release had tightened the e-mail rule after these were saved.
    await db.insert(settings).values({ key: "business", value: { phone: "+48600100200", email: "biuro(at)jkn", legal: { nip: "1234567890" } } });
    const business = await getSettings("business");
    expect(business.phone).toBe("+48600100200");
    expect(business.legal.nip).toBe("1234567890");
    expect(business.email).toBe(settingsDefaults.business.email);
    const overview = await getSettingsOverview();
    expect(overview.invalid).toEqual({ business: ["email"] });
    expect(overview.values.business.phone).toBe("+48600100200");
  });

  it("a save stores only what the admin set, so untouched fields keep following the defaults", async () => {
    const ctx = await admin();
    const reminders = await getSettings("reminders");
    await updateSettings("reminders", { ...reminders, firstNoticeDays: 45 }, ctx);
    expect(await stored("reminders")).toEqual({ firstNoticeDays: 45 });

    // A value set once stays set, even when a later save doesn't touch it.
    await updateSettings("reminders", { ...(await getSettings("reminders")), snoozeDays: 60 }, ctx);
    expect(await stored("reminders")).toEqual({ firstNoticeDays: 45, snoozeDays: 60 });
    expect(await getSettings("reminders")).toEqual({ ...settingsDefaults.reminders, firstNoticeDays: 45, snoozeDays: 60 });

    const [audit] = await db.select().from(auditLog).where(and(eq(auditLog.entity, "settings"), eq(auditLog.entityId, "reminders")));
    expect(audit.after).toMatchObject({ firstNoticeDays: 45 });
  });

  it("rows saved whole before 1.0 keep every value; a save drops only a value that no longer validates", async () => {
    const ctx = await admin();
    await db.insert(settings).values({ key: "caps", value: { ...settingsDefaults.caps, campaignDailyLimit: 0 } });
    const caps = await getSettings("caps");
    expect(caps.campaignDailyLimit).toBe(settingsDefaults.caps.campaignDailyLimit);
    await updateSettings("caps", { ...caps, marketingMinDays: 21 }, ctx);
    const { campaignDailyLimit: _dropped, ...rest } = settingsDefaults.caps;
    expect(await stored("caps")).toEqual({ ...rest, marketingMinDays: 21 });
  });

  it("an invalid save is refused with the field path", async () => {
    const ctx = await admin();
    const checklists = await getSettings("checklists");
    const err = await updateSettings("checklists", { ...checklists, intake: ["Pokrowce", ""] }, ctx).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SettingsValidationError);
    expect((err as SettingsValidationError).issues.map((i) => i.path)).toEqual(["intake"]);
    expect(await stored("checklists")).toBeUndefined();
  });

  it("automatic deletion is off unless saved: defaults are empty, stored periods stay", async () => {
    expect(await getSettings("retention")).toEqual({ mediaMonthsAfterClose: null, recordsAnonymiseYears: null });
    await db.insert(settings).values({ key: "retention", value: { mediaMonthsAfterClose: 24, recordsAnonymiseYears: 5 } });
    expect(await getSettings("retention")).toEqual({ mediaMonthsAfterClose: 24, recordsAnonymiseYears: 5 });

    // Switching it off again is a deliberate choice: stored, so a future default can't switch it back on.
    const ctx = await admin();
    await updateSettings("retention", { mediaMonthsAfterClose: null, recordsAnonymiseYears: 5 }, ctx);
    expect(await stored("retention")).toEqual({ mediaMonthsAfterClose: null, recordsAnonymiseYears: 5 });
  });
});
