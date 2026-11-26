import { describe, expect, it } from "vitest";
import { warsawDay } from "@/lib/calendar";
import { nextDueFor, withVehicleIntervals, type VehicleInterval } from "@/server/catalog/intervals";

const oil = { id: "oil", intervalKm: 15000, intervalMonths: 12, seasonStart: null };
const brakeFluid = { id: "brake", intervalKm: null, intervalMonths: 24, seasonStart: null };
const tyres = { id: "tyres", intervalKm: null, intervalMonths: null, seasonStart: "10-15" };

describe("nextDueFor (owner feedback 26.11.2026)", () => {
  it("months and km from the catalogue", () => {
    expect(nextDueFor({ performedDay: "2026-11-26", mileageInKm: 120000 }, oil)).toEqual({ nextDueDate: "2027-11-26", nextDueKm: 135000 });
  });

  it("month end clamps: 31.01 + 1 month = last day of February", () => {
    const monthly = { intervalKm: null, intervalMonths: 1, seasonStart: null };
    expect(nextDueFor({ performedDay: "2026-01-31", mileageInKm: null }, monthly).nextDueDate).toBe("2026-02-28");
    expect(nextDueFor({ performedDay: "2028-01-31", mileageInKm: null }, monthly).nextDueDate).toBe("2028-02-29");
  });

  it("counts from the Warsaw day, not the UTC one", () => {
    // 31.01 23:30 UTC is already 1 February in Warsaw.
    const day = warsawDay(new Date("2026-01-31T23:30:00Z"));
    expect(day).toBe("2026-02-01");
    expect(nextDueFor({ performedDay: day, mileageInKm: null }, oil).nextDueDate).toBe("2027-02-01");
  });

  it("seasonal: the next season start after the day", () => {
    expect(nextDueFor({ performedDay: "2026-03-20", mileageInKm: 50000 }, tyres)).toEqual({ nextDueDate: "2026-10-15", nextDueKm: null });
    expect(nextDueFor({ performedDay: "2026-10-15", mileageInKm: 50000 }, tyres).nextDueDate).toBe("2027-10-15");
  });

  it("km only, months only, neither", () => {
    const kmOnly = { intervalKm: 60000, intervalMonths: null, seasonStart: null };
    expect(nextDueFor({ performedDay: "2026-05-01", mileageInKm: 100000 }, kmOnly)).toEqual({ nextDueDate: null, nextDueKm: 160000 });
    expect(nextDueFor({ performedDay: "2026-05-01", mileageInKm: null }, kmOnly)).toEqual({ nextDueDate: null, nextDueKm: null });
    expect(nextDueFor({ performedDay: "2026-05-01", mileageInKm: 100000 }, brakeFluid)).toEqual({ nextDueDate: "2028-05-01", nextDueKm: null });
    expect(nextDueFor({ performedDay: "2026-05-01", mileageInKm: 100000 }, null)).toEqual({ nextDueDate: null, nextDueKm: null });
  });
});

describe("withVehicleIntervals", () => {
  it("a per-car row replaces both values and marks the source; seasonal actions keep the catalogue", () => {
    const overrides = new Map<string, VehicleInterval>([
      ["oil", { intervalKm: 10000, intervalMonths: null, note: "LPG" }],
      ["tyres", { intervalKm: 5000, intervalMonths: 6, note: null }],
    ]);
    const [o, b, t] = withVehicleIntervals([oil, brakeFluid, tyres], overrides);
    expect(o).toEqual({ ...oil, intervalKm: 10000, intervalMonths: null, intervalSource: "vehicle" });
    expect(b).toEqual({ ...brakeFluid, intervalSource: "catalog" });
    expect(t).toEqual({ ...tyres, intervalSource: "catalog" });
    // The effective values feed nextDueFor: 10 000 km, no date for this car.
    expect(nextDueFor({ performedDay: "2026-11-26", mileageInKm: 120000 }, o)).toEqual({ nextDueDate: null, nextDueKm: 130000 });
  });

  it("no overrides: everything from the catalogue, input untouched", () => {
    const out = withVehicleIntervals([oil], new Map());
    expect(out).toEqual([{ ...oil, intervalSource: "catalog" }]);
    expect(oil).not.toHaveProperty("intervalSource");
  });
});
