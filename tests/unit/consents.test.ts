import { describe, expect, it } from "vitest";
import pl from "../../messages/pl.json";
import { CONSENTS_SHOWN, CUSTOMER_TOGGLES, readConsentChoices, toggleState } from "@/lib/consents";
import { consents } from "@/server/db/schema";

function formWith(entries: [string, string][]) {
  const form = new FormData();
  for (const [k, v] of entries) form.append(k, v);
  return form;
}

describe("consent toggles (spec §3)", () => {
  it("are consent types the database knows, each with a label and a hint", () => {
    for (const toggle of CUSTOMER_TOGGLES) {
      expect(consents.type.enumValues).toContain(toggle);
      const labels = (pl.consents as Record<string, { label: string; hint: string }>)[toggle];
      expect(labels?.label, toggle).toBeTruthy();
      expect(labels?.hint, toggle).toBeTruthy();
    }
  });

  it("read only the toggles the form showed: an unchecked one is off, one never shown stays unchanged", () => {
    const form = formWith([
      [CONSENTS_SHOWN, "service_reminders"],
      [CONSENTS_SHOWN, "marketing_sms"],
      ["service_reminders", "on"],
    ]);
    expect(readConsentChoices(form)).toEqual({ service_reminders: true, marketing_sms: false });
  });

  it("read nothing from a form without markers (a stale page can't withdraw consents)", () => {
    expect(readConsentChoices(formWith([["service_reminders", "on"], ["media_use", "on"]]))).toEqual({});
  });

  it("support a field prefix (staff phone: consent_…) and ignore unknown markers", () => {
    const form = formWith([
      ...CUSTOMER_TOGGLES.map((t) => [CONSENTS_SHOWN, t] as [string, string]),
      [CONSENTS_SHOWN, "terms"],
      ["consent_media_use", "on"],
      ["media_use", "on"],
    ]);
    expect(readConsentChoices(form, "consent_")).toEqual({
      service_reminders: false,
      marketing_sms: false,
      marketing_email: false,
      media_use: true,
    });
  });

  it("pre-fill forms from the stored state", () => {
    const state = {
      service_reminders: { granted: true },
      marketing_sms: { granted: false },
      marketing_email: { granted: false },
      media_use: { granted: true },
    };
    expect(toggleState(state)).toEqual({ service_reminders: true, marketing_sms: false, marketing_email: false, media_use: true });
  });
});
