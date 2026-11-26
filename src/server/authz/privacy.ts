/**
 * Customer-data privacy for the simple workshop view (owner feedback 26.11.2026,
 * decision 3): an employee without capability customers.view sees a customer's
 * FIRST NAME only — never the surname, phone, e-mail or company — and colleagues
 * by first name. Admins and office employees see everything.
 *
 * Masking happens in src/server/** before a query result is returned, so neither
 * RSC props nor server-action results can carry the hidden fields.
 */
import { isWorkshopView } from "@/lib/capabilities";
import type { Actor } from "./actor";
import { assertCapability, isStaff } from "./actor";

/** True for admins and office employees (customers.view, directly or implied). */
export function seesCustomerData(actor: Actor): boolean {
  return isStaff(actor) && !isWorkshopView(actor.user);
}

/** Office-only functions (customer card, search by name, Do kontaktu…): forbidden {capability: customers.view}. */
export function assertCustomerData(actor: Actor): void {
  assertCapability(actor, "customers.view");
}

type PersonFields = {
  firstName?: string | null;
  lastName?: string | null;
  phone?: string | null;
  email?: string | null;
  companyName?: string | null;
};

/**
 * Keeps firstName and blanks the rest in the workshop view: lastName → "",
 * phone/email/companyName → null. Unchanged for the office view. Only the
 * fields present on the object are touched.
 */
export function maskPerson<T extends PersonFields>(actor: Actor, person: T): T {
  if (seesCustomerData(actor)) return person;
  const out = { ...person };
  if ("lastName" in out) (out as PersonFields).lastName = "";
  if ("phone" in out) (out as PersonFields).phone = null;
  if ("email" in out) (out as PersonFields).email = null;
  if ("companyName" in out) (out as PersonFields).companyName = null;
  return out;
}

/** A colleague's display name: first name only in the workshop view, full name otherwise. */
export function staffName(actor: Actor, u: { firstName: string; lastName?: string | null }): string {
  if (!seesCustomerData(actor)) return u.firstName.trim();
  return `${u.firstName} ${u.lastName ?? ""}`.trim();
}

/** The surname as the viewer may see it ("" in the workshop view). */
export function visibleLastName(actor: Actor, lastName: string | null | undefined): string {
  return seesCustomerData(actor) ? (lastName ?? "") : "";
}
