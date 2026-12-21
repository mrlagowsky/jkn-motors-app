import { describe, expect, it } from "vitest";
import pl from "../../messages/pl.json";
import { homePathFor } from "@/server/auth/proxy-rules";
import { compareTasks, NEXT_STEP_KEYS, nextStepFor, type TaskFacts, type TaskOrderFacts } from "@/server/visits/rules";

/** Workshop view task list (owner feedback 26.11.2026, F13): next step and order. */

const base: TaskFacts = {
  status: "checked_in",
  protected: true,
  hasScopeApproval: false,
  diagnosed: false,
  hasDiagnosisVideo: false,
  hasNoVideoReason: false,
  pendingItems: 0,
};
const all = { canQc: true, canClose: true };
const step = (f: Partial<TaskFacts>, caps = all) => nextStepFor({ ...base, ...f }, caps);

describe("nextStepFor", () => {
  it("R7 first: an unprotected car is protected before any work", () => {
    expect(step({ protected: false })).toEqual({ step: "protect", actionable: true });
    expect(step({ status: "diagnosing", protected: false })).toEqual({ step: "protect", actionable: true });
    expect(step({ status: "in_progress", protected: false, hasScopeApproval: true })).toEqual({ step: "protect", actionable: true });
  });

  it("a protected car just checked in can start", () => {
    expect(step({})).toEqual({ step: "start", actionable: true });
  });

  it("a car whose quote was accepted waits checked in, with the repair as the next step (owner 22.12.2026)", () => {
    expect(step({ hasScopeApproval: true, diagnosed: true, hasNoVideoReason: true })).toEqual({ step: "startRepair", actionable: true });
    expect(step({ hasScopeApproval: true, protected: false })).toEqual({ step: "protect", actionable: true });
  });

  it("R3 then R1 while diagnosing", () => {
    expect(step({ status: "diagnosing", diagnosed: true })).toEqual({ step: "diagnosisVideo", actionable: true });
    expect(step({ status: "diagnosing", diagnosed: true, hasDiagnosisVideo: true })).toEqual({ step: "awaitScope", actionable: true });
    expect(step({ status: "diagnosing", diagnosed: true, hasNoVideoReason: true })).toEqual({ step: "awaitScope", actionable: true });
    expect(step({ status: "diagnosing", diagnosed: true, hasDiagnosisVideo: true, hasScopeApproval: true })).toEqual({ step: "startRepair", actionable: true });
  });

  it("an open quote and missing parts are waits, not tasks", () => {
    expect(step({ status: "quote_pending" })).toEqual({ step: "awaitQuote", actionable: false });
    expect(step({ status: "waiting_parts" })).toEqual({ step: "awaitParts", actionable: false });
    expect(step({ status: "on_hold" })).toEqual({ step: "onHold", actionable: false });
  });

  it("R2: work goes on, but the quality check waits for the customer's decision", () => {
    expect(step({ status: "in_progress", hasScopeApproval: true })).toEqual({ step: "work", actionable: true });
    expect(step({ status: "in_progress", hasScopeApproval: true, pendingItems: 2 })).toEqual({ step: "awaitExtra", actionable: false });
  });

  it("R4: the quality check for whoever may do it, a wait for the others", () => {
    expect(step({ status: "quality_check" })).toEqual({ step: "doQc", actionable: true });
    expect(step({ status: "quality_check" }, { canQc: false, canClose: true })).toEqual({ step: "awaitQc", actionable: false });
  });

  it("handover with records.close, otherwise the car waits for pick-up", () => {
    expect(step({ status: "ready" })).toEqual({ step: "handover", actionable: true });
    expect(step({ status: "ready" }, { canQc: true, canClose: false })).toEqual({ step: "awaitPickup", actionable: false });
  });

  describe("without diagnosis and quality check (owner feedback 15.12.2026, the default)", () => {
    const simple = { diagnosis: false, qualityCheck: false };
    const s = (f: Partial<TaskFacts>, caps = all) => nextStepFor({ ...base, ...f }, caps, simple);

    it("a checked-in car goes from protection and the customer's approval straight to the repair", () => {
      expect(s({ protected: false })).toEqual({ step: "protect", actionable: true });
      expect(s({})).toEqual({ step: "awaitScope", actionable: true });
      expect(s({ hasScopeApproval: true })).toEqual({ step: "startRepair", actionable: true });
    });

    it("a car left in diagnosis needs no video (R3 is off with the step)", () => {
      expect(s({ status: "diagnosing", diagnosed: true, hasScopeApproval: true })).toEqual({ step: "startRepair", actionable: true });
    });

    it("the repair ends with 'finish' (straight to ready), still after R2", () => {
      expect(s({ status: "in_progress", hasScopeApproval: true })).toEqual({ step: "finish", actionable: true });
      expect(s({ status: "in_progress", hasScopeApproval: true, pendingItems: 1 })).toEqual({ step: "awaitExtra", actionable: false });
      expect(s({ status: "quality_check" }, { canQc: false, canClose: true })).toEqual({ step: "finish", actionable: true });
    });
  });

  it("every step has a title and a hint in pl.json", () => {
    const wv = pl.workshopView as unknown as { next: Record<string, string>; nextHint: Record<string, string> };
    for (const k of NEXT_STEP_KEYS) {
      expect(wv.next[k], `workshopView.next.${k}`).toBeTruthy();
      expect(wv.nextHint[k], `workshopView.nextHint.${k}`).toBeTruthy();
    }
    expect(Object.keys(wv.next).sort()).toEqual([...NEXT_STEP_KEYS].sort());
    expect(Object.keys(wv.nextHint).sort()).toEqual([...NEXT_STEP_KEYS].sort());
  });
});

describe("compareTasks", () => {
  const today = "2026-11-26";
  const at = (h: number) => new Date(Date.UTC(2026, 10, 20, h));
  const task = (status: TaskOrderFacts["status"], eta: string | null, hour: number): TaskOrderFacts & { id: string } => ({
    id: `${status}-${eta}-${hour}`,
    status,
    eta,
    checkedInAt: at(hour),
  });
  const order = (list: (TaskOrderFacts & { id: string })[], canQc = true) =>
    [...list].sort((a, b) => compareTasks(a, b, { today, canQc })).map((t) => t.id);

  it("ranks by status: repair, diagnosis, QC, waiting to start, on hold, parts, quote, ready", () => {
    const list = [
      task("ready", null, 1),
      task("quote_pending", null, 1),
      task("waiting_parts", null, 1),
      task("on_hold", null, 1),
      task("checked_in", null, 1),
      task("quality_check", null, 1),
      task("diagnosing", null, 1),
      task("in_progress", null, 1),
    ];
    expect(order(list)).toEqual([
      "in_progress-null-1",
      "diagnosing-null-1",
      "quality_check-null-1",
      "checked_in-null-1",
      "on_hold-null-1",
      "waiting_parts-null-1",
      "quote_pending-null-1",
      "ready-null-1",
    ]);
  });

  it("without the QC capability a car in quality check drops next to the quote waits", () => {
    const list = [task("quality_check", null, 1), task("waiting_parts", null, 1), task("ready", null, 1)];
    expect(order(list, false)).toEqual(["waiting_parts-null-1", "quality_check-null-1", "ready-null-1"]);
  });

  it("within a status: overdue first, then the earliest ETA, no ETA last, then the earliest check-in", () => {
    const list = [
      task("in_progress", null, 1),
      task("in_progress", "2026-11-30", 1),
      task("in_progress", "2026-11-27", 3),
      task("in_progress", "2026-11-27", 2),
      task("in_progress", "2026-11-24", 5),
      task("in_progress", null, 0),
    ];
    expect(order(list)).toEqual([
      "in_progress-2026-11-24-5",
      "in_progress-2026-11-27-2",
      "in_progress-2026-11-27-3",
      "in_progress-2026-11-30-1",
      "in_progress-null-0",
      "in_progress-null-1",
    ]);
  });
});

describe("home screen after sign-in", () => {
  it("customers → Garaż, the workshop view → Zadania, admins and the office → Szukaj", () => {
    expect(homePathFor({ role: "customer", capabilities: [] })).toBe("/garaz");
    expect(homePathFor({ role: "employee", capabilities: ["costs.view", "records.close"] })).toBe("/zadania");
    expect(homePathFor({ role: "employee", capabilities: ["customers.view"] })).toBe("/szukaj");
    // customers.create implies the office view.
    expect(homePathFor({ role: "employee", capabilities: ["customers.create"] })).toBe("/szukaj");
    expect(homePathFor({ role: "admin", capabilities: [] })).toBe("/szukaj");
  });
});
