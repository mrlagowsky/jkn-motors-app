import { describe, expect, it } from "vitest";
import {
  availability,
  dayLoad,
  describeJob,
  dropOffHours,
  freeBay,
  isOpenDay,
  isRequestedDate,
  needKey,
  parseSlotKey,
  partForTime,
  requestedDays,
  requirementsFor,
  slotKey,
  span,
  type CapacityBay,
} from "@/lib/booking";

// 1 Feb 2027 is a Monday; 3 May 2027 (Monday) is a public holiday.
const MON_FRI = [1, 2, 3, 4, 5];
const bays: CapacityBay[] = [
  { id: "s1", type: "mechanical" },
  { id: "s2", type: "mechanical" },
  { id: "b1", type: "bodywork" },
];

describe("booking capacity (phase 3, US-C03)", () => {
  it("open days: booking weekdays only, never public holidays", () => {
    expect(isOpenDay("2027-02-01", MON_FRI)).toBe(true);
    expect(isOpenDay("2027-02-06", MON_FRI)).toBe(false);
    expect(isOpenDay("2027-02-06", [1, 2, 3, 4, 5, 6])).toBe(true);
    expect(isOpenDay("2027-05-03", MON_FRI)).toBe(false);
  });

  it("a booking runs over the weekend in half-days", () => {
    expect(span({ day: "2027-02-05", part: "afternoon" }, 3, MON_FRI)).toEqual([
      { day: "2027-02-05", part: "afternoon" },
      { day: "2027-02-08", part: "morning" },
      { day: "2027-02-08", part: "afternoon" },
    ]);
    expect(span({ day: "2027-02-01", part: "morning" }, 2, [])).toEqual([]);
  });

  it("slot keys sort in time order and round-trip", () => {
    const am = slotKey({ day: "2027-02-01", part: "morning" });
    const pm = slotKey({ day: "2027-02-01", part: "afternoon" });
    expect(am < pm && pm < slotKey({ day: "2027-02-02", part: "morning" })).toBe(true);
    expect(parseSlotKey(pm)).toEqual({ day: "2027-02-01", part: "afternoon" });
    expect(parseSlotKey("2027-02-01:x")).toBeNull();
  });

  it("the first bay free for the whole length; closures of a bay or the whole workshop", () => {
    const monday = [{ bayId: "s1", day: "2027-02-01", part: "morning" as const, endDay: "2027-02-01", endPart: "afternoon" as const }];
    const monPmTueAm = span({ day: "2027-02-01", part: "afternoon" }, 2, MON_FRI);
    expect(freeBay(bays, "mechanical", monPmTueAm, monday, [])).toBe("s2");
    expect(freeBay(bays, "mechanical", monPmTueAm, monday, [{ bayId: "s2", fromDay: "2027-02-02", toDay: "2027-02-02", part: "morning" }])).toBeNull();
    // An afternoon closure leaves the morning.
    expect(freeBay(bays, "mechanical", monPmTueAm, monday, [{ bayId: "s2", fromDay: "2027-02-02", toDay: "2027-02-02", part: "afternoon" }])).toBe("s2");
    expect(freeBay(bays, "bodywork", monPmTueAm, [], [{ bayId: null, fromDay: "2027-02-01", toDay: "2027-02-01", part: null }])).toBeNull();
  });

  it("a renovation holds the bodywork bay for its whole week; mechanical bays are unaffected", () => {
    const renovation = [{ bayId: "b1", day: "2027-02-01", part: "morning" as const, endDay: "2027-02-05", endPart: "afternoon" as const }];
    const starts = ["2027-02-01", "2027-02-05", "2027-02-08"].flatMap((day) => [{ day, part: "morning" as const }]);
    const body = availability({ starts, halfDays: 2, weekdays: MON_FRI, type: "bodywork", bays, bookings: renovation, closures: [] });
    expect(Object.fromEntries(body)).toEqual({ "2027-02-01:0": null, "2027-02-05:0": null, "2027-02-08:0": "b1" });
    const mech = availability({ starts, halfDays: 2, weekdays: MON_FRI, type: "mechanical", bays, bookings: renovation, closures: [] });
    expect([...mech.values()]).toEqual(["s1", "s1", "s1"]);
  });

  it("services: the longest one sets the length, any bodywork one sends the car to the bodywork bay", () => {
    const rules = {
      halfDays: { serwis: 2, ogledziny: 1, wulkanizacja: 1, klimatyzacja: 1, powypadkowa: 2, usa: 2, antykorozja: 4, tuning: 4 },
      bodywork: { serwis: false, ogledziny: false, wulkanizacja: false, klimatyzacja: false, powypadkowa: true, usa: false, antykorozja: true, tuning: false },
    };
    expect(requirementsFor(["wulkanizacja"], rules)).toEqual({ halfDays: 1, type: "mechanical" });
    expect(requirementsFor(["wulkanizacja", "tuning"], rules)).toEqual({ halfDays: 4, type: "mechanical" });
    expect(requirementsFor(["serwis", "powypadkowa"], rules)).toEqual({ halfDays: 2, type: "bodywork" });
    // Nothing (or nothing known) chosen: a service.
    expect(requirementsFor(["renowacja"], rules)).toEqual({ halfDays: 2, type: "mechanical" });
    expect(needKey({ halfDays: 4, type: "bodywork" })).toBe("bodywork:4");
  });

  it("drop-off hours: full hours from opening to an hour before closing; no hour holds the morning", () => {
    expect(dropOffHours("08:00", "18:00")).toEqual(["08:00", "09:00", "10:00", "11:00", "12:00", "13:00", "14:00", "15:00", "16:00", "17:00"]);
    expect(dropOffHours("07:30", "18:30")).toEqual(["08:00", "09:00", "10:00", "11:00", "12:00", "13:00", "14:00", "15:00", "16:00", "17:00", "18:00"]);
    expect(partForTime(null, "13:00")).toBe("morning");
    expect(partForTime("12:00", "13:00")).toBe("morning");
    expect(partForTime("13:00", "13:00")).toBe("afternoon");
  });

  it("describes the job: services, then the customer's words", () => {
    const label = (s: string) => ({ serwis: "Serwis", wulkanizacja: "Wulkanizacja" })[s] ?? s;
    expect(describeJob(["serwis", "wulkanizacja"], " Stuki ", label)).toBe("Serwis, Wulkanizacja — Stuki");
    expect(describeJob([], "Stuki", label)).toBe("Stuki");
    expect(describeJob(["serwis"], null, label)).toBe("Serwis");
  });

  it("day load counts taken bay half-days", () => {
    const one = [{ bayId: "s1", day: "2027-02-01", part: "morning" as const, endDay: "2027-02-01", endPart: "morning" as const }];
    expect(dayLoad("2027-02-01", bays, one, [{ bayId: "b1", fromDay: "2027-02-01", toDay: "2027-02-01", part: null }])).toEqual({ taken: 3, total: 6 });
  });
});

describe("a date other than the customer's (owner 22.12.2026)", () => {
  it("is one they asked for on the same day, at their hour when they named one", () => {
    const slots = [{ date: "2026-12-23", time: "10:00" }, { date: "2026-12-27", time: null }];
    expect(isRequestedDate(slots, { day: "2026-12-23", time: "10:00" })).toBe(true);
    expect(isRequestedDate(slots, { day: "2026-12-27", time: "14:00" })).toBe(true);
    expect(isRequestedDate(slots, { day: "2026-12-23", time: "09:00" })).toBe(false);
    expect(isRequestedDate(slots, { day: "2026-12-16", time: "09:00" })).toBe(false);
    expect(isRequestedDate([], { day: "2026-12-16", time: "09:00" })).toBe(true);
  });

  it("names the days asked for as messages say them", () => {
    expect(requestedDays([{ date: "2026-12-23" }, { date: "2026-12-23", time: "15:00" }, { date: "2027-01-04" }])).toBe("23.12, 04.01");
  });
});
