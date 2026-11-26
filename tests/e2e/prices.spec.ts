import { expect, test } from "@playwright/test";
import { helpers } from "./db";
import { customerSignIn, phone } from "./flows";

/**
 * F4 (1.1.0): an unpriced historic entry shows no "0,00 zł" to the customer —
 * not per item, not as "Razem", not in the car's history — on a 375 px phone.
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

test("Unpriced historic entry: no amounts on the customer's phone", async ({ browser }) => {
  const h = await helpers();
  const kuba = await h.createStaff({ email: "kuba@e2e.test", role: "admin", firstName: "Kuba" });
  const marcin = await h.createCustomerRow({ phone: "+48600100700", email: "marcin@e2e.test", firstName: "Marcin" });
  const { createVehicle } = await import("@/server/vehicles/service");
  const K = h.actorFor(kuba);
  const { vehicle } = await createVehicle(K, marcin.id, { make: "Porsche", model: "911", origin: "eu", plate: "WX 70001" });
  const { checkIn, closeBackfill } = await import("@/server/visits/service");
  const { addItem } = await import("@/server/visits/items");
  const past = await checkIn(K, vehicle.id, { backfill: { date: "2024-11-20", externalWorkshopName: "ASO Warszawa" } });
  await addItem(K, past.id, { name: "Olej silnikowy i filtr", kind: "replaced" });
  await addItem(K, past.id, { name: "Klocki hamulcowe przód", kind: "replaced" });
  await closeBackfill(K, past.id);

  const ctx = await browser.newContext({ ...phone, viewport: { width: 375, height: 812 } });
  const page = await ctx.newPage();
  await customerSignIn(page, "600 100 700");

  await page.goto(`/garaz/${vehicle.id}/wizyty/${past.id}`);
  await expect(page.getByText("Olej silnikowy i filtr")).toBeVisible();
  await expect(page.getByText("Klocki hamulcowe przód")).toBeVisible();
  await expect(page.getByText(/0,00\s*zł/)).toHaveCount(0);
  await expect(page.getByText("Razem", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await page.goto(`/garaz/${vehicle.id}`);
  await expect(page.getByText(/Olej silnikowy i filtr/).first()).toBeVisible();
  await expect(page.getByText(/0,00\s*zł/)).toHaveCount(0);
  await ctx.close();
});
