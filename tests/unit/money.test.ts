import { describe, expect, it } from "vitest";
import { formatPriceRange } from "@/lib/format";
import { itemTotals, priceOrNull, pricedTotals, rangeTopOf, sumTotals } from "@/lib/money";

const item = (labour: number, parts = 0, vatRate = 23) => {
  const t = itemTotals({ labourNetGrosze: labour, partsNetGrosze: parts, vatRate });
  return { labourNetGrosze: labour, partsNetGrosze: parts, grossGrosze: t.gross };
};

describe("F4: 0 grosze = no price", () => {
  it("priceOrNull hides 0 and keeps any real amount", () => {
    expect(priceOrNull(0)).toBeNull();
    expect(priceOrNull(1)).toBe(1);
    expect(priceOrNull(12300)).toBe(12300);
  });

  it("pricedTotals is null when nothing is priced", () => {
    expect(pricedTotals([])).toBeNull();
    expect(pricedTotals([item(0), item(0, 0, 8)])).toBeNull();
  });

  it("mixed items sum to the priced ones only (the unpriced add nothing)", () => {
    const items = [item(10000), item(0), item(0, 5000)];
    expect(pricedTotals(items)).toEqual({ net: 15000, vat: 3450, gross: 18450 });
    expect(pricedTotals(items)).toEqual(sumTotals(items));
  });
});

describe("price ranges (owner feedback 15.12.2026)", () => {
  it("the top of a range adds the 'do' amounts, and the plain price of lines without one", () => {
    expect(rangeTopOf([{ grossGrosze: 10000 }, { grossGrosze: 20000, grossMaxGrosze: null }])).toBeNull();
    expect(rangeTopOf([{ grossGrosze: 10000 }, { grossGrosze: 20000, grossMaxGrosze: 30000 }])).toBe(40000);
    // A "do" not above the "od" is no range.
    expect(rangeTopOf([{ grossGrosze: 20000, grossMaxGrosze: 20000 }])).toBeNull();
  });

  it("shows 'od–do' only for a real range", () => {
    expect(formatPriceRange(120000, null)).toMatch(/^1\s200,00\szł$/);
    expect(formatPriceRange(120000, 120000)).toMatch(/^1\s200,00\szł$/);
    expect(formatPriceRange(120000, 180000)).toMatch(/^1\s200,00–1\s800,00\szł$/);
  });
});