import { expect, test, type Page } from "@playwright/test";
import { helpers } from "./db";
import { phone, staffSignIn } from "./flows";

/**
 * The simple workshop view (owner feedback 26.11.2026, F13) and the centred logo (F2),
 * on a phone: a mechanic lands on Zadania, never sees a customer's surname, checks a
 * car in through "Przyjmij auto" and posts a photo update; office screens send them home.
 */
test.describe.configure({ mode: "serial" });
test.use(phone);

async function world() {
  const h = await helpers();
  await h.seedCatalog();
  const { DEFAULT_EMPLOYEE_CAPABILITIES } = await import("@/server/authz/capabilities");
  const { createCustomerWithVehicle } = await import("@/server/customers/service");
  const { checkIn } = await import("@/server/visits/service");
  const kuba = await h.createStaff({ email: "kuba@e2e.test", role: "admin", firstName: "Kuba" });
  const krzysztof = await h.createStaff({ email: "krzysztof@e2e.test", firstName: "Krzysztof", capabilities: DEFAULT_EMPLOYEE_CAPABILITIES });
  const K = h.actorFor(kuba);
  const jan = await createCustomerWithVehicle(K, {
    customer: { firstName: "Jan", lastName: "Kowalski", phone: "600700800", email: "jan@e2e.test" },
    vehicle: { make: "Porsche", model: "911", origin: "eu", plate: "WX 911JK", mileage: { value: 60000, unit: "km" } },
    consents: null,
  });
  const ola = await createCustomerWithVehicle(K, {
    customer: { firstName: "Ola", lastName: "Nowakowska", phone: "600700801" },
    vehicle: { make: "Mazda", model: "MX-5", origin: "eu", plate: "WPR 55MX" },
    consents: null,
  });
  const visit = await checkIn(K, jan.vehicleId!, { mileage: { value: 60500, unit: "km" }, customerRequest: "Stuki z przodu" });
  return { h, kuba, krzysztof, jan, ola, visit };
}

const SURNAMES = ["Kowalski", "Nowakowska", "Pracownik"];

async function expectNoSurnames(page: Page) {
  const text = await page.locator("body").innerText();
  for (const s of SURNAMES) expect(text, `${page.url()} shows "${s}"`).not.toContain(s);
}

/** F2: the header logo's centre within 2 px of the viewport's centre. */
async function expectLogoCentred(page: Page) {
  const box = await page.getByRole("link", { name: "JKN Motors — strona główna" }).boundingBox();
  const width = page.viewportSize()!.width;
  expect(box).not.toBeNull();
  expect(Math.abs(box!.x + box!.width / 2 - width / 2)).toBeLessThanOrEqual(2);
}

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

test.beforeEach(async () => {
  const h = await helpers();
  await h.resetDb();
});

test.afterAll(async () => {
  const { stopProducer } = await import("@/server/jobs/boss");
  await stopProducer();
});

test("a mechanic works in the workshop view: Zadania, first names only, Przyjmij auto, a photo update", async ({ page }) => {
  const { krzysztof, jan, ola, visit } = await world();
  await staffSignIn(page, "krzysztof@e2e.test", krzysztof.id);
  await expect(page).toHaveURL(/\/zadania$/);
  await expect(page.getByRole("heading", { name: "Zadania" })).toBeVisible();
  await expectLogoCentred(page);

  // Workshop navigation: no "Do kontaktu", no "W warsztacie"; the red button goes straight to /przyjecie.
  const nav = page.getByRole("navigation", { name: "Nawigacja zespołu" });
  await expect(nav.getByRole("link", { name: "Do kontaktu" })).toHaveCount(0);
  await expect(nav.getByRole("link", { name: "W warsztacie" })).toHaveCount(0);
  await expect(nav.getByRole("link", { name: "Zadania" })).toBeVisible();

  // The task card: car, plate, next step, first name.
  const card = page.getByRole("link", { name: /Porsche 911/ });
  await expect(card).toContainText("WX 911JK");
  await expect(card).toContainText("Następny krok: Zabezpiecz auto (R7)");
  await expect(card).toContainText("Klient: Jan");
  await expectNoSurnames(page);

  // The order: "Zadanie" tab with the next step, no customer card link.
  await card.click();
  await expect(page).toHaveURL(new RegExp(`/wizyty/${visit.id}`));
  await expect(page.getByText("Klient: Jan")).toBeVisible();
  await expect(page.getByRole("link", { name: /Kowalski/ })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Zadanie" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Zdjęcia i postęp" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Media" })).toHaveCount(0);
  await expect(page.getByText("Następny krok", { exact: true })).toBeVisible();
  await expectNoSurnames(page);
  await expectLogoCentred(page);

  // Protect the car, then take it.
  for (const item of ["Pokrowce na fotele", "Folia na kierownicę", "Dywaniki ochronne"]) await page.getByLabel(item).check();
  await page.getByRole("button", { name: "Zapisz zabezpieczenie" }).click();
  await expect(page.getByRole("heading", { name: "Zacznij diagnozę albo naprawę" })).toBeVisible();
  await page.getByRole("button", { name: "Biorę to auto" }).click();
  await expect(page.getByRole("button", { name: "Oddaj auto" })).toBeVisible();

  // "Nowa pozycja" has the same centred logo.
  await page.goto(`/wizyty/${visit.id}/pozycje/nowa`);
  await expectLogoCentred(page);
  await expectNoSurnames(page);

  // A photo update from "Zdjęcia i postęp": the stage follows the status, no SMS option.
  await page.goto(`/wizyty/${visit.id}?tab=aktualnosci`);
  await expect(page.getByLabel("Etap (opcjonalnie)")).toHaveCount(0);
  await expect(page.getByLabel("Powiadom klienta").locator("option", { hasText: "SMS" })).toHaveCount(0);
  const sharp = (await import("sharp")).default;
  await page.locator("input[type=file][multiple]").first().setInputFiles([
    { name: "kolo.jpg", mimeType: "image/jpeg", buffer: await sharp({ create: { width: 64, height: 48, channels: 3, background: "#a00" } }).jpeg().toBuffer() },
  ]);
  await page.getByLabel("Co się dzieje z autem?").fill("Zdjęte koło.");
  await page.getByRole("button", { name: "Opublikuj" }).click();
  await expect(page.getByText(/^Opublikowano/)).toBeVisible();

  // "Przyjmij auto" → the picker → the Mazda → check-in.
  await nav.getByRole("link", { name: "Przyjmij auto" }).click();
  await expect(page).toHaveURL(/\/przyjecie$/);
  await expect(page.getByText("Nie ma auta w systemie? Poproś biuro o dodanie klienta i auta.")).toBeVisible();
  await page.getByLabel("Szukaj auta").fill("WPR 55");
  await page.getByRole("link", { name: "Przyjmij: Mazda MX-5" }).click();
  await expect(page).toHaveURL(new RegExp(`/pojazdy/${ola.vehicleId}/nowa-wizyta`));
  await page.getByLabel("Przebieg przy przyjęciu").fill("152000");
  await page.getByRole("button", { name: "Przyjmij auto" }).click();
  await expect(page).toHaveURL(/\/wizyty\/[0-9a-f-]{36}$/);
  await expectNoSurnames(page);

  // The Porsche is in already: the picker offers "W warsztacie →" instead of a second check-in.
  await page.goto("/przyjecie");
  await page.getByLabel("Szukaj auta").fill("WX 911");
  await expect(page.getByRole("link", { name: "W warsztacie →" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Przyjmij: Porsche 911" })).toHaveCount(0);

  // Car page: first name, no phone, no booking or reminder.
  await page.goto(`/pojazdy/${jan.vehicleId}`);
  await expect(page.getByText("Klient: Jan")).toBeVisible();
  await expect(page.getByRole("link", { name: "Dodaj przypomnienie" })).toHaveCount(0);
  await expect(page.getByText("600 700 800")).toHaveCount(0);
  await expectNoSurnames(page);

  // Search by surname finds nothing; by plate it finds the car.
  await page.goto("/szukaj");
  await page.getByLabel("Szukaj auta").fill("Kowalski");
  await expect(page.getByText("Nie znaleziono auta.", { exact: false })).toBeVisible();
  await page.getByLabel("Szukaj auta").fill("911JK");
  await expect(page.getByRole("link", { name: /Porsche 911/ }).first()).toBeVisible();

  // Office screens send the workshop view home.
  for (const path of [`/klienci/${jan.userId}`, "/do-kontaktu", "/terminarz", "/warsztat"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/zadania$/);
  }
});

test("375 px: no horizontal scroll on the workshop screens; an admin sees the office view with the logo centred", async ({ browser }) => {
  const { kuba, krzysztof, visit } = await world();
  const small = await browser.newContext({ ...phone, viewport: { width: 375, height: 812 } });
  const page = await small.newPage();
  await staffSignIn(page, "krzysztof@e2e.test", krzysztof.id);
  for (const path of ["/zadania", "/przyjecie", "/szukaj", `/wizyty/${visit.id}`, `/wizyty/${visit.id}?tab=aktualnosci`, "/szybkie-zdjecie"]) {
    await page.goto(path);
    await expectNoHorizontalScroll(page);
    await expectLogoCentred(page);
  }
  await small.close();

  const office = await browser.newContext(phone);
  const admin = await office.newPage();
  await staffSignIn(admin, "kuba@e2e.test", kuba.id);
  await expect(admin).toHaveURL(/\/szukaj$/);
  await expectLogoCentred(admin);
  // Office "+": "Przyjmij auto" is first and opens the picker (F9: it used to do nothing on /szukaj).
  await admin.getByRole("button", { name: "Dodaj nowy" }).click();
  const items = admin.getByRole("menuitem");
  await expect(items.first()).toHaveText("Przyjmij auto");
  await items.first().click();
  await expect(admin).toHaveURL(/\/przyjecie$/);
  await expect(admin.getByRole("link", { name: "Nowy klient i auto" })).toBeVisible();
  // The admin sees the full name on the order.
  await admin.goto(`/wizyty/${visit.id}`);
  await expect(admin.getByRole("link", { name: "Jan Kowalski" })).toBeVisible();
  await office.close();
});
