import { describe, expect, it } from "vitest";
import { smsCost, smsInfo, transliteratePolish } from "@/lib/sms";

// Build spec §15 scenario 6: SMS counter.
describe("smsInfo", () => {
  it("with Polish letters, 70 characters = 1 part and 71 = 2 parts", () => {
    const seventy = "ą" + "a".repeat(69);
    expect(smsInfo(seventy)).toMatchObject({ encoding: "ucs2", units: 70, parts: 1 });
    expect(smsInfo(seventy + "a")).toMatchObject({ encoding: "ucs2", units: 71, parts: 2 });
  });

  it("without Polish letters, 160 = 1 part and 161 = 2 parts", () => {
    expect(smsInfo("a".repeat(160))).toMatchObject({ encoding: "gsm7", parts: 1 });
    expect(smsInfo("a".repeat(161))).toMatchObject({ encoding: "gsm7", parts: 2 });
  });

  it("uses 153 / 67 characters per part for multi-part messages", () => {
    expect(smsInfo("a".repeat(306)).parts).toBe(2);
    expect(smsInfo("a".repeat(307)).parts).toBe(3);
    expect(smsInfo("ż".repeat(134)).parts).toBe(2);
    expect(smsInfo("ż".repeat(135)).parts).toBe(3);
  });

  it("counts GSM-7 extension characters twice", () => {
    expect(smsInfo("€".repeat(80)).units).toBe(160);
    expect(smsInfo("€".repeat(81)).parts).toBe(2);
  });

  it("treats ó as Unicode (not in the GSM-7 alphabet)", () => {
    expect(smsInfo("ó").encoding).toBe("ucs2");
  });

  it("transliterates Polish letters back to GSM-7", () => {
    const text = transliteratePolish("Zażółć gęślą jaźń — „Łódź”");
    expect(text).toBe('Zazolc gesla jazn - "Lodz"');
    expect(smsInfo(text).encoding).toBe("gsm7");
  });

  it("estimates cost only when the price per part is known", () => {
    expect(smsCost(smsInfo("a".repeat(161)), 9)).toBe(18);
    expect(smsCost(smsInfo("a"), null)).toBeNull();
  });
});
