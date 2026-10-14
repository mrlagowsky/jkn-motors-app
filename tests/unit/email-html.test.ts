import { describe, expect, it } from "vitest";
import { renderEmailHtml } from "@/server/messaging/email-html";

describe("branded email", () => {
  const html = renderEmailHtml({
    subject: "Twoje konto JKN Motors jest gotowe",
    text: "Cześć <Jan>, założyliśmy konto.\n\nAktywuj konto: https://app.example/aktywacja?t=abc\n\nLink jest ważny 7 dni.",
    footerLines: ["JKN Motors", "Kasztanowa 34"],
  });

  it("turns a 'Label: URL' paragraph into the red button", () => {
    expect(html).toContain('href="https://app.example/aktywacja?t=abc"');
    expect(html).toMatch(/background:#C8102E[^>]*>Aktywuj konto<\/a>/);
  });
  it("escapes text", () => {
    expect(html).toContain("Cześć &lt;Jan&gt;");
    expect(html).not.toContain("<Jan>");
  });
  it("uses the white logo on a dark header", () => {
    expect(html).toContain("jkn-logo-pelne-biale-1600px.png");
    expect(html).toContain("background:#0A0A0B");
  });
});
