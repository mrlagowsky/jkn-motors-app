import { describe, expect, it } from "vitest";
import { formatDate, formatKm, formatMoney } from "@/lib/format";
import { formatPhone, isValidNip, normalizeEmail, parseIdentifier, toE164 } from "@/lib/identity";

describe("phones", () => {
  it("stores phones as E.164 with +48 as the default prefix", () => {
    expect(toE164("600 100 200")).toBe("+48600100200");
    expect(toE164("+48 600-100-200")).toBe("+48600100200");
    expect(toE164("0048600100200")).toBe("+48600100200");
    expect(toE164("+1 415 555 2671")).toBe("+14155552671");
    expect(toE164("123")).toBeNull();
  });
  it("formats for display", () => {
    expect(formatPhone("+48600100200")).toBe("+48 600 100 200");
  });
});

describe("sign-in identifier", () => {
  it("accepts e-mail or phone in one field", () => {
    expect(parseIdentifier(" Jan@Kowalski.PL ")).toEqual({ type: "email", value: "jan@kowalski.pl" });
    expect(parseIdentifier("600100200")).toEqual({ type: "phone", value: "+48600100200" });
    expect(parseIdentifier("not valid")).toBeNull();
    expect(normalizeEmail("a@b")).toBeNull();
  });
});

describe("NIP checksum", () => {
  it("accepts valid and rejects invalid NIPs", () => {
    expect(isValidNip("526-000-12-46")).toBe(true);
    expect(isValidNip("PL5260001246")).toBe(true);
    expect(isValidNip("5260001247")).toBe(false);
    expect(isValidNip("123")).toBe(false);
  });
});

describe("pl-PL formats (spec §13)", () => {
  it("formats dates, money and mileage", () => {
    expect(formatDate(new Date("2026-10-14T10:00:00Z"))).toBe("14.10.2026");
    // Europe/Warsaw: 23:30 UTC on the 13th is already the 14th locally.
    expect(formatDate(new Date("2026-10-13T23:30:00Z"))).toBe("14.10.2026");
    expect(formatMoney(123456)).toBe("1 234,56 zł");
    expect(formatMoney(5000)).toBe("50,00 zł");
    expect(formatKm(60000)).toBe("60 000 km");
  });
});
