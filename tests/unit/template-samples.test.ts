import { describe, expect, it } from "vitest";
import { smsInfo } from "@/lib/sms";
import { previewTemplate, SAMPLE_VARS } from "@/lib/template-check";
import { placeholdersOf, TEMPLATE_DEFAULTS } from "@/server/messaging/template-defaults";

describe("template preview in admin (spec §9)", () => {
  it("has a sample value for every placeholder a built-in template uses", () => {
    for (const t of TEMPLATE_DEFAULTS) {
      for (const p of placeholdersOf(`${t.subject ?? ""} ${t.bodyPl}`)) {
        expect(SAMPLE_VARS[p], `{${p}} in ${t.key}:${t.channel}`).toBeTruthy();
      }
    }
  });

  it("previews quotes with an amount and keeps optional segments that have a value", () => {
    const quote = TEMPLATE_DEFAULTS.find((t) => t.key === "quote_ready" && t.channel === "sms")!;
    const body = previewTemplate(null, quote.bodyPl).body;
    expect(body).toContain("1 234,56 zł");
    expect(body).not.toMatch(/\{[\p{L}_]+\}/u);
    // The part counter counts the real-looking text, not "{kwota}".
    expect(smsInfo(body).units).toBeGreaterThan(smsInfo(quote.bodyPl).units);
    const cancelled = TEMPLATE_DEFAULTS.find((t) => t.key === "appointment_cancelled" && t.channel === "sms")!;
    expect(previewTemplate(null, cancelled.bodyPl).body).toContain("luz na wahaczu.");
  });
});
