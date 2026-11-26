import { expect, test } from "@playwright/test";
import { helpers } from "./db";
import { staffSignIn } from "./flows";

/**
 * Release 1.1.0, F7 + F8 on a 375 px phone: an office employee sets a per-car
 * oil interval on the Dane tab; a customer answers the periodic mileage
 * question from the SMS link without signing in, and staff see the answer.
 * The worker does not run here: the job is invoked directly.
 */
test.describe.configure({ mode: "serial" });
test.use({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, locale: "pl-PL", timezoneId: "Europe/Warsaw" });

test.beforeEach(async () => {
  const h = await helpers();
  await h.resetDb();
});

test.afterAll(async () => {
  const { stopProducer } = await import("@/server/jobs/boss");
  await stopProducer();
});

async function noHorizontalScroll(page: import("@playwright/test").Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

test("F7: the Dane tab shows the oil interval; 'Zmień' sets 10 000 km for this car and moves the current due", async ({ page }) => {
  const h = await helpers();
  const action = await h.seedCatalog();
  const kuba = await h.createStaff({ email: "kuba@e2e.test", role: "admin", firstName: "Kuba" });
  const ewa = await h.createCustomerRow({ phone: "+48600800901", email: "ewa@e2e.test", firstName: "Ewa" });
  const { createVehicle } = await import("@/server/vehicles/service");
  const { checkIn, recordScopeApproval } = await import("@/server/visits/service");
  const { addItem } = await import("@/server/visits/items");
  const K = h.actorFor(kuba);
  const { vehicle } = await createVehicle(K, ewa.id, { make: "Porsche", model: "911", origin: "eu", plate: "WX 911EW" });
  const visit = await checkIn(K, vehicle.id, { mileage: { value: 50000, unit: "km" } });
  await addItem(K, visit.id, { name: "Olej silnikowy i filtr", kind: "replaced", serviceActionId: action("Olej silnikowy i filtr").id });
  await recordScopeApproval(K, visit.id, { method: "phone" });

  await staffSignIn(page, "kuba@e2e.test", kuba.id);
  await page.goto(`/pojazdy/${vehicle.id}?tab=dane`);
  const card = page.locator("#interwaly");
  await expect(card.getByText("Interwały serwisowe")).toBeVisible();
  const oil = card.getByRole("link", { name: /Olej silnikowy i filtr/ });
  await expect(oil).toContainText(/co 15\s000 km lub co 12 miesięcy/);
  await expect(oil).toContainText("z katalogu");
  await expect(oil).toContainText(/Teraz: 65\s000 km/);
  expect((await oil.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  await noHorizontalScroll(page);

  await oil.click();
  await expect(page.getByRole("heading", { name: "Olej silnikowy i filtr" })).toBeVisible();
  await page.getByLabel("Co ile km").fill("10 000");
  await expect(page.getByLabel("Przelicz bieżący termin")).toBeChecked();
  await noHorizontalScroll(page);
  await page.getByRole("button", { name: "Zapisz" }).click();
  await expect(page).toHaveURL(/tab=dane/);
  await expect(card.getByRole("link", { name: /Olej silnikowy i filtr/ })).toContainText(/co 10\s000 km lub co 12 miesięcy/);
  await expect(card.getByRole("link", { name: /Olej silnikowy i filtr/ })).toContainText("dla tego auta");
  await expect(card.getByRole("link", { name: /Olej silnikowy i filtr/ })).toContainText(/Teraz: 60\s000 km/);

  // Back to the catalogue.
  await card.getByRole("link", { name: /Olej silnikowy i filtr/ }).click();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Przywróć z katalogu" }).click();
  await expect(page).toHaveURL(/tab=dane/);
  await expect(card.getByRole("link", { name: /Olej silnikowy i filtr/ })).toContainText("z katalogu");
});

test("F8: the mileage question's link takes a reading without signing in; staff see it as the customer's answer", async ({ page, browser }) => {
  const h = await helpers();
  const kuba = await h.createStaff({ email: "kuba@e2e.test", role: "admin", firstName: "Kuba" });
  const ewa = await h.createCustomerRow({ phone: "+48600800902", firstName: "Ewa" });
  const { db } = await import("@/server/db/client");
  const { mileageReadings } = await import("@/server/db/schema/vehicles");
  const { outboundMessages } = await import("@/server/db/schema/messaging");
  const { eq } = await import("drizzle-orm");
  const { recordConsents } = await import("@/server/consents/service");
  await recordConsents(db, ewa.id, { service_reminders: true }, { method: "app" }, { actorId: ewa.id });
  const { createVehicle } = await import("@/server/vehicles/service");
  const { vehicle } = await createVehicle(h.actorFor(kuba), ewa.id, { make: "Mazda", model: "MX-5", origin: "eu", mileage: { value: 40000, unit: "km" } });
  // The reading is seven months old.
  await db.update(mileageReadings).set({ readAt: new Date(Date.now() - 214 * 86_400_000) }).where(eq(mileageReadings.vehicleId, vehicle.id));
  const { updateSettings } = await import("@/server/settings/service");
  await updateSettings("mileageRequests", { enabled: true, everyMonths: 6, maxPerDay: 20, channels: { push: true, email: true, sms: true } }, { actorId: null });
  // Any hour: quiet hours only move sendAfter.
  const { sendMileageRequests } = await import("@/server/reminders/mileage-requests");
  expect(await sendMileageRequests()).toMatchObject({ asked: 1 });
  const [sms] = await db.select().from(outboundMessages).where(eq(outboundMessages.templateKey, "mileage_request"));
  const link = h.linkIn(sms.bodyRendered)!;

  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, locale: "pl-PL", timezoneId: "Europe/Warsaw" });
  const customer = await ctx.newPage();
  await customer.goto(new URL(link).pathname);
  await expect(customer.getByRole("heading", { name: "Jaki masz przebieg?" })).toBeVisible();
  await expect(customer.getByText("Mazda MX-5")).toBeVisible();
  await expect(customer.getByText(/Ostatni zapis: 40\s000 km/)).toBeVisible();
  await noHorizontalScroll(customer);
  await customer.getByLabel("Przebieg").fill("39 000");
  await customer.getByRole("button", { name: "Zapisz przebieg" }).click();
  await expect(customer.getByText("Przebieg jest niższy niż ostatnio zapisany")).toBeVisible();
  await customer.getByLabel("Przebieg").fill("46 500");
  await customer.getByRole("button", { name: "Zapisz przebieg" }).click();
  await expect(customer.getByText("Dziękujemy, zapisaliśmy przebieg.")).toBeVisible();
  const save = customer.getByRole("button", { name: "Zapisz przebieg" });
  expect((await save.boundingBox())!.height).toBeGreaterThanOrEqual(48);

  customer.once("dialog", (d) => d.accept());
  await customer.getByRole("button", { name: "Nie pytaj mnie więcej" }).click();
  await expect(customer.getByText(/Pytania o przebieg są wyłączone/)).toBeVisible();
  await ctx.close();

  await staffSignIn(page, "kuba@e2e.test", kuba.id);
  await page.goto(`/pojazdy/${vehicle.id}?tab=dane`);
  await expect(page.getByText(/46\s500 km/).first()).toBeVisible();
  await expect(page.getByText(/Ostatnie pytanie o przebieg: .* — odpowiedź/)).toBeVisible();
});
