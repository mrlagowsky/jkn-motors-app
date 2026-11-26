import { describe, expect, it, vi } from "vitest";

// form-input.ts is server-only (it reads FormData in server actions); the parsers are pure.
vi.mock("server-only", () => ({}));
const { intOrNull, mileageOrNull, readVehicleInput } = await import("@/server/form-input");

describe("readVehicleInput mileage (the car's form, same rule as the check-in)", () => {
  const read = (fields: Record<string, string>) => {
    const form = new FormData();
    for (const [k, v] of Object.entries({ v_make: "Mazda", v_model: "MX-5", ...fields })) form.set(k, v);
    return readVehicleInput(form).mileage;
  };
  it("accepts thousands separators and miles", () => {
    expect(read({ v_mileage: "152.000" })).toEqual({ value: 152000, unit: "km" });
    expect(read({ v_mileage: "152,000", v_unit: "mi" })).toEqual({ value: 152000, unit: "mi" });
    expect(read({ v_mileage: "152 000" })).toEqual({ value: 152000, unit: "km" });
  });
  it("empty is no reading; an invalid one stays NaN (the service refuses it)", () => {
    expect(read({ v_mileage: "" })).toBeNull();
    expect(read({})).toBeNull();
    expect(read({ v_mileage: "1.5" })?.value).toBeNaN();
  });
});

describe("mileageOrNull (check-in on a phone keypad, F9)", () => {
  it("accepts plain digits and thousands separators: space, dot, comma, no-break space", () => {
    for (const raw of ["152000", "152 000", "152.000", "152,000", " 152000 ", "152 000", "152 000"]) {
      expect(mileageOrNull(raw), raw).toBe(152000);
    }
    expect(mileageOrNull("1.152.000")).toBe(1152000);
    expect(mileageOrNull("1 152 000")).toBe(1152000);
    expect(mileageOrNull("0")).toBe(0);
    expect(mileageOrNull("950")).toBe(950);
  });

  it("empty is null (the form and the service ask for it)", () => {
    expect(mileageOrNull("")).toBeNull();
    expect(mileageOrNull("   ")).toBeNull();
  });

  it("rejects decimals, negatives, text, wrong groups and mixed separators", () => {
    for (const raw of ["1.5", "15.00", "-5", "abc", "152 00", "1520.00", "1.152,000", "152,000.5", "12km", "1e5"]) {
      expect(mileageOrNull(raw), raw).toBeNaN();
    }
  });

  it("intOrNull is unchanged: spaces only", () => {
    expect(intOrNull("60 000")).toBe(60000);
    expect(intOrNull("60.000")).toBeNaN();
    expect(intOrNull("")).toBeNull();
  });
});
