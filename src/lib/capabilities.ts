/**
 * Per-employee capability keys and presets (build spec §2), shared by the
 * rules (src/server/authz/capabilities.ts) and the team form. Client-safe.
 */
export const CAPABILITIES = [
  /**
   * Office view (owner feedback 26.11.2026): customers' names, phones and e-mails,
   * the customer card, Do kontaktu, Terminarz. Employees without it work in the
   * simple workshop view (first names only). Admins always have it.
   */
  "customers.view",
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

/**
 * Capabilities that come with another one: you can't edit costs you can't see,
 * nor create, mark VIP or text a customer whose details you can't see.
 */
export const CAPABILITY_IMPLIES: Partial<Record<Capability, readonly Capability[]>> = {
  "costs.edit": ["costs.view"],
  "customers.create": ["customers.view"],
  "customers.vip": ["customers.view"],
  "sms.send": ["customers.view"],
};

function isKnownCapability(value: string): value is Capability {
  return (CAPABILITIES as readonly string[]).includes(value);
}

/** The stored keys plus everything they imply (unknown keys dropped), in CAPABILITIES order. */
export function effectiveCapabilities(caps: readonly string[]): Capability[] {
  const set = new Set<Capability>(caps.filter(isKnownCapability));
  for (const cap of [...set]) for (const implied of CAPABILITY_IMPLIES[cap] ?? []) set.add(implied);
  return CAPABILITIES.filter((c) => set.has(c));
}

/**
 * The simple workshop view: an employee without the office capability
 * customers.view (directly or implied). Admins and customers never are.
 */
export function isWorkshopView(user: { role: string; capabilities: readonly string[] }): boolean {
  return user.role === "employee" && !effectiveCapabilities(user.capabilities).includes("customers.view");
}

/** [PROPOZYCJA] "Warsztat" (mechanic), the default for a new employee: workshop view, prices, handover, QC. */
export const DEFAULT_EMPLOYEE_CAPABILITIES: Capability[] = ["costs.view", "costs.edit", "records.close", "quality.check"];

/**
 * [PROPOZYCJA] "Asystent / wideo": workshop view without costs and without the
 * final quality check (an experienced person checks their work).
 */
export const ASSISTANT_CAPABILITIES: Capability[] = ["records.close"];

/** @deprecated Alias of ASSISTANT_CAPABILITIES (pre-1.1 name). */
export const NO_COSTS_CAPABILITIES: Capability[] = ASSISTANT_CAPABILITIES;

/** [PROPOZYCJA] "Biuro / kierownik": everything except editing closed records. */
export const OFFICE_CAPABILITIES: Capability[] = CAPABILITIES.filter((c) => c !== "records.edit_closed");
