import { expect, test, type Page } from "@playwright/test";
import { helpers } from "./db";
import { staffSignIn } from "./flows";

/**
 * Owner feedback 26.11.2026 (F6), on a 375 × 812 phone: an admin detaches a sold
 * car from its customer ("Odepnij od klienta"), finds it under "Auta bez
 * właściciela" in the search, and attaches it to its new owner on
 * /pojazdy/[id]/wlasciciel. No horizontal scroll; touch targets of 48 px.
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

const small = { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, locale: "pl-PL", timezoneId: "Europe/Warsaw" };

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

async function atLeast48(page: Page, locator: ReturnType<Page["locator"]>) {
  const box = await locator.boundingBox();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(48);
}

test("detach a sold car, find it without an owner, attach it to the new owner", async ({ browser }) => {
  const h = await helpers();
  const kuba = await h.createStaff({ email: "kuba@e2e.test", role: "admin", firstName: "Kuba" });
  const marta = await h.createCustomerRow({ phone: "+48600700100", firstName: "Marta" });
  await h.createCustomerRow({ phone: "+48600700101", firstName: "Piotr" });
  const { createVehicle } = await import("@/server/vehicles/service");
  const { vehicle } = await createVehicle(h.actorFor(kuba), marta.id, { make: "Mazda", model: "MX-5", origin: "eu", vin: "JM1NDAD75J0123456", plate: "WX 5MX5" });

  const ctx = await browser.newContext(small);
  const page = await ctx.newPage();
  page.on("dialog", (d) => void d.accept());
  await staffSignIn(page, "kuba@e2e.test", kuba.id);

  // Dane tab: the owner card, then "Odepnij od klienta (sprzedane)" with an optional reason and a confirm.
  await page.goto(`/pojazdy/${vehicle.id}?tab=dane`);
  const card = page.locator("#wlasciciel");
  await expect(card).toContainText("Marta Testowy");
  await expect(card.getByRole("link", { name: "Zmień właściciela" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Archiwizuj (zezłomowane / nie serwisujemy)" })).toBeVisible();
  await noHorizontalScroll(page);
  await card.locator("summary", { hasText: "Odepnij od klienta" }).click();
  await card.getByLabel("Powód (opcjonalnie)").fill("Sprzedane");
  const detach = card.locator("form").getByRole("button", { name: "Odepnij od klienta (sprzedane)" });
  await atLeast48(page, detach);
  await detach.click();
  await expect(card).toContainText("Bez właściciela");
  await expect(card.getByRole("link", { name: "Przypisz do klienta" })).toBeVisible();
  await expect(card.locator("summary", { hasText: "Historia właścicieli" })).toBeVisible();
  await expect(card).toContainText("odpięte (sprzedane)");

  // The staff search lists it under "Auta bez właściciela".
  await page.goto("/szukaj");
  await page.getByRole("searchbox").first().fill("WX5MX5");
  await expect(page.getByRole("heading", { name: "Auta bez właściciela" })).toBeVisible();
  const found = page.getByRole("link", { name: /Mazda MX-5/ });
  await expect(found).toBeVisible();
  await atLeast48(page, found.first());
  await noHorizontalScroll(page);
  await found.first().click();
  await expect(page).toHaveURL(new RegExp(`/pojazdy/${vehicle.id}`));

  // /wlasciciel: find Piotr, "Przypisz", confirm → back on the car with Piotr as the owner.
  await page.goto(`/pojazdy/${vehicle.id}/wlasciciel`);
  await expect(page.getByRole("heading", { name: "Przypisz do klienta" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Nowy klient z tym autem" })).toHaveAttribute("href", `/nowy-klient?auto=${vehicle.id}`);
  await page.getByLabel("Szukaj klienta").fill("Piotr");
  const row = page.locator("li").filter({ hasText: "Piotr Testowy" });
  const assign = row.getByRole("button", { name: "Przypisz" });
  await expect(assign).toBeVisible();
  await atLeast48(page, assign);
  await noHorizontalScroll(page);
  await assign.click();
  await expect(page).toHaveURL(new RegExp(`/pojazdy/${vehicle.id}\\?tab=dane`));
  await expect(page.locator("#wlasciciel")).toContainText("Piotr Testowy");

  const { db } = await import("@/server/db/client");
  const { vehicles } = await import("@/server/db/schema/vehicles");
  const { eq } = await import("drizzle-orm");
  const [car] = await db.select().from(vehicles).where(eq(vehicles.id, vehicle.id));
  expect(car.currentOwnerId).not.toBe(marta.id);
  expect(car.currentOwnerId).not.toBeNull();
  await ctx.close();
});
