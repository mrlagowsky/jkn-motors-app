import { describe, expect, it } from "vitest";
import {
  DRAFT_MAX_AGE_MS,
  draftKey,
  dueFrom,
  newItemDefaults,
  nextDueAfterDateChange,
  purgeOldDrafts,
  readDraft,
  restorable,
  storedDraft,
  type ItemDraft,
} from "@/app/(staff)/wizyty/[id]/pozycje/item-logic";

const blank: ItemDraft = {
  serviceActionId: "",
  name: "",
  kind: "other",
  component: "",
  description: "",
  parts: [],
  labourHours: "",
  labourNet: "",
  partsNet: "",
  vatRate: "23",
  grossMax: "",
  priceEstimated: false,
  performedBy: "",
  performedAt: "2026-11-18",
  torqueConfirmed: false,
  extraMethod: "",
  extraAt: "",
  extraNote: "",
  nextDueDate: "",
  nextDueKm: "",
  visibleToCustomer: true,
  resolvesRecommendationId: "",
  editReason: "",
};
const oil = { intervalMonths: 12, seasonStart: null };

describe("new item defaults (audit: backfill-items-dated-today)", () => {
  const today = "2026-11-18";
  it("a past record is dated on the visit's own day, by nobody known — not today by the person typing", () => {
    // Backfill check-in stores the paper card's date at 10:00 UTC.
    const visit = { isBackfill: true, scopeApproved: false, checkedInAt: new Date("2023-05-10T10:00:00Z") };
    expect(newItemDefaults(visit, "kuba", today)).toEqual({ performedAt: "2023-05-10", performedBy: "" });
  });
  it("proposed work (scope not approved yet) is done by nobody yet; agreed work by the employee, today", () => {
    const at = new Date("2026-11-18T08:00:00Z");
    expect(newItemDefaults({ isBackfill: false, scopeApproved: false, checkedInAt: at }, "kuba", today)).toEqual({ performedAt: "", performedBy: "" });
    expect(newItemDefaults({ isBackfill: false, scopeApproved: true, checkedInAt: at }, "kuba", today)).toEqual({ performedAt: today, performedBy: "kuba" });
  });
  it("Warsaw's day, not UTC's: a 2023-05-10 card stays on the 10th", () => {
    const lateEvening = { isBackfill: true, scopeApproved: false, checkedInAt: new Date("2023-05-09T22:30:00Z") };
    expect(newItemDefaults(lateEvening, "kuba", today).performedAt).toBe("2023-05-10");
  });
});

describe("next due date from the catalogue", () => {
  it("counts from the day the work was done; month ends clamp; seasons start the next season", () => {
    expect(dueFrom("2023-05-10", oil)).toBe("2024-05-10");
    expect(dueFrom("2024-01-31", { intervalMonths: 1, seasonStart: null })).toBe("2024-02-29");
    expect(dueFrom("2023-05-10", { intervalMonths: null, seasonStart: "03-15" })).toBe("2024-03-15");
    expect(dueFrom("2023-05-10", { intervalMonths: null, seasonStart: null })).toBeNull();
    expect(dueFrom("2023-05-10", null)).toBeNull();
  });

  it("follows a changed date, unless it was set by hand", () => {
    const today = "2026-11-18";
    // Pre-filled from today, then the card's real date is entered: the next date moves with it.
    expect(nextDueAfterDateChange({ performedAt: "2026-11-18", nextDueDate: "2027-11-18" }, "2023-05-10", oil, today)).toBe("2024-05-10");
    // Typed by hand: kept.
    expect(nextDueAfterDateChange({ performedAt: "2026-11-18", nextDueDate: "2027-03-01" }, "2023-05-10", oil, today)).toBe("2027-03-01");
    // Cleared on purpose: stays cleared.
    expect(nextDueAfterDateChange({ performedAt: "2026-11-18", nextDueDate: "" }, "2023-05-10", oil, today)).toBe("");
    // No interval (or no catalogue action): nothing to follow.
    expect(nextDueAfterDateChange({ performedAt: "2026-11-18", nextDueDate: "2027-01-01" }, "2023-05-10", null, today)).toBe("2027-01-01");
    // Proposed work had no date: its next date counted from today.
    expect(nextDueAfterDateChange({ performedAt: "", nextDueDate: "2027-11-18" }, "2026-12-01", oil, today)).toBe("2027-12-01");
  });
});

describe("item drafts (audit: item-draft-restores-stale-data)", () => {
  const typed: ItemDraft = { ...blank, name: "Wymiana klocków", description: "Przód, starte do wskaźnika" };

  it("a blank form, each catalogue pre-fill, each duplicate and each item keep their own draft", () => {
    const keys = [draftKey("v1", null, null), draftKey("v1", null, "a-oil"), draftKey("v1", null, "z-item1"), draftKey("v1", "item1", null)];
    expect(new Set(keys).size).toBe(4);
  });

  it("drafts stored by earlier versions (bare values, no base) are never restored", () => {
    expect(readDraft(JSON.stringify(typed))).toBeNull();
    expect(readDraft("{not json")).toBeNull();
    expect(readDraft(null)).toBeNull();
    expect(readDraft(storedDraft(blank, typed, 1))).toMatchObject({ v: 2, base: blank, draft: typed });
  });

  it("comes back only over the very values it started from", () => {
    const stored = readDraft(storedDraft(blank, typed, 1))!;
    expect(restorable(stored, { initial: blank, itemId: null, visitItems: [] })).toBe(true);
    // Saved since, or someone changed the item on another device: the stale copy is dropped.
    expect(restorable(stored, { initial: { ...blank, description: "Zmienione przez kolegę" }, itemId: "i1", visitItems: [] })).toBe(false);
    // The quick-add chip's pre-fill is a different start: a blank form's draft doesn't replace it.
    expect(restorable(stored, { initial: { ...blank, name: "Olej silnikowy i filtr" }, itemId: null, visitItems: [] })).toBe(false);
    // Nothing new in it.
    expect(restorable(readDraft(storedDraft(blank, blank, 1))!, { initial: blank, itemId: null, visitItems: [] })).toBe(false);
    // Key order is not a difference.
    const reordered = Object.fromEntries(Object.entries(blank).reverse()) as ItemDraft;
    expect(restorable(stored, { initial: reordered, itemId: null, visitItems: [] })).toBe(true);
  });

  it("after an interrupted save: dropped when the new item is on the visit, kept when it never arrived", () => {
    const sent = readDraft(storedDraft(blank, typed, 1, ["old-item"]))!;
    expect(sent.submitted).toEqual({ known: ["old-item"] });
    // The save went through (the page then led away): the item exists now.
    const saved = [{ id: "old-item", name: "Olej" }, { id: "new-item", name: "Wymiana klocków " }];
    expect(restorable(sent, { initial: blank, itemId: null, visitItems: saved })).toBe(false);
    // The connection dropped: nothing new on the visit, so the typed values come back.
    expect(restorable(sent, { initial: blank, itemId: null, visitItems: [{ id: "old-item", name: "Olej" }] })).toBe(true);
    // An edit that failed: the item still has the values the draft started from.
    const edit = readDraft(storedDraft(blank, typed, 1, ["i1"]))!;
    expect(restorable(edit, { initial: blank, itemId: "i1", visitItems: [{ id: "i1", name: "" }] })).toBe(true);
  });

  it("drafts nobody came back to for 30 days, and old-format ones, are cleared; other keys stay", () => {
    const now = Date.UTC(2026, 10, 18);
    const data = new Map<string, string>([
      ["jkn-draft-item-v1-new", storedDraft(blank, typed, now - 1000)],
      ["jkn-draft-item-v1-old", storedDraft(blank, typed, now - DRAFT_MAX_AGE_MS - 1)],
      ["jkn-draft-item-v1-i1", JSON.stringify(typed)],
      ["jkn-theme", "dark"],
    ]);
    const storage = {
      get length() {
        return data.size;
      },
      key: (i: number) => [...data.keys()][i] ?? null,
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
      clear: () => data.clear(),
    } satisfies Storage;
    purgeOldDrafts(storage, now);
    expect([...data.keys()].sort()).toEqual(["jkn-draft-item-v1-new", "jkn-theme"]);
  });
});
