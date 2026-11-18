/**
 * The four consent toggles a customer sets themself (spec §3): on the staff
 * phone handed to them, at activation and in Konto. The one list every
 * consent form renders and the server reads. Client-safe.
 */
export const CUSTOMER_TOGGLES = ["service_reminders", "marketing_sms", "marketing_email", "media_use"] as const;

export type CustomerToggle = (typeof CUSTOMER_TOGGLES)[number];

/** What one consent form decided: only the toggles it showed. */
export type ConsentChoices = Partial<Record<CustomerToggle, boolean>>;

/**
 * Hidden input a consent form renders next to each toggle it shows. An
 * unchecked checkbox sends nothing, so without this marker a toggle the form
 * never showed (a stale page, a form with fewer toggles) would read as "off"
 * and be stored as a withdrawal in the append-only consents table.
 */
export const CONSENTS_SHOWN = "consents_shown";

/** The toggles a submitted consent form showed, read from fields named `${prefix}${toggle}`. */
export function readConsentChoices(form: FormData, prefix = ""): ConsentChoices {
  const shown = new Set(form.getAll(CONSENTS_SHOWN));
  const out: ConsentChoices = {};
  for (const toggle of CUSTOMER_TOGGLES) {
    if (!shown.has(toggle)) continue;
    const v = form.get(`${prefix}${toggle}`);
    out[toggle] = v === "on" || v === "true" || v === "1";
  }
  return out;
}

/** The customer's current consents, to pre-fill a consent form. */
export function toggleState(consents: Record<CustomerToggle, { granted: boolean }>): Record<CustomerToggle, boolean> {
  return Object.fromEntries(CUSTOMER_TOGGLES.map((t) => [t, consents[t].granted])) as Record<CustomerToggle, boolean>;
}
