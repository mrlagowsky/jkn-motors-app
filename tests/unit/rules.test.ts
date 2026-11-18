import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import pl from "../../messages/pl.json";
import { STATUS_LABELS_PL } from "@/lib/statuses";
import {
  CAPABILITIES,
  DEFAULT_EMPLOYEE_CAPABILITIES,
  hasCapability,
  NO_COSTS_CAPABILITIES,
  normalizeCapabilities,
} from "@/server/authz/capabilities";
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
  it("employees hold only what is switched on", () => {
    expect(hasCapability({ role: "employee", capabilities: ["sms.send"] }, "sms.send")).toBe(true);
    expect(hasCapability({ role: "employee", capabilities: ["sms.send"] }, "costs.view")).toBe(false);
  });
  it("defaults: records.edit_closed off; assistants without costs", () => {
    expect(DEFAULT_EMPLOYEE_CAPABILITIES).not.toContain("records.edit_closed");
    expect(NO_COSTS_CAPABILITIES).not.toContain("costs.view");
    expect(NO_COSTS_CAPABILITIES).not.toContain("costs.edit");
    // R4 (owner, 02.11.2026): mechanics do the final quality check, assistants don't.
    expect(DEFAULT_EMPLOYEE_CAPABILITIES).toContain("quality.check");
    expect(NO_COSTS_CAPABILITIES).not.toContain("quality.check");
  });
  it("costs.edit implies costs.view and unknown keys are dropped", () => {
    expect(normalizeCapabilities(["costs.edit", "nope"])).toEqual(["costs.view", "costs.edit"]);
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
