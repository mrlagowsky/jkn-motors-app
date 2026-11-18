import { describe, expect, it } from "vitest";
import { transitionBlocker, type TransitionFacts } from "@/server/visits/rules";

const INTAKE = ["Pokrowce na fotele", "Folia na kierownicę", "Rękawiczki"];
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
