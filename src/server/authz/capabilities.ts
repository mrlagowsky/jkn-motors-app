/**
 * Per-employee capabilities (build spec §2). Admins implicitly hold all of them.
 * Customers hold none: their access is scoped by ownership instead.
 * The keys, implications and presets live in src/lib/capabilities.ts (shared with the team form).
 */
import { CAPABILITIES, effectiveCapabilities, type Capability } from "@/lib/capabilities";

export {
  ASSISTANT_CAPABILITIES,
  CAPABILITIES,
  CAPABILITY_IMPLIES,
  DEFAULT_EMPLOYEE_CAPABILITIES,
  effectiveCapabilities,
  isWorkshopView,
  NO_COSTS_CAPABILITIES,
  OFFICE_CAPABILITIES,
  type Capability,
} from "@/lib/capabilities";

export function isCapability(value: string): value is Capability {
  return (CAPABILITIES as readonly string[]).includes(value);
}

export type Role = "customer" | "employee" | "admin";

/** Checks the effective set: a stored capability also grants what it implies (CAPABILITY_IMPLIES). */
export function hasCapability(
  user: { role: Role; capabilities: readonly string[] },
  cap: Capability,
): boolean {
  if (user.role === "admin") return true;
  if (user.role !== "employee") return false;
  return effectiveCapabilities(user.capabilities).includes(cap);
}

/** The stored set is always closed under CAPABILITY_IMPLIES (e.g. costs.edit → costs.view). */
export function normalizeCapabilities(caps: readonly string[]): Capability[] {
  return effectiveCapabilities(caps);
}
