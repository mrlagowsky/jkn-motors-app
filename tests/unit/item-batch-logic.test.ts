import { describe, expect, it, vi } from "vitest";
import {
  addCustomLine,
  backfillDraftKey,
  batchBase,
  batchDraftKey,
  batchGross,
  foldPolish,
  lineErrors,
  lineFromAction,
  matchesSearch,
  mileageKm,
  previewDue,
  removeLine,
  restorableBatch,
  serializeLines,
  setAllVisible,
  staffName,
  toggleAction,
  updateLine,
  withPreselected,
  type BatchDraft,
} from "@/app/(staff)/wizyty/[id]/pozycje/batch-logic";
import { DRAFT_PREFIX, readDraft, storedDraft, type CatalogAction } from "@/app/(staff)/wizyty/[id]/pozycje/item-logic";

// The parity check with the server's mileage parser imports form-input.ts (server-only; the parser is pure).
vi.mock("server-only", () => ({}));

const fluid: CatalogAction = { id: "a1", namePl: "Płyn hamulcowy", categoryId: "mechanika", defaultKind: "replaced", intervalMonths: 24, intervalKm: null, seasonStart: null, requiresTorque: false };
const oil: CatalogAction = { id: "a2", namePl: "Olej silnikowy i filtr", categoryId: "mechanika", defaultKind: "replaced", intervalMonths: 12, intervalKm: 15000, seasonStart: null, requiresTorque: false };
const wash: CatalogAction = { id: "a3", namePl: "Mycie podwozia po zimie", categoryId: "renowacje", defaultKind: "cleaned_protected", intervalMonths: null, intervalKm: null, seasonStart: "03-15", requiresTorque: false };

const empty: BatchDraft = {
  lines: [],
  shared: { performedBy: "", performedAt: "", vatRate: "23", visibleToCustomer: true, extraMethod: "in_scope", extraAt: "", extraNote: "" },
  nextCustom: 0,
};

describe("search folds Polish letters", () => {
  it("finds 'Płyn' by 'plyn', any case, every word", () => {
    expect(foldPolish("Żółć Łąka ŚWIECE")).toBe("zolc laka swiece");
    expect(matchesSearch("Płyn hamulcowy", "plyn")).toBe(true);
    expect(matchesSearch("Płyn hamulcowy", "PŁYN ham")).toBe(true);
    expect(matchesSearch("Płyn hamulcowy", "ham plyn")).toBe(true);
    expect(matchesSearch("Świece zapłonowe", "swiece")).toBe(true);
    expect(matchesSearch("Płyn hamulcowy", "olej")).toBe(false);
    expect(matchesSearch("Cokolwiek", "  ")).toBe(true);
  });
});

describe("picking pozycje", () => {
  it("ticks and unticks one line per catalogue action; own lines get their own uid", () => {
    let d = toggleAction(empty, fluid);
    d = toggleAction(d, oil);
    expect(d.lines.map((l) => [l.uid, l.name, l.kind, l.due])).toEqual([
      ["a-a1", "Płyn hamulcowy", "replaced", null],
      ["a-a2", "Olej silnikowy i filtr", "replaced", null],
    ]);
    d = toggleAction(d, fluid);
    expect(d.lines.map((l) => l.serviceActionId)).toEqual(["a2"]);
    d = addCustomLine(addCustomLine(d));
    expect(d.lines.map((l) => [l.uid, l.serviceActionId, l.kind])).toEqual([
      ["a-a2", "a2", "replaced"],
      ["c-0", "", "other"],
      ["c-1", "", "other"],
    ]);
    d = removeLine(updateLine(d, "c-1", { name: "Wymiana wycieraczek" }), "c-0");
    expect(d.lines.map((l) => l.name)).toEqual(["Olej silnikowy i filtr", "Wymiana wycieraczek"]);
  });

  it("'Widoczne dla klienta' for all sets every line and the lines added later", () => {
    const hidden = setAllVisible(toggleAction(empty, fluid), false);
    expect(hidden.lines[0].visible).toBe(false);
    expect(toggleAction(hidden, oil).lines[1].visible).toBe(false);
    expect(addCustomLine(hidden).lines[1].visible).toBe(false);
    expect(updateLine(hidden, "a-a1", { visible: true }).lines[0].visible).toBe(true);
  });
});

describe("next due preview (same rule as the server)", () => {
  const at = { day: "2025-01-31", mileageInKm: 120000 };
  it("counts from the work day and mileage; month end clamps; seasonal goes to the next season", () => {
    expect(previewDue(lineFromAction(oil, true), oil, at)).toEqual({ date: "2026-01-31", km: 135000 });
    expect(previewDue(lineFromAction(fluid, true), { ...fluid, intervalMonths: 1 }, at)).toEqual({ date: "2025-02-28", km: null });
    expect(previewDue(lineFromAction(wash, true), wash, at)).toEqual({ date: "2025-03-15", km: null });
    expect(previewDue(lineFromAction(oil, true), oil, { day: "2025-01-31", mileageInKm: null })).toEqual({ date: "2026-01-31", km: null });
  });
  it("a per-car interval is just the action's effective values; typed values win, empty clears", () => {
    expect(previewDue(lineFromAction(oil, true), { ...oil, intervalKm: 10000, intervalMonths: 6, intervalSource: "vehicle" }, at)).toEqual({ date: "2025-07-31", km: 130000 });
    expect(previewDue({ due: { date: "2025-06-01", km: "140 000" } }, oil, at)).toEqual({ date: "2025-06-01", km: 140000 });
    expect(previewDue({ due: { date: "", km: "" } }, oil, at)).toEqual({ date: null, km: null });
    expect(previewDue({ due: null }, null, at)).toEqual({ date: null, km: null });
  });
  it("mileage as typed, in km or miles", () => {
    expect(mileageKm("135 000")).toBe(135000);
    expect(mileageKm("1000", "mi")).toBe(1609);
    expect(mileageKm("")).toBeNull();
    expect(mileageKm("12a")).toBeNull();
  });
  it("mileage with thousands separators, as the historic entry's server accepts it (mileageOrNull)", async () => {
    for (const raw of ["152000", "152 000", "152.000", "152,000", " 152000 ", "152 000", "152 000"]) expect(mileageKm(raw), raw).toBe(152000);
    expect(mileageKm("1.152.000")).toBe(1152000);
    expect(mileageKm("100.000", "mi")).toBe(160934);
    for (const raw of ["1.5", "15.00", "-5", "abc", "152 00", "1520.00", "1.152,000", "152,000.5", "12km", "1e5"]) expect(mileageKm(raw), raw).toBeNull();
    // Same answer as the server for every one of them.
    const { mileageOrNull } = await import("@/server/form-input");
    for (const raw of ["", "0", "950", "152.000", "152 000", "1 152 000", "152,000", "1.5", "152 00", "1.152,000", "12km", "-5"]) {
      const server = mileageOrNull(raw);
      expect(mileageKm(raw), raw).toBe(server == null || Number.isNaN(server) ? null : server);
    }
  });
  it("a due km typed by hand reads as the server reads it (mileageOrNull: thousands separators)", async () => {
    const { mileageOrNull } = await import("@/server/form-input");
    for (const raw of ["140000", "140 000", "140.000", "140,000"]) {
      expect(previewDue({ due: { date: "", km: raw } }, oil, { day: "2025-01-31", mileageInKm: null }).km).toBe(140000);
      expect(mileageOrNull(raw)).toBe(140000);
    }
    for (const raw of ["14.0", "1.40.000", "abc"]) {
      expect(previewDue({ due: { date: "", km: raw } }, oil, { day: "2025-01-31", mileageInKm: null }).km).toBeNull();
      expect(mileageOrNull(raw)).toBeNaN();
    }
  });
});

describe("what is sent", () => {
  it("serializes the lines without their uids; the due stays null unless typed", () => {
    const d = updateLine(toggleAction(empty, oil), "a-a2", { labourNet: "100,00" });
    const posted = JSON.parse(serializeLines(d.lines));
    expect(posted).toEqual([expect.objectContaining({ serviceActionId: "a2", name: "Olej silnikowy i filtr", labourNet: "100,00", due: null, visible: true })]);
    expect(posted[0].uid).toBeUndefined();
  });

  it("gross total with the shared VAT, labour from hours × rate when no amount", () => {
    const d = updateLine(updateLine(addCustomLine(toggleAction(empty, oil)), "a-a2", { labourNet: "100", partsNet: "50" }), "c-0", { labourHours: "1,5" });
    expect(batchGross(d.lines, "23", 20000)).toBe(18450 + 36900);
    expect(batchGross(d.lines, "23", null)).toBe(18450);
  });

  it("maps the server's line errors to the lines as they were sent", () => {
    const errors = lineErrors({ "lines.1.name": "To pole jest wymagane.", "lines.0.labourNetGrosze": "Nieprawidłowa kwota.", vatRate: "x", "lines.9.name": "?" }, ["a-a2", "c-0"]);
    expect(Object.fromEntries(errors)).toEqual({ "c-0": { name: "To pole jest wymagane." }, "a-a2": { labourNetGrosze: "Nieprawidłowa kwota." } });
  });

  it("colleagues by first name, the surname only when given", () => {
    expect(staffName({ id: "1", firstName: "Bartek", lastName: "" })).toBe("Bartek");
    expect(staffName({ id: "1", firstName: "Bartek", lastName: "Nowak" })).toBe("Bartek Nowak");
  });
});

describe("batch drafts", () => {
  const typed = toggleAction(toggleAction(empty, fluid), oil);
  const items = [{ id: "i1", name: "Diagnostyka" }];
  const names = (d: BatchDraft) => d.lines.map((l) => l.name);

  it("live under the item-draft prefix (cleared with the others)", () => {
    expect(batchDraftKey("v1")).toBe(`${DRAFT_PREFIX}v1-batch`);
    expect(backfillDraftKey("car1")).toBe(`${DRAFT_PREFIX}backfill-car1`);
  });

  it("comes back while it started from the same values and holds something new", () => {
    const stored = readDraft<BatchDraft>(storedDraft(empty, typed, 1))!;
    expect(restorableBatch(stored, { initial: empty, current: items, names })).toBe(true);
    expect(restorableBatch(readDraft<BatchDraft>(storedDraft(empty, empty, 1))!, { initial: empty, current: items, names })).toBe(false);
    // The zlecenie's values changed since (another starting point): not this draft.
    const changed = { ...empty, shared: { ...empty.shared, vatRate: "8" } };
    expect(restorableBatch(stored, { initial: changed, current: items, names })).toBe(false);
  });

  it("every way into one zlecenie shares one draft: a quick-add chip brings it back with its pozycja ticked in", () => {
    // Typed on "Dodaj pozycje": fluid + oil with a price. Stored against the base (no ?akcja line).
    const typedPriced = updateLine(typed, "a-a2", { labourNet: "100" });
    const stored = readDraft<BatchDraft>(storedDraft(batchBase(empty), typedPriced, 1))!;
    // Then a "+ Mycie podwozia" chip (?akcja=a3): its form starts with that line ticked.
    const chip = toggleAction(empty, wash);
    expect(batchBase(chip)).toEqual(empty);
    const merge = (d: BatchDraft) => withPreselected(d, chip);
    expect(restorableBatch(stored, { initial: chip, base: batchBase(chip), merge, current: items, names })).toBe(true);
    const back = merge(stored.draft);
    expect(back.lines.map((l) => l.uid)).toEqual(["a-a1", "a-a2", "a-a3"]);
    expect(back.lines[1].labourNet).toBe("100");
    // A chip for a pozycja the draft already has: kept as typed, not doubled.
    const oilChip = toggleAction(empty, oil);
    expect(withPreselected(stored.draft, oilChip).lines.map((l) => [l.uid, l.labourNet])).toEqual([["a-a1", ""], ["a-a2", "100"]]);
    // The chip's line follows "Widoczne dla klienta" of the draft.
    expect(withPreselected(setAllVisible(stored.draft, false), chip).lines[2].visible).toBe(false);

    // The other way round: typed after a chip, back through plain "Dodaj pozycje".
    const fromChip = readDraft<BatchDraft>(storedDraft(batchBase(chip), toggleAction(chip, fluid), 1))!;
    expect(restorableBatch(fromChip, { initial: empty, base: batchBase(empty), merge: (d) => withPreselected(d, empty), current: items, names })).toBe(true);
    // A draft that is just the chip's own pozycja, opened through that chip: nothing new, not offered.
    const onlyChip = readDraft<BatchDraft>(storedDraft(empty, chip, 1))!;
    expect(restorableBatch(onlyChip, { initial: chip, base: batchBase(chip), merge, current: items, names })).toBe(false);
  });

  it("an interrupted save that went through after all is not offered again; one that didn't is", () => {
    const sent = readDraft<BatchDraft>(storedDraft(empty, typed, 1, ["i1"], "b-1"))!;
    expect(sent.batchId).toBe("b-1");
    expect(restorableBatch(sent, { initial: empty, current: items, names })).toBe(true);
    expect(restorableBatch(sent, { initial: empty, current: [...items, { id: "i2", name: "Płyn hamulcowy" }], names })).toBe(false);
    // Someone else's new pozycja with another name: still offered.
    expect(restorableBatch(sent, { initial: empty, current: [...items, { id: "i3", name: "Geometria" }], names })).toBe(true);
    // A historic entry form (no names): any new entry means it was saved.
    expect(restorableBatch(sent, { initial: empty, current: [{ id: "e1", name: "" }, ...items], names: () => [] })).toBe(false);
  });
});
