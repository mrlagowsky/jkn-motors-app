import { describe, expect, it } from "vitest";
import { checkTemplate, previewTemplate } from "@/lib/template-check";
import { checkVin, maskVin, normalizePlate, toKm } from "@/lib/vehicle";
import { placeholdersOf, TEMPLATE_DEFAULTS } from "@/server/messaging/template-defaults";

describe("VIN (spec §3)", () => {
  it("accepts 17 characters and verifies the North American check digit", () => {
    expect(checkVin("1M8GDM9AXKP042788")).toEqual({ ok: true, vin: "1M8GDM9AXKP042788", checkDigit: "valid" });
    expect(checkVin("1M8GDM9A1KP042788")).toMatchObject({ ok: true, checkDigit: "mismatch" }); // warns, does not block
    expect(checkVin("wp0zzz99zts392124")).toMatchObject({ ok: true, vin: "WP0ZZZ99ZTS392124", checkDigit: "not_applicable" });
  });

  it("rejects wrong length and the letters I, O, Q", () => {
    expect(checkVin("WP0ZZZ99ZTS39212")).toEqual({ ok: false, reason: "length" });
    expect(checkVin("WP0ZZZ99ZTS39212O")).toEqual({ ok: false, reason: "forbidden_letters" });
    expect(checkVin("WP0ZZZ99ZTS39212!")).toEqual({ ok: false, reason: "characters" });
  });

  it("masks all but the last 6 characters, normalises plates and converts miles", () => {
    expect(maskVin("WP0ZZZ99ZTS392124")).toBe("•••••••••••392124");
    expect(normalizePlate("wx-123 45")).toBe("WX12345");
    expect(toKm(30100, "mi")).toBe(48441);
    expect(toKm(48441.4, "km")).toBe(48441);
  });
});

describe("template checks (spec §9)", () => {
  const allowed = ["pojazd", "godziny", "link"];

  it("every built-in template passes its own checks", () => {
    for (const t of TEMPLATE_DEFAULTS) {
      const check = checkTemplate({ channel: t.channel, allowed: placeholdersOf(`${t.subject ?? ""} ${t.bodyPl}`), oneToOne: t.key.startsWith("custom_"), subject: t.subject ?? null, body: t.bodyPl });
      expect(check, `${t.key}:${t.channel}`).toMatchObject({ ok: true, unknown: [], missingRequired: [], missingOptional: [] });
    }
  });

  it("flags unknown placeholders, a dropped link and unbalanced segments; push needs no link", () => {
    expect(checkTemplate({ channel: "sms", allowed, subject: null, body: "{pojazd} {imie} {link}" }).unknown).toEqual(["imie"]);
    expect(checkTemplate({ channel: "sms", allowed, subject: null, body: "{pojazd} [[{godziny}]]" })).toMatchObject({ ok: false, missingRequired: ["link"] });
    expect(checkTemplate({ channel: "push", allowed, subject: "x", body: "{pojazd} [[{godziny}]]" }).ok).toBe(true);
    expect(checkTemplate({ channel: "sms", allowed, subject: null, body: "{pojazd} [[{godziny} {link}" })).toMatchObject({ ok: false, unbalanced: true });
    expect(checkTemplate({ channel: "sms", allowed, subject: null, body: "{pojazd} {link}" })).toMatchObject({ ok: true, missingOptional: ["godziny"] });
  });

  it("previews with sample values", () => {
    expect(previewTemplate("Gotowe: {pojazd}", "{pojazd}[[ ({godziny})]]").subject).toBe("Gotowe: Porsche 911");
    expect(previewTemplate(null, "{pojazd}[[ ({nieznane})]]").body).toBe("Porsche 911");
  });
});
