import { describe, expect, it } from "vitest";
import pl from "../../messages/pl.json";
import { STATUS_KEYS } from "@/app/(staff)/admin/ustawienia/fields";
import { BOOKING_SERVICES } from "@/lib/booking";
import { CAPABILITIES } from "@/lib/capabilities";
import { CUSTOMER_TIMELINE, STATUS_LABELS_PL, STATUS_TONE, VISIT_STATUSES, type VisitStatus } from "@/lib/statuses";
import { visitStatus } from "@/server/db/schema";
import type { DomainErrorCode } from "@/server/errors";
import { TIMELINE, TRANSITIONS, type VisitStatus as RulesVisitStatus } from "@/server/visits/rules";

/**
 * Message keys built at runtime (`t(\`statuses.${s}\`)`, `t(\`errors.${code}\`)` …)
 * aren't checked by the compiler: every member of each family needs its key.
 */

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
// The client-safe list, the status machine and the database enum name the same statuses (compile-time).
const _sameAsRules: Same<VisitStatus, RulesVisitStatus> = true;
const _sameAsEnum: Same<VisitStatus, (typeof visitStatus.enumValues)[number]> = true;

/** Every DomainError code; `satisfies` fails to compile when one is added or removed. */
const DOMAIN_ERROR_CODES = {
  forbidden: true,
  not_found: true,
  validation: true,
  duplicate_phone: true,
  duplicate_email: true,
  last_admin: true,
  step_up_required: true,
  invalid_state: true,
  rate_limited: true,
  vin_registered: true,
  visit_locked: true,
  reason_required: true,
  rule_r1_scope_approval: true,
  rule_r2_extra_approval: true,
  rule_r3_diagnosis_video: true,
  rule_r4_quality_check: true,
  rule_r4_not_qualified: true,
  rule_r5_torque: true,
  rule_r6_parts_shown: true,
  rule_r7_protection: true,
  rule_r8_media_consent: true,
  rule_r8_plates: true,
  transition_not_allowed: true,
  mileage_required: true,
  test_send_required: true,
  no_recipients: true,
  event_full: true,
  rsvp_closed: true,
  rule_r2_pending: true,
  quote_open_locked: true,
  quote_not_open: true,
  quote_expired: true,
  quote_empty: true,
  booking_disabled: true,
  slot_unavailable: true,
  too_late_to_change: true,
  vehicle_no_owner: true,
  vin_ownerless: true,
  quote_no_price: true,
  interval_required: true,
  interval_seasonal: true,
  mileage_below_last: true,
  lines_required: true,
  too_many_lines: true,
  duplicate_line: true,
  batch_already_saved: true,
} satisfies Record<DomainErrorCode, true>;

const statuses = pl.statuses as unknown as Record<string, string> & { staff: Record<string, string> };

describe("visit statuses", () => {
  it("one list: the enum, the status machine and the client-safe list agree", () => {
    expect([...VISIT_STATUSES]).toEqual(visitStatus.enumValues);
    expect(Object.keys(TRANSITIONS).sort()).toEqual([...VISIT_STATUSES].sort());
    expect([...CUSTOMER_TIMELINE]).toEqual(TIMELINE);
  });

  it("every status has its label (screens and messages) and a chip tone; no stale labels", () => {
    for (const s of VISIT_STATUSES) {
      expect(statuses[s], `statuses.${s}`).toBeTruthy();
      expect(STATUS_LABELS_PL[s], s).toBe(statuses[s]);
      expect(STATUS_TONE[s], s).toMatch(/^border-/);
    }
    expect(Object.keys(statuses).filter((k) => k !== "staff").sort()).toEqual([...VISIT_STATUSES].sort());
    for (const s of Object.keys(statuses.staff)) expect(VISIT_STATUSES, `statuses.staff.${s}`).toContain(s);
  });

  it("every status is decided for customer notifications (Ustawienia → Powiadomienia o statusie)", () => {
    const notOffered: VisitStatus[] = ["requested", "scheduled", "quote_pending"];
    expect([...STATUS_KEYS, ...notOffered].sort()).toEqual([...VISIT_STATUSES].sort());
  });
});

describe("message key families", () => {
  it("capabilities: a label for each, none for a capability that is gone", () => {
    const labels = pl.admin.capabilities as Record<string, string>;
    for (const cap of CAPABILITIES) expect(labels[cap.replace(".", "_")], cap).toBeTruthy();
    expect(Object.keys(labels).sort()).toEqual(CAPABILITIES.map((c) => c.replace(".", "_")).sort());
  });

  it("booking services: a label for each", () => {
    const labels = pl.bookingServices as Record<string, string>;
    for (const s of BOOKING_SERVICES) expect(labels[s], s).toBeTruthy();
    expect(Object.keys(labels).sort()).toEqual([...BOOKING_SERVICES].sort());
  });

  it("domain errors: a message for every code", () => {
    const messages = pl.errors as Record<string, string>;
    for (const code of Object.keys(DOMAIN_ERROR_CODES)) expect(messages[code], `errors.${code}`).toBeTruthy();
  });
});
