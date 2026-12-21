import { describe, expect, it } from "vitest";
import {
  afterWithdrawnQuote,
  allowedTargets,
  formatVisitNumber,
  FULL_FLOW,
  parseVisitNumberQuery,
  pickableTargets,
  transitionBlocker,
  type TransitionFacts,
} from "@/server/visits/rules";

const INTAKE = ["Pokrowce na fotele", "Folia na kierownicę", "Dywaniki ochronne"];
/** Protected, scope approved, no diagnosis video or reason. */
const base: Omit<TransitionFacts, "from" | "to"> = {
  requiredIntake: INTAKE,
  checkedIntake: INTAKE,
  hasScopeApproval: true,
  hasDiagnosisVideo: false,
  hasNoVideoReason: false,
};

describe("visit rules judged from facts, not the status the car leaves (build spec §4)", () => {
  it("R7: no work in any status without the protection — also after 'Wstrzymane'; parking or cancelling is fine", () => {
    const bare = { ...base, checkedIntake: [] };
    expect(transitionBlocker({ ...bare, from: "checked_in", to: "diagnosing" })).toBe("rule_r7_protection");
    expect(transitionBlocker({ ...bare, from: "on_hold", to: "diagnosing" })).toBe("rule_r7_protection");
    expect(transitionBlocker({ ...bare, from: "on_hold", to: "in_progress" })).toBe("rule_r7_protection");
    expect(transitionBlocker({ ...bare, from: "on_hold", to: "waiting_parts" })).toBe("rule_r7_protection");
    expect(transitionBlocker({ ...bare, from: "on_hold", to: "quote_pending", via: "quote" })).toBe("rule_r7_protection");
    expect(transitionBlocker({ ...bare, from: "checked_in", to: "on_hold" })).toBeNull();
    expect(transitionBlocker({ ...bare, from: "on_hold", to: "cancelled" })).toBeNull();
  });

  it("R3: a diagnosed car moves on only with the video or a reason — also after 'Wstrzymane'", () => {
    expect(transitionBlocker({ ...base, from: "diagnosing", to: "in_progress" })).toBe("rule_r3_diagnosis_video");
    expect(transitionBlocker({ ...base, from: "diagnosing", to: "on_hold" })).toBeNull();
    expect(transitionBlocker({ ...base, from: "on_hold", to: "in_progress", diagnosed: true })).toBe("rule_r3_diagnosis_video");
    expect(transitionBlocker({ ...base, from: "on_hold", to: "waiting_parts", diagnosed: true })).toBe("rule_r3_diagnosis_video");
    expect(transitionBlocker({ ...base, from: "on_hold", to: "quote_pending", via: "quote", diagnosed: true })).toBe("rule_r3_diagnosis_video");
    expect(transitionBlocker({ ...base, from: "on_hold", to: "in_progress", diagnosed: true, hasNoVideoReason: true })).toBeNull();
    expect(transitionBlocker({ ...base, from: "on_hold", to: "in_progress", diagnosed: true, hasDiagnosisVideo: true })).toBeNull();
    // A simple job never diagnosed (an oil change) doesn't owe a video.
    expect(transitionBlocker({ ...base, from: "on_hold", to: "in_progress" })).toBeNull();
  });

  it("R1 still guards the repair after the other rules", () => {
    expect(transitionBlocker({ ...base, hasScopeApproval: false, from: "on_hold", to: "in_progress" })).toBe("rule_r1_scope_approval");
  });
});

describe("statuses without diagnosis and quality check (owner feedback 15.12.2026)", () => {
  const flow = { diagnosis: false, qualityCheck: false };

  it("lists no 'Diagnoza w toku' or 'Kontrola jakości'; the repair finishes straight to ready", () => {
    expect(allowedTargets("checked_in", flow)).not.toContain("diagnosing");
    expect(allowedTargets("in_progress", flow)).toContain("ready");
    expect(allowedTargets("in_progress", flow)).not.toContain("quality_check");
    // A car left in a check from before the switch can still be finished.
    expect(allowedTargets("quality_check", flow)).toContain("ready");
    expect(pickableTargets("in_progress", flow)).toContain("ready");
    expect(pickableTargets("in_progress", FULL_FLOW)).not.toContain("ready");
  });

  it("moves to ready without the check, still after R2; R3 is off with its step", () => {
    expect(transitionBlocker({ ...base, flow, from: "in_progress", to: "ready" })).toBeNull();
    expect(transitionBlocker({ ...base, flow, from: "in_progress", to: "ready", pendingItems: 1 })).toBe("rule_r2_pending");
    expect(transitionBlocker({ ...base, flow, from: "checked_in", to: "diagnosing" })).toBe("transition_not_allowed");
    expect(transitionBlocker({ ...base, flow, from: "diagnosing", to: "in_progress" })).toBeNull();
    expect(transitionBlocker({ ...base, from: "in_progress", to: "ready" })).toBe("transition_not_allowed");
  });

  it("a withdrawn initial quote leaves the car checked in without the diagnosis step", () => {
    expect(afterWithdrawnQuote(flow)).toBe("checked_in");
    expect(afterWithdrawnQuote(FULL_FLOW)).toBe("diagnosing");
  });
});

describe("order numbers N/YYYY (owner feedback 26.11.2026)", () => {
  it("formats without padding", () => {
    expect(formatVisitNumber(2026, 15)).toBe("15/2026");
    expect(formatVisitNumber(2027, 1)).toBe("1/2027");
  });

  it("recognises an order number typed into a search", () => {
    expect(parseVisitNumberQuery("15/2026")).toEqual({ number: "15/2026" });
    expect(parseVisitNumberQuery(" nr 15 / 2026")).toEqual({ number: "15/2026" });
    expect(parseVisitNumberQuery("Nr. 015/2026")).toEqual({ number: "15/2026" });
    expect(parseVisitNumberQuery("zlecenie 3/2026")).toEqual({ number: "3/2026" });
  });

  it("recognises the pre-1.1 format, re-padded for previous_number", () => {
    expect(parseVisitNumberQuery("JKN-2026-0003")).toEqual({ previous: "JKN-2026-0003" });
    expect(parseVisitNumberQuery("jkn-2026-3")).toEqual({ previous: "JKN-2026-0003" });
    expect(parseVisitNumberQuery("jkn20263")).toEqual({ previous: "JKN-2026-0003" });
    expect(parseVisitNumberQuery("nr JKN-2025-0120")).toEqual({ previous: "JKN-2025-0120" });
  });

  it("anything else is not an order number", () => {
    for (const q of ["WX 12345", "Porsche 911", "2026", "15", "0/2026", "15/26", "jkn", ""]) expect(parseVisitNumberQuery(q), q).toBeNull();
  });
});
