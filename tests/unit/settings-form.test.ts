import { describe, expect, it } from "vitest";
import pl from "../../messages/pl.json";
import {
  getPath,
  isMissing,
  labelKey,
  parseZloty,
  readSettingsField,
  SECTION_FIELDS,
  SECTION_ORDER,
  setPath,
  type FieldDef,
} from "@/app/(staff)/admin/ustawienia/fields";
import { settingsDefaults, settingsSchemas, type SettingsKey } from "@/server/settings/registry";
import { leafPaths, resolveSettings, settingsToStore } from "@/server/settings/service";

const SECTIONS = Object.keys(settingsSchemas) as SettingsKey[];
const labels = pl.settingsFields as Record<string, Record<string, string>>;

function formWith(entries: [string, string][]) {
  const form = new FormData();
  for (const [k, v] of entries) form.append(k, v);
  return form;
}

/** The JS type a field's value has in the registry. */
const VALUE_TYPE: Record<FieldDef["type"], "string" | "number" | "boolean" | "string[]" | "number[]"> = {
  text: "string",
  textarea: "string",
  time: "string",
  int: "number",
  percent: "number",
  money: "number",
  bool: "boolean",
  lines: "string[]",
  statuses: "string[]",
  weekdays: "number[]",
};

describe("settings screen ↔ registry (spec §9 Ustawienia)", () => {
  it("lists every registry section once", () => {
    expect([...SECTION_ORDER].sort()).toEqual([...SECTIONS].sort());
    expect(new Set(SECTION_ORDER).size).toBe(SECTION_ORDER.length);
  });

  it("has a form field for exactly each registry field", () => {
    for (const section of SECTIONS) {
      const registry = leafPaths(settingsDefaults[section]).map((p) => p.join(".")).sort();
      const form = SECTION_FIELDS[section].map((d) => d.path).sort();
      expect(form, section).toEqual(registry);
    }
  });

  it("gives every field the type of its value and the nullability of its schema", () => {
    for (const section of SECTIONS) {
      for (const def of SECTION_FIELDS[section]) {
        const id = `${section}.${def.path}`;
        const value = getPath(settingsDefaults[section], def.path);
        const expected = VALUE_TYPE[def.type];
        if (value !== null) {
          const actual = Array.isArray(value) ? `${value.length ? typeof value[0] : expected.slice(0, -2)}[]` : typeof value;
          expect(actual, id).toBe(expected);
        }
        if (!expected.endsWith("[]")) {
          const withNull = structuredClone(settingsDefaults[section]) as Record<string, unknown>;
          setPath(withNull, def.path, null);
          expect(settingsSchemas[section].safeParse(withNull).success, `${id} accepts null`).toBe(!!def.nullable);
        }
        if (def.emptyIsOff) expect(def.nullable, id).toBe(true);
      }
    }
  });

  it("has a label for every field and section, and no labels for fields that are gone", () => {
    expect(Object.keys(labels).sort()).toEqual([...SECTIONS].sort());
    for (const section of SECTIONS) {
      const fieldKeys = SECTION_FIELDS[section].map((d) => labelKey(d.path));
      expect(labels[section]._title, section).toBeTruthy();
      for (const key of fieldKeys) expect(labels[section][key], `${section}.${key}`).toBeTruthy();
      const allowed = new Set(["_title", "_lead", ...fieldKeys, ...fieldKeys.map((k) => `${k}_hint`)]);
      for (const key of Object.keys(labels[section])) expect(allowed.has(key), `stale label settingsFields.${section}.${key}`).toBe(true);
    }
  });

  it("keeps destructive retention off by default ([BRAK] Q17)", () => {
    expect(settingsDefaults.retention).toEqual({ mediaMonthsAfterClose: null, recordsAnonymiseYears: null });
    for (const def of SECTION_FIELDS.retention) {
      expect(def.emptyIsOff, def.path).toBe(true);
      expect(labels.retention[`${labelKey(def.path)}_hint`], def.path).toBeTruthy();
    }
  });

  it("counts an empty [BRAK] list as missing, never a field where empty means off", () => {
    expect(isMissing({ path: "days", type: "weekdays", nullable: true }, [])).toBe(true);
    expect(isMissing({ path: "phone", type: "text", nullable: true }, null)).toBe(true);
    expect(isMissing({ path: "phone", type: "text", nullable: true }, "+48600100200")).toBe(false);
    expect(isMissing({ path: "mediaMonthsAfterClose", type: "int", nullable: true, emptyIsOff: true }, null)).toBe(false);
    expect(isMissing({ path: "name", type: "text" }, null)).toBe(false);
  });
});

describe("settings form values", () => {
  it("money: Polish amounts only, nothing silently misread", () => {
    expect(parseZloty("150")).toBe(15000);
    expect(parseZloty("150,5")).toBe(15050);
    expect(parseZloty("1 200,00 zł")).toBe(120000);
    expect(parseZloty("1200.50")).toBe(120050);
    expect(parseZloty("0,09")).toBe(9);
    for (const bad of ["1.200,00", "1.200", "12abc", "1,234", "-5", "1,2,3", "zł", ""]) expect(parseZloty(bad), bad).toBeNull();
  });

  it("reads each field type, with an error code instead of a guess", () => {
    const money: FieldDef = { path: "labourRateNetGrosze", type: "money", nullable: true };
    expect(readSettingsField(money, formWith([["labourRateNetGrosze", "1.200,00"]]))).toEqual({ ok: false, code: "invalid_amount" });
    expect(readSettingsField(money, formWith([["labourRateNetGrosze", " 180,00 "]]))).toEqual({ ok: true, value: 18000 });
    expect(readSettingsField(money, formWith([["labourRateNetGrosze", ""]]))).toEqual({ ok: true, value: null });
    const int: FieldDef = { path: "firstNoticeKm", type: "int" };
    expect(readSettingsField(int, formWith([["firstNoticeKm", "1 000"]]))).toEqual({ ok: true, value: 1000 });
    expect(readSettingsField(int, formWith([["firstNoticeKm", "dużo"]]))).toEqual({ ok: false, code: "invalid" });
    expect(readSettingsField(int, formWith([]))).toEqual({ ok: false, code: "required" });
    const days: FieldDef = { path: "days", type: "weekdays", nullable: true };
    expect(readSettingsField(days, formWith([["days", "5"], ["days", "1"], ["days", "1"], ["days", "9"]]))).toEqual({ ok: true, value: [1, 5] });
    const statuses: FieldDef = { path: "notifyStatuses", type: "statuses" };
    expect(readSettingsField(statuses, formWith([["notifyStatuses", "ready"], ["notifyStatuses", "hacked"], ["notifyStatuses", "checked_in"]]))).toEqual({
      ok: true,
      value: ["checked_in", "ready"],
    });
    expect(readSettingsField({ path: "x", type: "bool" }, formWith([["x", "on"]]))).toEqual({ ok: true, value: true });
    expect(readSettingsField({ path: "x", type: "lines" }, formWith([["x", " a \r\n\r\nb "]]))).toEqual({ ok: true, value: ["a", "b"] });
  });
});

describe("stored settings", () => {
  it("fall back field by field: one invalid value doesn't reset the section", () => {
    const r = resolveSettings("business", { phone: "+48600100200", email: "not-an-email", address: { postalCode: "05-250" } });
    expect(r.invalid).toEqual(["email"]);
    expect(r.value.email).toBe(settingsDefaults.business.email);
    expect(r.value.phone).toBe("+48600100200");
    expect(r.value.address.postalCode).toBe("05-250");
  });

  it("treat a list as one field and repair a wrong shape", () => {
    const lists = resolveSettings("checklists", { intake: ["Pokrowce", ""], quality: ["Jazda próbna"] });
    expect(lists.invalid).toEqual(["intake"]);
    // A section saved before 1.1/1.2 (no torqueRequired, partsShownRequired) gets the new fields' defaults.
    expect(lists.value).toEqual({
      intake: settingsDefaults.checklists.intake,
      quality: ["Jazda próbna"],
      torqueRequired: false,
      partsShownRequired: false,
    });
    const shape = resolveSettings("business", { address: "Kasztanowa", phone: "+48600100200" });
    expect(shape.invalid).toEqual(["address"]);
    expect(shape.value.address).toEqual(settingsDefaults.business.address);
    expect(shape.value.phone).toBe("+48600100200");
  });

  it("fall back as a whole only when the row isn't a section at all, and never hand out the defaults object", () => {
    const r = resolveSettings("caps", "garbage");
    expect(r.value).toEqual(settingsDefaults.caps);
    expect(r.value).not.toBe(settingsDefaults.caps);
    expect(r.invalid).toContain("campaignDailyLimit");
    expect(resolveSettings("caps", undefined)).toEqual({ value: settingsDefaults.caps, invalid: [] });
  });

  it("store only what an admin set: changed now, or set before and still valid", () => {
    const before = resolveSettings("reminders", { snoozeDays: 60, dailyRunAt: "25:00" });
    expect(before.invalid).toEqual(["dailyRunAt"]);
    const next = { ...before.value, firstNoticeDays: 45 };
    // dailyRunAt was invalid: its default is shown and kept as a default, not pinned.
    expect(settingsToStore(next, before.value, { snoozeDays: 60, dailyRunAt: "25:00" }, before.invalid)).toEqual({
      snoozeDays: 60,
      firstNoticeDays: 45,
    });
    // A row from before 1.0 holds every field: all stay.
    const legacy = structuredClone(settingsDefaults.reminders);
    expect(settingsToStore({ ...legacy, overdueDays: 21 }, legacy, legacy, [])).toEqual({ ...legacy, overdueDays: 21 });
    // Nested fields keep their place.
    const booking = resolveSettings("booking", {});
    const changed = structuredClone(booking.value);
    changed.halfDays.tuning = 6;
    expect(settingsToStore(changed, booking.value, {}, [])).toEqual({ halfDays: { tuning: 6 } });
  });
});
