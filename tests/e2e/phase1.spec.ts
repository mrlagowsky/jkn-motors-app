import { expect, test, type Page } from "@playwright/test";
import { helpers } from "./db";
import { customerSignIn, newPhone, staffSignIn } from "./flows";

/**
 * Phase 1 gate (build spec §15): the digital service book on a phone.
 * Scenarios 2 (visit rules), 3 (media and updates), 5 (isolation) and
 * 6 (SMS counter). The worker does not run here: queued messages are read
 * from outbound_messages, and media processing is invoked directly.
 */
test.describe.configure({ mode: "serial" });

const ALL_CAPS = ["customers.create", "customers.vip", "costs.view", "costs.edit", "sms.send", "records.close"];

/** Admin Kuba, mechanic Bartek, and a customer with a Porsche. */
async function world(opts: { email?: string | null } = {}) {
  const h = await helpers();
  await h.seedCatalog();
  const kuba = await h.createStaff({ email: "kuba@e2e.test", role: "admin", firstName: "Kuba" });
  const bartek = await h.createStaff({ email: "bartek@e2e.test", firstName: "Bartek", capabilities: ALL_CAPS });
  const customer = await h.createCustomerRow({ phone: "+48600800900", email: opts.email === undefined ? "ewa@e2e.test" : opts.email, firstName: "Ewa" });
  const { createVehicle } = await import("@/server/vehicles/service");
  const { vehicle } = await createVehicle(h.actorFor(kuba), customer.id, { make: "Porsche", model: "911", origin: "eu", plate: "WX 911EW" });
  return { h, kuba, bartek, customer, vehicleId: vehicle.id };
}

async function moveTo(page: Page, status: string) {
  await page.getByRole("button", { name: `→ ${status}` }).click();
  await page.getByRole("button", { name: status, exact: true }).click();
}

test.beforeEach(async () => {
  const h = await helpers();
  await h.resetDb();
});

test.afterAll(async () => {
  const { stopProducer } = await import("@/server/jobs/boss");
  await stopProducer();
});

test("Scenario 2: visit rules R1–R7 from check-in to handover", async ({ page, browser }) => {
  const { kuba, bartek, vehicleId } = await world();
  // R6 is off by default since 1.2.0 (owner feedback 15.12.2026): this scenario covers it switched on.
  const { db } = await import("@/server/db/client");
  const { settings } = await import("@/server/db/schema/catalog");
  await db.insert(settings).values({ key: "checklists", value: { partsShownRequired: true } });
  await staffSignIn(page, "bartek@e2e.test", bartek.id);

  // Check-in without the protection checklist.
  await page.goto(`/pojazdy/${vehicleId}/nowa-wizyta`);
  await page.getByLabel("Przebieg przy przyjęciu").fill("52000");
  await page.getByRole("button", { name: "Przyjmij auto" }).click();
  await expect(page).toHaveURL(/\/wizyty\/[0-9a-f-]{36}$/);
  const visitUrl = page.url();
  await expect(page.locator("main header")).toContainText(/Zlecenie nr \d+\/\d{4}/);

  // R7: no work before the car is protected.
  await moveTo(page, "Diagnoza w toku");
  await expect(page.getByText(/^R7:/)).toBeVisible();
  for (const item of ["Pokrowce na fotele", "Folia na kierownicę", "Dywaniki ochronne"]) await page.getByLabel(item).check();
  await page.getByRole("button", { name: "Zapisz zabezpieczenie" }).click();
  await moveTo(page, "Diagnoza w toku");
  await expect(page.locator("main header")).toContainText("Diagnoza w toku");

  // Pozycje found in diagnosis are part of the quote: "Dodaj pozycje", several at once.
  await page.goto(`${visitUrl}/pozycje/nowa`);
  await page.getByRole("button", { name: "Zapisz pozycje" }).click();
  await expect(page.getByText("Zaznacz co najmniej jedną pozycję.")).toBeVisible();
  await page.getByLabel("Szukaj w katalogu").fill("hamulc");
  await page.getByRole("checkbox", { name: /Kontrola hamulców \(klocki, tarcze\)/ }).check();
  await page.getByText("Szczegóły").click();
  await page.getByLabel("Rodzaj").selectOption({ label: "Wymieniono" });
  // R5 (owner decision 26.11.2026): an optional tick, it never blocks the save by default.
  await expect(page.getByText("Dokręcone kluczem dynamometrycznym (R5)")).toBeVisible();
  await page.getByRole("button", { name: "Zapisz 1 pozycję" }).click();
  await expect(page).toHaveURL(/tab=pozycje/);
  await expect(page.getByText("Kontrola hamulców (klocki, tarcze)", { exact: true }).first()).toBeVisible();

  // R3, then R1, before the repair starts.
  await page.goto(visitUrl);
  await moveTo(page, "Naprawa w toku");
  await expect(page.getByText(/^R3:/)).toBeVisible();
  // The diagnosis card offers the camera first; the written reason is the fallback.
  await expect(page.getByRole("button", { name: "Nagraj wideo z diagnozy" })).toBeVisible();
  await page.getByText("Nie da się nagrać wideo? Wpisz powód").click();
  await page.getByLabel("Powód braku wideo").fill("Zużycie widać na zdjęciach.");
  await page.getByRole("button", { name: "Zapisz powód" }).click();
  await moveTo(page, "Naprawa w toku");
  await expect(page.getByText(/^R1:/)).toBeVisible();
  await page.getByLabel("Sposób").selectOption("phone");
  await page.getByLabel("Notatka (np. uzgodniony zakres)").fill("Klocki i tarcze przód");
  await page.getByRole("button", { name: "Zapisz zgodę" }).click();
  await expect(page.getByText(/Zgoda: Telefonicznie/)).toBeVisible();
  await moveTo(page, "Naprawa w toku");
  await expect(page.locator("main header")).toContainText("Naprawa w toku");

  // R2: work added after approval needs consent — one choice for the whole batch, "W ramach zatwierdzonego zakresu" preselected.
  await page.goto(`${visitUrl}/pozycje/nowa`);
  await page.getByRole("button", { name: "+ Wpisz własną pozycję" }).click();
  await page.getByLabel("Nazwa pozycji").fill("Wymiana wycieraczek");
  await expect(page.getByRole("radio", { name: "W ramach zatwierdzonego zakresu" })).toBeChecked();
  await page.getByRole("radio", { name: "Osobiście" }).check();
  await page.getByRole("button", { name: "Zapisz 1 pozycję" }).click();
  await expect(page).toHaveURL(/tab=pozycje/);
  await expect(page.getByText("Wymiana wycieraczek")).toBeVisible();
  await expect(page.getByText(/zgoda na dodatkową pracę: Osobiście/)).toBeVisible();

  // R4: the final quality check is for an experienced person (quality.check) — Bartek lacks it here.
  await page.goto(visitUrl);
  await moveTo(page, "Kontrola jakości");
  await expect(page.locator("main header")).toContainText("Kontrola jakości");
  await page.goto(`${visitUrl}?tab=kontrola`);
  await expect(page.getByText(/Końcową kontrolę jakości robi osoba doświadczona/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Zatwierdź kontrolę" })).toHaveCount(0);

  // Kuba finishes the work through the quality check, then hands the car over (R6).
  const boss = await newPhone(browser);
  await staffSignIn(boss.page, "kuba@e2e.test", kuba.id);
  await boss.page.goto(visitUrl);
  await boss.page.getByRole("link", { name: "→ Prace zakończone" }).click();
  await expect(boss.page).toHaveURL(/tab=kontrola#kontrola-jakosci$/);
  const qc = boss.page.locator("form").filter({ has: boss.page.getByRole("button", { name: "Zatwierdź kontrolę" }) });
  for (const box of await qc.getByRole("checkbox").all()) await box.check();
  await boss.page.getByRole("button", { name: "Zatwierdź kontrolę" }).click();
  await expect(boss.page.locator("main header")).toContainText("Prace zakończone");
  await boss.page.goto(visitUrl);
  await boss.page.getByRole("link", { name: "→ Auto oddane klientowi" }).click();
  await expect(boss.page).toHaveURL(/tab=kontrola#wydanie$/);
  await boss.page.getByLabel("Podsumowanie dla klienta").fill("Nowe klocki i tarcze z przodu.");
  await boss.page.getByRole("button", { name: "Wydaj auto i zamknij zlecenie" }).click();
  await expect(boss.page.getByText(/^R6:/)).toBeVisible();
  await expect(boss.page.getByLabel("Podsumowanie dla klienta")).toHaveValue("Nowe klocki i tarcze z przodu.");
  await boss.page.getByText("Wymienione części pokazane klientowi (R6)").click();
  await boss.page.getByRole("button", { name: "Wydaj auto i zamknij zlecenie" }).click();
  await expect(boss.page.getByText(/^Wydano /)).toBeVisible();
  await expect(boss.page.locator("main header")).toContainText("Auto oddane klientowi");

  // The same car can come back: check it in again from the closed visit.
  await boss.page.goto(visitUrl);
  await boss.page.getByRole("link", { name: "Przyjmij auto ponownie" }).click();
  await expect(boss.page).toHaveURL(/\/nowa-wizyta$/);
  await expect(boss.page.getByRole("heading", { name: "Przyjęcie auta" })).toBeVisible();
  await boss.ctx.close();
});

test("Scenario 3: photos and a video queued offline upload when back online; updates bundle", async ({ page, context }) => {
  const { h, bartek, vehicleId } = await world();
  const { checkIn } = await import("@/server/visits/service");
  const visit = await checkIn(h.actorFor(bartek), vehicleId, { mileage: { value: 61000, unit: "km" } });
  const sharp = (await import("sharp")).default;
  const jpeg = (color: string) => sharp({ create: { width: 64, height: 48, channels: 3, background: color } }).jpeg().toBuffer();
  const { db } = await import("@/server/db/client");
  const { mediaAssets } = await import("@/server/db/schema/media");
  const { outboundMessages } = await import("@/server/db/schema/messaging");
  const { and, eq } = await import("drizzle-orm");
  const assetsOf = () => db.select().from(mediaAssets).where(eq(mediaAssets.visitId, visit.id));

  await staffSignIn(page, "bartek@e2e.test", bartek.id);
  await page.goto(`/wizyty/${visit.id}?tab=aktualnosci`);
  // The upload queue is client code: let the page hydrate before the signal goes.
  await page.waitForLoadState("networkidle");

  // No signal in the hall: files wait on the phone.
  await context.setOffline(true);
  await page.locator("input[type=file][multiple]").first().setInputFiles([
    { name: "kolo.jpg", mimeType: "image/jpeg", buffer: await jpeg("#a00") },
    { name: "tarcza.jpg", mimeType: "image/jpeg", buffer: await jpeg("#333") },
    { name: "diagnoza.mp4", mimeType: "video/mp4", buffer: Buffer.alloc(4096, 1) },
  ]);
  await expect(page.getByText("Dodano do wysyłki: 3.")).toBeVisible();
  await page.waitForTimeout(1500);
  expect(await assetsOf()).toHaveLength(0);

  // Signal is back: the queue uploads by itself.
  await context.setOffline(false);
  await expect.poll(async () => (await assetsOf()).filter((a) => a.status === "processing").length, { timeout: 30_000 }).toBe(3);
  const { processMedia } = await import("@/server/media/process");
  for (const a of await assetsOf()) if (a.type === "photo") expect(await processMedia(a.id, true)).toBe("done");
  expect((await assetsOf()).filter((a) => a.type === "photo" && a.status === "ready")).toHaveLength(2);

  // Two updates a few minutes apart: one notification.
  await page.getByLabel("Co się dzieje z autem?").fill("Zdjęte koło, klocki do wymiany.");
  await page.getByRole("button", { name: "Opublikuj" }).click();
  await expect(page.getByText("Opublikowano. Klient dostał powiadomienie.")).toBeVisible();
  await page.getByLabel("Co się dzieje z autem?").fill("Nowe tarcze założone.");
  await page.getByRole("button", { name: "Opublikuj" }).click();
  await expect(page.getByText(/Klient był powiadomiony w ciągu ostatnich 30 minut/)).toBeVisible();
  const sent = await db.select().from(outboundMessages).where(and(eq(outboundMessages.channel, "email"), eq(outboundMessages.to, "ewa@e2e.test")));
  expect(sent.filter((m) => m.templateKey === "progress_update" || m.templateKey === "progress_note")).toHaveLength(1);
  expect(sent.find((m) => m.templateKey === "progress_update")?.bodyRendered).toMatch(/^Nowe zdjęcia z prac przy Porsche 911\./);
  // The photos belong to the first update.
  const linked = (await assetsOf()).filter((a) => a.progressUpdateId);
  expect(linked).toHaveLength(3);
});

test("Scenario 5: customer B cannot open customer A's car, visit, media or short link", async ({ page, browser }) => {
  const { h, kuba, customer: a, vehicleId } = await world();
  const { checkIn } = await import("@/server/visits/service");
  const { postProgressUpdate } = await import("@/server/visits/updates");
  const visit = await checkIn(h.actorFor(kuba), vehicleId, { mileage: { value: 61000, unit: "km" } });
  await postProgressUpdate(h.actorFor(kuba), visit.id, { text: "Auto w diagnozie", notify: "sms" });
  const { db } = await import("@/server/db/client");
  const { outboundMessages } = await import("@/server/db/schema/messaging");
  const { and, eq } = await import("drizzle-orm");
  const [sms] = await db.select().from(outboundMessages).where(and(eq(outboundMessages.userId, a.id), eq(outboundMessages.channel, "sms")));
  const shortLink = h.linkIn(sms.bodyRendered)!;
  await h.createCustomerRow({ phone: "+48600800901", firstName: "Bogdan" });

  // Signed out: the link shows that one visit, read-only.
  await page.goto(shortLink);
  await expect(page.getByText("Podgląd bez logowania.", { exact: false })).toBeVisible();
  await expect(page.getByText("Auto w diagnozie")).toBeVisible();

  // Customer B, signed in, sees none of it.
  const b = await newPhone(browser);
  await customerSignIn(b.page, "600 800 901");
  expect((await b.page.goto(`/garaz/${vehicleId}`))?.status()).toBe(404);
  expect((await b.page.goto(`/garaz/${vehicleId}/wizyty/${visit.id}`))?.status()).toBe(404);
  await b.page.goto(shortLink);
  await expect(b.page.getByText("Ten link należy do innego konta klienta.")).toBeVisible();
  await expect(b.page.getByText("Auto w diagnozie")).toHaveCount(0);
  expect((await b.page.request.get(`/api/m/${visit.id}/original.jpg`)).status()).toBe(403);
  await b.ctx.close();

  // Customer A goes straight to the visit.
  const own = await newPhone(browser);
  await customerSignIn(own.page, "600 800 900");
  await own.page.goto(shortLink);
  await expect(own.page).toHaveURL(new RegExp(`/garaz/${vehicleId}/wizyty/${visit.id}$`));
  await own.ctx.close();
});

test("Scenario 6: the SMS counter, the Polish-letters toggle and the consent warning", async ({ page }) => {
  const { h, bartek, customer } = await world();
  await staffSignIn(page, "bartek@e2e.test", bartek.id);
  await page.goto(`/klienci/${customer.id}/sms`);
  await expect(page.getByText("Ta wiadomość może dotyczyć tylko spraw serwisowych")).toBeVisible();

  // The car link (46 characters here) and a space are appended: 23 + 47 = 70.
  const text = page.getByLabel("Treść");
  await text.fill(`ą${"a".repeat(22)}`);
  const counter = page.getByTestId("sms-counter");
  await expect(counter).toHaveText("70 znaków · 1 SMS · z polskimi znakami (70 na SMS)");
  await text.fill(`ą${"a".repeat(23)}`);
  await expect(counter).toHaveText("71 znaków · 2 SMS-y · z polskimi znakami (70 na SMS)");
  await page.getByText("Bez polskich znaków", { exact: true }).click();
  await expect(counter).toHaveText("71 znaków · 1 SMS · bez polskich znaków (160 na SMS)");
  await expect(page.getByTestId("sms-preview")).toContainText(`a${"a".repeat(23)} http://localhost:3100/s/…`);

  await text.fill("Dzień dobry, {imię}! Auto czeka na odbiór.");
  await page.getByRole("button", { name: "Wyślij SMS" }).click();
  await expect(page.getByText("SMS wysłany.", { exact: false })).toBeVisible();
  const sms = await h.lastMessageTo("+48600800900");
  expect(sms.bodyRendered).toMatch(/^Dzien dobry, Ewa! Auto czeka na odbior\. http:\/\/localhost:3100\/s\/\S{22}$/);

  // With marketing consent the warning is gone.
  const { recordConsents } = await import("@/server/consents/service");
  const { db } = await import("@/server/db/client");
  await recordConsents(db, customer.id, { marketing_sms: true }, { method: "app" }, { actorId: customer.id });
  await page.goto(`/klienci/${customer.id}/sms`);
  await expect(page.getByLabel("Treść")).toBeVisible();
  await expect(page.getByText("Ta wiadomość może dotyczyć tylko spraw serwisowych")).toHaveCount(0);
});
