import { expect, test } from "@playwright/test";
import { helpers } from "./db";
import { customerSignIn, newPhone, staffSignIn } from "./flows";

/**
 * Phase 3 (Release 2, chosen by the owner): online quotes and booking.
 * The worker does not run here; messages are read from the outbox.
 */
test.describe.configure({ mode: "serial" });

test.beforeEach(async () => {
  const h = await helpers();
  await h.resetDb();
});

test.afterAll(async () => {
  const { stopProducer } = await import("@/server/jobs/boss");
  await stopProducer();
});

const INTAKE = ["Pokrowce na fotele", "Folia na kierownicę", "Rękawiczki"];

test("Quotes: sent from the visit, accepted in the app (R1 recorded, repair starts); extra work rejected becomes a call-back", async ({ page, browser }) => {
  const h = await helpers();
  const { db } = await import("@/server/db/client");
  const { outboundMessages } = await import("@/server/db/schema/messaging");
  const { eq } = await import("drizzle-orm");
  const kuba = await h.createStaff({ email: "kuba@e2e.test", role: "admin", firstName: "Kuba" });
  const marcin = await h.createCustomerRow({ phone: "+48600100300", email: "marcin@e2e.test", firstName: "Marcin" });
  const { createVehicle } = await import("@/server/vehicles/service");
  const { vehicle } = await createVehicle(h.actorFor(kuba), marcin.id, { make: "Porsche", model: "911", origin: "eu", plate: "WX 30001" });
  const { changeStatus, checkIn, setDiagnosisNoVideoReason } = await import("@/server/visits/service");
  const { addItem } = await import("@/server/visits/items");
  const A = h.actorFor(kuba);
  const visit = await checkIn(A, vehicle.id, { mileage: { value: 61000, unit: "km" }, intakeChecked: INTAKE });
  await changeStatus(A, visit.id, "diagnosing");
  await setDiagnosisNoVideoReason(A, visit.id, "Zużycie widać gołym okiem");
  await addItem(A, visit.id, { name: "Klocki i tarcze przód", kind: "replaced", labourNetGrosze: 30000, partsNetGrosze: 90000, performedBy: null });

  // Kuba follows the next step to the quote and sends it.
  await staffSignIn(page, "kuba@e2e.test", kuba.id);
  await page.goto(`/wizyty/${visit.id}`);
  await page.getByRole("link", { name: "→ Wyślij wycenę klientowi" }).click();
  await expect(page).toHaveURL(/tab=pozycje/);
  await page.getByLabel("Wiadomość do klienta (opcjonalnie)").fill("Hamulce do wymiany od razu.");
  await page.getByRole("button", { name: "Wyślij wycenę klientowi" }).click();
  await expect(page.getByText("Czeka na decyzję klienta — pozycji nie da się teraz zmienić.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Edytuj" })).toHaveCount(0);

  // Signed out, the link from the message shows that a quote waits — no amounts.
  const [sent] = await db.select().from(outboundMessages).where(eq(outboundMessages.templateKey, "quote_ready"));
  const reader = await newPhone(browser);
  await reader.page.goto(h.linkIn(sent.bodyRendered)!);
  await expect(reader.page.getByRole("link", { name: "Zaloguj się, aby zdecydować" })).toBeVisible();
  await expect(reader.page.getByText(/1\s476,00/)).toHaveCount(0);
  await reader.ctx.close();

  // Marcin accepts in the app.
  const customer = await newPhone(browser);
  await customerSignIn(customer.page, "600 100 300");
  await customer.page.goto(`/garaz/${vehicle.id}/wizyty/${visit.id}`);
  await expect(customer.page.getByText("Wycena do akceptacji")).toBeVisible();
  await expect(customer.page.getByText("Hamulce do wymiany od razu.")).toBeVisible();
  await expect(customer.page.getByText(/1\s476,00\s*zł/).first()).toBeVisible();
  await customer.page.getByRole("button", { name: "Akceptuję" }).click();
  await expect(customer.page.getByText(/Wycena zaakceptowana/)).toBeVisible();

  // R1 came from the app; the repair started.
  await page.goto(`/wizyty/${visit.id}`);
  await expect(page.getByText(/Zaakceptowana przez klienta w aplikacji/)).toBeVisible();
  await expect(page.locator("header").getByText("Naprawa w toku")).toBeVisible();

  // Extra work found during the repair goes out as an additional quote.
  await addItem(A, visit.id, { name: "Tuleje wahacza", kind: "replaced", labourNetGrosze: 40000, partsNetGrosze: 20000, extraApproval: { method: "quote" } });
  await page.goto(`/wizyty/${visit.id}?tab=pozycje`);
  await page.getByLabel("Powód").fill("Pęknięta tuleja — stąd stuki.");
  await page.getByRole("button", { name: "Wyślij wycenę dodatkową" }).click();
  await expect(page.getByText(/czeka na decyzję klienta\./)).toBeVisible();

  // Marcin says no, with a note.
  customer.page.on("dialog", (d) => void d.accept());
  await customer.page.reload();
  await expect(customer.page.getByText("Pęknięta tuleja — stąd stuki.")).toBeVisible();
  await customer.page.locator("summary", { hasText: "Odrzucam" }).click();
  await customer.page.getByLabel("Dlaczego? (opcjonalnie)").fill("Zrobię przy następnej wizycie");
  await customer.page.getByRole("button", { name: "Odrzucam" }).click();
  await expect(customer.page.getByText(/Wycena odrzucona/)).toBeVisible();
  await customer.ctx.close();

  // The item is declined (not done, not billed) and the team has a call-back.
  await page.goto(`/wizyty/${visit.id}?tab=pozycje`);
  await expect(page.getByText("Klient odrzucił — nie wykonujemy")).toBeVisible();
  await page.goto("/do-kontaktu?tab=prosby");
  await page.getByRole("link", { name: /Wycena odrzucona — zadzwoń/ }).click();
  await expect(page.getByText("Zrobię przy następnej wizycie")).toBeVisible();
  await expect(page.getByRole("link", { name: "Otwórz wycenę" })).toHaveAttribute("href", `/wizyty/${visit.id}?tab=pozycje#wycena`);
});
