import { describe, expect, it } from "vitest";
import pl from "../../messages/pl.json";
import { SAMPLE_VARS } from "@/lib/template-check";
import { QUEUES } from "@/server/jobs/queues";
import { DAILY_QUEUES } from "@/server/jobs/schedule";
import { placeholdersOf, TEMPLATE_DEFAULTS } from "@/server/messaging/template-defaults";
import { MESSAGE_TYPES, MILEAGE_REQUEST_TEMPLATE, prefTypeForTemplate } from "@/server/notify/prefs";

describe("mileage question messages (F8)", () => {
  const rows = TEMPLATE_DEFAULTS.filter((t) => t.key === MILEAGE_REQUEST_TEMPLATE);

  it("has an operational SMS, e-mail and push text with only {imię}, {pojazd} and {link}; SMS and e-mail carry the link", () => {
    expect(rows.map((r) => r.channel).sort()).toEqual(["email", "push", "sms"]);
    for (const r of rows) {
      expect(r.kind, r.channel).toBe("operational");
      const used = placeholdersOf(`${r.subject ?? ""} ${r.bodyPl}`);
      for (const p of used) {
        expect(["imię", "pojazd", "link"], `${r.channel}: {${p}}`).toContain(p);
        expect(SAMPLE_VARS[p], p).toBeTruthy();
      }
      if (r.channel !== "push") expect(r.bodyPl, r.channel).toContain("{link}");
      else expect(r.bodyPl).not.toContain("{link}");
    }
    // Not a "reminder_…" key: it stays out of the reminder cap and the catalogue's template list.
    expect(MILEAGE_REQUEST_TEMPLATE.startsWith("reminder_")).toBe(false);
  });

  it("follows its own Konto row ('Pytania o przebieg'); reminders and the rest keep theirs", () => {
    expect(prefTypeForTemplate("mileage_request")).toBe("mileage");
    expect(prefTypeForTemplate("reminder_by_date")).toBe("reminders");
    expect(prefTypeForTemplate("visit_ready")).toBe("progress");
    expect(prefTypeForTemplate(null)).toBe("progress");
    const labels = pl.customer.account.prefsTypes as Record<string, string>;
    for (const type of MESSAGE_TYPES) expect(labels[type], type).toBeTruthy();
    expect(labels.mileage).toBe("Pytania o przebieg");
  });

  it("runs daily with the reminder run and has a label on Stan systemu", () => {
    expect(DAILY_QUEUES).toContain(QUEUES.mileageRequests);
    const jobs = pl.admin.system.jobs as Record<string, string>;
    expect(jobs[QUEUES.mileageRequests.replace(".", "_")]).toBe("Pytania o przebieg");
  });
});
