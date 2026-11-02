/**
 * Per-employee capability keys and presets (build spec §2), shared by the
 * rules (src/server/authz/capabilities.ts) and the team form. Client-safe.
 */
export const CAPABILITIES = [
  "customers.create",
  "customers.vip",
  "costs.view",
  "costs.edit",
  "sms.send",
  "records.close",
  "records.edit_closed",
  /** R4 (owner, 02.11.2026): the final quality check is done by an experienced person. */
  "quality.check",
] as const;

export type Capability = (typeof CAPABILITIES)[number];

/** [PROPOZYCJA] default set for a new employee. */
export const DEFAULT_EMPLOYEE_CAPABILITIES: Capability[] = [
  "customers.create",
  "customers.vip",
  "costs.view",
  "costs.edit",
  "sms.send",
  "records.close",
  "quality.check",
];

/**
 * [PROPOZYCJA] assistants and the video operator: default set without costs
 * and without the final quality check (an experienced person checks their work).
 */
export const NO_COSTS_CAPABILITIES: Capability[] = DEFAULT_EMPLOYEE_CAPABILITIES.filter(
  (c) => c !== "costs.view" && c !== "costs.edit" && c !== "quality.check",
);
