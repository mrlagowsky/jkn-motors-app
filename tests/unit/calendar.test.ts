import { describe, expect, it } from "vitest";
import {
  addMonthsToDay,
  allowedWindow,
  isPublicHoliday,
  isWorkingDay,
  nextAllowedSendTime,
  nextSeasonStart,
  sendTimeBefore,
  warsawDay,
  warsawParts,
  warsawTime,
  workingDaysBetween,
} from "@/lib/calendar";
import { itemsWord, projectDay, projectionFrom, stateFor, stepFor, timelineFor } from "@/server/reminders/engine";

const quiet = { days: [1, 2, 3, 4, 5, 6], start: "09:00", end: "19:00", skipPublicHolidays: true };

describe("Warsaw calendar (spec §5)", () => {
  it("converts wall-clock times across summer and winter time", () => {
    expect(warsawTime("2027-01-15", "09:00").toISOString()).toBe("2027-01-15T08:00:00.000Z");
    expect(warsawTime("2027-07-15", "09:00").toISOString()).toBe("2027-07-15T07:00:00.000Z");
    expect(warsawDay(new Date("2027-01-15T23:30:00Z"))).toBe("2027-01-16");
    expect(warsawParts(warsawTime("2027-03-28", "12:00")).hour).toBe(12); // DST change day
  });

  it("knows Polish public holidays, including Easter-based ones and Wigilia from 2025", () => {
    for (const d of ["2027-01-01", "2027-01-06", "2027-03-28", "2027-03-29", "2027-05-03", "2027-05-27", "2027-11-11", "2027-12-24"]) {
      expect(isPublicHoliday(d), d).toBe(true);
    }
    expect(isPublicHoliday("2024-12-24")).toBe(false);
    expect(isPublicHoliday("2027-03-30")).toBe(false);
  });

  it("counts working days without weekends and holidays", () => {
    expect(isWorkingDay("2027-03-29")).toBe(false); // Easter Monday
    expect(workingDaysBetween("2027-02-02", "2027-02-05")).toBe(3); // Tue → Fri
    expect(workingDaysBetween("2027-02-05", "2027-02-08")).toBe(1); // Fri → Mon
  });

  it("a job at 20:00 queues sends to 9:00 the next allowed day; Sundays and holidays are skipped", () => {
    expect(nextAllowedSendTime(warsawTime("2027-02-02", "20:00"), quiet).toISOString()).toBe(warsawTime("2027-02-03", "09:00").toISOString());
    expect(nextAllowedSendTime(warsawTime("2027-02-06", "19:30"), quiet).toISOString()).toBe(warsawTime("2027-02-08", "09:00").toISOString()); // Sat evening → Mon
    expect(nextAllowedSendTime(warsawTime("2027-12-23", "20:00"), quiet).toISOString()).toBe(warsawTime("2027-12-27", "09:00").toISOString());
    const inside = warsawTime("2027-02-02", "11:15");
    expect(nextAllowedSendTime(inside, quiet).getTime()).toBe(inside.getTime());
  });

  it("finds the n-th allowed send window", () => {
    const w = allowedWindow(warsawTime("2027-02-05", "18:00"), 1, quiet); // Fri 18:00 → day 1 is Saturday
    expect(w.start.toISOString()).toBe(warsawTime("2027-02-06", "09:00").toISOString());
    expect(w.end.toISOString()).toBe(warsawTime("2027-02-06", "19:00").toISOString());
  });

  it("sends a day-before message on the last allowed day before (Saturday for a Monday)", () => {
    expect(sendTimeBefore("2027-02-03", "10:00", quiet)).toEqual({ at: warsawTime("2027-02-02", "10:00"), daysBefore: 1 }); // Wed → Tue
    expect(sendTimeBefore("2027-02-08", "10:00", quiet)).toEqual({ at: warsawTime("2027-02-06", "10:00"), daysBefore: 2 }); // Mon → Sat
    expect(sendTimeBefore("2027-03-30", "10:00", quiet)).toEqual({ at: warsawTime("2027-03-27", "10:00"), daysBefore: 3 }); // Tue after Easter Monday → Sat
    expect(sendTimeBefore("2027-02-03", "07:30", quiet)?.at).toEqual(warsawTime("2027-02-02", "09:00")); // moved into the window
  });

  it("does month and season arithmetic", () => {
    expect(addMonthsToDay("2027-01-31", 1)).toBe("2027-02-28");
    expect(nextSeasonStart("2027-04-02", "03-15")).toBe("2028-03-15");
    expect(nextSeasonStart("2027-02-02", "03-15")).toBe("2027-03-15");
  });
});

describe("mileage projection and reminder timeline (spec §5)", () => {
  const s = { firstNoticeDays: 30, firstNoticeKm: 1000, secondNoticeDays: 7, overdueDays: 14, defaultKmPerYear: 15000, bundleWindowDays: 30, vipCallWorkingDays: 3, snoozeDays: 30, dailyRunAt: "08:00" };

  it("uses 15 000 km per year with a single reading and the measured pace with two", () => {
    const one = projectionFrom([{ valueKm: 50000, readAt: warsawTime("2026-03-04", "10:00") }], "2026-03-04", 15000);
    expect(one.measured).toBe(false);
    expect(projectDay(65000, one)).toBe("2027-03-04");
    const two = projectionFrom(
      [
        { valueKm: 50000, readAt: warsawTime("2026-03-04", "10:00") },
        { valueKm: 60000, readAt: warsawTime("2026-06-12", "10:00") },
      ],
      "2026-06-12",
      15000,
    );
    expect(two.measured).toBe(true);
    expect(two.kmPerDay).toBeCloseTo(100, 0); // 10 000 km in 100 days (one hour less at the March clock change)
    expect(projectDay(65000, two)).toBe("2026-08-01");
  });

  it("counts bundled items in Polish ('2 pozycje', '5 pozycji')", () => {
    expect([2, 4, 5, 12, 14, 22, 25].map(itemsWord)).toEqual(["pozycje", "pozycje", "pozycji", "pozycji", "pozycji", "pozycje", "pozycji"]);
  });

  it("takes the earlier of date and projected mileage, with notices around it", () => {
    const p = projectionFrom([{ valueKm: 50000, readAt: warsawTime("2026-03-04", "10:00") }], "2026-03-04", 15000);
    const t = timelineFor({ dueDate: "2027-03-04", dueKm: 65000 }, p, s)!;
    expect(t).toMatchObject({ due: "2027-03-04", first: "2027-02-02", second: "2027-02-25", overdue: "2027-03-18", byMileage: false });
    expect(stateFor(t, "2027-01-15")).toBe("upcoming");
    expect(stateFor(t, "2027-02-02")).toBe("due_soon");
    expect(stateFor(t, "2027-03-05")).toBe("due");
    expect(stateFor(t, "2027-03-18")).toBe("overdue");
    expect(stepFor(t, "2027-02-01")).toBeNull();
    expect(stepFor(t, "2027-02-02")).toBe("first");
    expect(stepFor(t, "2027-02-26")).toBe("second");
    expect(stepFor(t, "2027-03-20")).toBe("overdue");
  });
});
