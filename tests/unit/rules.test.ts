import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import pl from "../../messages/pl.json";
import { STATUS_LABELS_PL } from "@/lib/statuses";
import {
  ASSISTANT_CAPABILITIES,
  CAPABILITIES,
  CAPABILITY_IMPLIES,
  DEFAULT_EMPLOYEE_CAPABILITIES,
  effectiveCapabilities,
  hasCapability,
  isWorkshopView,
  NO_COSTS_CAPABILITIES,
  normalizeCapabilities,
  OFFICE_CAPABILITIES,
} from "@/server/authz/capabilities";
import type { Actor } from "@/server/authz/actor";
import { assertCustomerData, maskPerson, seesCustomerData, staffName } from "@/server/authz/privacy";
import { fillPlaceholders } from "@/server/messaging/templates";
import { LEGACY_TEXTS, placeholdersOf, TEMPLATE_DEFAULTS } from "@/server/messaging/template-defaults";
import { settingsDefaults, settingsSchemas, type SettingsKey } from "@/server/settings/registry";
import { mergeDeep } from "@/server/settings/service";

describe("capabilities (spec §2)", () => {
  it("admins hold every capability, customers none", () => {
    for (const cap of CAPABILITIES) {
      expect(hasCapability({ role: "admin", capabilities: [] }, cap)).toBe(true);
      expect(hasCapability({ role: "customer", capabilities: [...CAPABILITIES] }, cap)).toBe(false);
    }
  });
  it("employees hold only what is switched on (plus what it implies)", () => {
    expect(hasCapability({ role: "employee", capabilities: ["sms.send"] }, "sms.send")).toBe(true);
    expect(hasCapability({ role: "employee", capabilities: ["sms.send"] }, "costs.view")).toBe(false);
    expect(hasCapability({ role: "employee", capabilities: ["costs.view"] }, "costs.edit")).toBe(false);
  });
  it("presets (owner feedback 26.11.2026): Warsztat, Asystent, Biuro", () => {
    // Warsztat (mechanic, the default): workshop view, prices, handover, R4 quality check.
    expect([...DEFAULT_EMPLOYEE_CAPABILITIES].sort()).toEqual(["costs.edit", "costs.view", "quality.check", "records.close"]);
    expect(DEFAULT_EMPLOYEE_CAPABILITIES).not.toContain("records.edit_closed");
    expect(DEFAULT_EMPLOYEE_CAPABILITIES).not.toContain("customers.create");
    expect(DEFAULT_EMPLOYEE_CAPABILITIES).not.toContain("sms.send");
    // Asystent / wideo: no costs and no final quality check (an experienced person checks their work).
    expect(ASSISTANT_CAPABILITIES).toEqual(["records.close"]);
    expect(NO_COSTS_CAPABILITIES).toBe(ASSISTANT_CAPABILITIES);
    // Biuro / kierownik: everything except editing closed records.
    expect(OFFICE_CAPABILITIES).toEqual(CAPABILITIES.filter((c) => c !== "records.edit_closed"));
    expect(OFFICE_CAPABILITIES).toContain("customers.view");
  });
  it("costs.edit implies costs.view and unknown keys are dropped", () => {
    expect(normalizeCapabilities(["costs.edit", "nope"])).toEqual(["costs.view", "costs.edit"]);
  });
  it("customers.create, customers.vip and sms.send imply customers.view", () => {
    for (const cap of ["customers.create", "customers.vip", "sms.send"] as const) {
      expect(CAPABILITY_IMPLIES[cap]).toEqual(["customers.view"]);
      expect(hasCapability({ role: "employee", capabilities: [cap] }, "customers.view"), cap).toBe(true);
      expect(normalizeCapabilities([cap])).toEqual(["customers.view", cap]);
    }
    expect(effectiveCapabilities(["records.close"])).toEqual(["records.close"]);
    // Stored order follows CAPABILITIES; the closure is idempotent.
    const closed = normalizeCapabilities(["sms.send", "costs.edit"]);
    expect(closed).toEqual(["customers.view", "costs.view", "costs.edit", "sms.send"]);
    expect(normalizeCapabilities(closed)).toEqual(closed);
  });
  it("workshop view: employees without customers.view (direct or implied); never admins or customers", () => {
    expect(isWorkshopView({ role: "employee", capabilities: [...DEFAULT_EMPLOYEE_CAPABILITIES] })).toBe(true);
    expect(isWorkshopView({ role: "employee", capabilities: [...ASSISTANT_CAPABILITIES] })).toBe(true);
    expect(isWorkshopView({ role: "employee", capabilities: [] })).toBe(true);
    expect(isWorkshopView({ role: "employee", capabilities: ["customers.view"] })).toBe(false);
    expect(isWorkshopView({ role: "employee", capabilities: ["customers.create"] })).toBe(false);
    expect(isWorkshopView({ role: "employee", capabilities: [...OFFICE_CAPABILITIES] })).toBe(false);
    expect(isWorkshopView({ role: "admin", capabilities: [] })).toBe(false);
    expect(isWorkshopView({ role: "customer", capabilities: [] })).toBe(false);
  });
});

describe("message templates", () => {
  it("fills Polish placeholders and leaves unknown ones intact", () => {
    expect(fillPlaceholders("Cześć {imię}, auto {pojazd}. {inne}", { imię: "Ola", pojazd: "MX-5" })).toBe(
      "Cześć Ola, auto MX-5. {inne}",
    );
    expect(fillPlaceholders("{kod} ok", { kod: null })).toBe(" ok");
  });
  it("every default has a unique key+channel and parseable placeholders", () => {
    const seen = new Set<string>();
    for (const t of TEMPLATE_DEFAULTS) {
      const id = `${t.key}:${t.channel}`;
      expect(seen.has(id)).toBe(false);
      seen.add(id);
      expect(placeholdersOf(t.bodyPl).every((p) => /^[\p{L}_]+$/u.test(p))).toBe(true);
    }
  });
  it("contains the spec §6 sign-in SMS verbatim", () => {
    const t = TEMPLATE_DEFAULTS.find((x) => x.key === "sign_in_code" && x.channel === "sms");
    expect(t?.bodyPl).toBe("{kod} to Twój kod logowania do JKN Motors. Ważny 10 minut.");
  });
  it("earlier built-in texts belong to a default and differ from today's text (else the seed rewrites it on every run)", () => {
    for (const [id, versions] of Object.entries(LEGACY_TEXTS)) {
      const t = TEMPLATE_DEFAULTS.find((x) => `${x.key}:${x.channel}` === id);
      expect(t, id).toBeDefined();
      for (const v of versions) {
        expect(v.subject === null, id).toBe(t!.channel === "sms");
        expect(v.subject === (t!.subject ?? null) && v.body === t!.bodyPl, id).toBe(false);
      }
    }
  });
});

describe("settings", () => {
  it("defaults validate against their schemas", () => {
    for (const key of Object.keys(settingsSchemas) as SettingsKey[]) {
      expect(settingsSchemas[key].safeParse(settingsDefaults[key]).success, key).toBe(true);
    }
  });
  it("[BRAK] facts default to null, never invented", () => {
    expect(settingsDefaults.business.phone).toBeNull();
    expect(settingsDefaults.business.openingHours.reception).toBeNull();
    expect(settingsDefaults.business.legal.nip).toBeNull();
    expect(settingsDefaults.pricing.labourRateNetGrosze).toBeNull();
    expect(settingsDefaults.sms.pricePerPartGrosze).toBeNull();
  });
  it("stored values override defaults key by key", () => {
    const merged = mergeDeep(settingsDefaults.business, { phone: "+48600100200", address: { postalCode: "05-250" } });
    expect(merged.phone).toBe("+48600100200");
    expect(merged.address.postalCode).toBe("05-250");
    expect(merged.address.street).toBe("Kasztanowa 34");
  });
});

describe("translations", () => {
  it("customer status labels match docs/spec/data/order-statuses.json; staff wording only for finished, handed over and a sent quote", () => {
    const spec = JSON.parse(readFileSync("docs/spec/data/order-statuses.json", "utf8")) as {
      statuses: { key: string; label_pl: string }[];
    };
    for (const s of spec.statuses) {
      expect((pl.statuses as unknown as Record<string, string>)[s.key]).toBe(s.label_pl);
      expect((STATUS_LABELS_PL as Record<string, string>)[s.key]).toBe(s.label_pl); // used in SMS and e-mail
    }
    expect(pl.statuses.staff).toEqual({ quote_pending: "Wycena wysłana", ready: "Prace zakończone", delivered: "Auto oddane klientowi" });
  });
  it("capability labels exist for every capability", () => {
    for (const cap of CAPABILITIES) {
      expect((pl.admin.capabilities as Record<string, string>)[cap.replace(".", "_")]).toBeTruthy();
    }
  });
});

describe("workshop view privacy (owner feedback 26.11.2026)", () => {
  const actor = (role: "employee" | "admin", capabilities: string[]) =>
    ({ user: { id: "u", role, status: "active", firstName: "Ola", lastName: "Mechanik", email: null, phone: null, photoUrl: null, capabilities }, sessionId: "s", mfaAt: null, ip: null, userAgent: null }) as unknown as Actor;
  const person = { firstName: "Jan", lastName: "Kowalski", phone: "+48600100200", email: "jan@example.pl", companyName: "Kowalski Sp. z o.o." };

  it("the workshop view keeps the first name only; admins and the office see everything", () => {
    const mechanic = actor("employee", [...DEFAULT_EMPLOYEE_CAPABILITIES]);
    expect(seesCustomerData(mechanic)).toBe(false);
    expect(maskPerson(mechanic, person)).toEqual({ firstName: "Jan", lastName: "", phone: null, email: null, companyName: null });
    expect(staffName(mechanic, { firstName: "Ola", lastName: "Mechanik" })).toBe("Ola");
    expect(() => assertCustomerData(mechanic)).toThrow();
    for (const office of [actor("admin", []), actor("employee", ["customers.view"]), actor("employee", ["sms.send"])]) {
      expect(seesCustomerData(office)).toBe(true);
      expect(maskPerson(office, person)).toEqual(person);
      expect(staffName(office, { firstName: "Ola", lastName: "Mechanik" })).toBe("Ola Mechanik");
      expect(() => assertCustomerData(office)).not.toThrow();
    }
  });

  it("masks only the fields present and never adds new ones", () => {
    const mechanic = actor("employee", []);
    expect(maskPerson(mechanic, { firstName: "Jan", lastName: "Kowalski" })).toEqual({ firstName: "Jan", lastName: "" });
  });
});