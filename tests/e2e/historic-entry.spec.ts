import { expect, test, type Page } from "@playwright/test";
import { helpers } from "./db";
import { staffSignIn } from "./flows";

/**
 * Owner feedback 26.11.2026 (main priority): a paper card typed in on ONE
 * screen — date, mileage and several pozycje in one save — then more
 * pozycje at once on the zlecenie. No date, reason or torque prompts;
 * "Zakończ wpis historyczny" below the pozycje, with a confirm.
 */
test.describe.configure({ mode: "serial" });

async function world() {
  const h = await helpers();
  await h.resetDb();
  await h.seedCatalog();
  const kuba = await h.createStaff({ email: "kuba@e2e.test", role: "admin", firstName: "Kuba" });
  const customer = await h.createCustomerRow({ phone: "+48600800900", email: "ewa@e2e.test", firstName: "Ewa" });
  const { createVehicle } = await import("@/server/vehicles/service");
  const { vehicle } = await createVehicle(h.actorFor(kuba), customer.id, { make: "Porsche", model: "911", origin: "eu", plate: "WX 911EW", mileage: { value: 80000, unit: "km" } });
  return { h, kuba, vehicleId: vehicle.id };
}

/** Phone checks: nothing wider than the screen, the main controls at least 48 px tall. */
async function expectPhoneFriendly(page: Page, buttonName: RegExp) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const save = await page.getByRole("button", { name: buttonName }).boundingBox();
  expect(save?.height).toBeGreaterThanOrEqual(48);
  for (const row of await page.locator("label:has(input[type=checkbox])").all()) {
    const box = await row.boundingBox();
    if (box) expect(box.height).toBeGreaterThanOrEqual(48);
  }
}

test.afterAll(async () => {
  const { stopProducer } = await import("@/server/jobs/boss");
  await stopProducer();
});

for (const viewport of [null, { width: 375, height: 812 }] as const) {
  test(`historic entry with several pozycje in one save${viewport ? " (375 px)" : ""}`, async ({ page }) => {
    if (viewport) await page.setViewportSize(viewport);
    const { kuba, vehicleId } = await world();
    await staffSignIn(page, "kuba@e2e.test", kuba.id);

    await page.goto(`/pojazdy/${vehicleId}/nowa-wizyta?wpis=historyczny`);
    await expect(page.getByRole("heading", { name: "Wpis historyczny" })).toBeVisible();
    // The form is controlled: wait for hydration, or the dev server's late hydration resets what was typed.
    await page.waitForLoadState("networkidle");
    await page.getByLabel("Data wykonania").fill("2024-05-10");
    await page.getByLabel("Warsztat (jeśli poza JKN Motors)").fill("ASO Warszawa");
    // Thousands separators as at the live check-in.
    await page.getByLabel("Przebieg (jeśli znany)").fill("50.000");

    // Search without Polish letters; tick two. The "Wybrano" bar is there from the start:
    // the first tick doesn't move the list under the finger.
    await expect(page.getByText("Nic nie wybrano")).toBeVisible();
    // Page (not viewport) position: a tick may scroll the row into view.
    const searchY = () => page.getByLabel("Szukaj w katalogu").evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
    const barHeight = async () => (await page.getByTestId("batch-selected-bar").boundingBox())!.height;
    const [y0, h0] = [await searchY(), await barHeight()];
    await page.getByLabel("Szukaj w katalogu").fill("plyn");
    await page.getByRole("checkbox", { name: /^Płyn hamulcowy/ }).check();
    await expect(page.getByText("Wybrano 1 pozycję")).toBeVisible();
    expect(await barHeight()).toBe(h0);
    expect(Math.abs((await searchY()) - y0)).toBeLessThan(1);
    await page.getByRole("checkbox", { name: /^Płyn chłodniczy/ }).check();
    await page.getByLabel("Szukaj w katalogu").fill("");
    // One more from its category, and an own pozycja.
    await page.getByRole("button", { name: "Mechanika", exact: true }).click();
    await page.getByRole("checkbox", { name: /^Rozrząd/ }).check();
    await page.getByRole("button", { name: "+ Wpisz własną pozycję" }).click();
    await page.getByLabel("Nazwa pozycji").fill("Wymiana wycieraczek");
    await expect(page.getByText("Wybrano 4 pozycje")).toBeVisible();
    // The next date counts from the card's day: brake fluid every 24 months.
    await expect(page.getByText("Następny termin: 10.05.2026")).toBeVisible();
    // No prices typed: the footer says "bez ceny", never "0,00 zł".
    await expect(page.getByTestId("batch-gross")).toHaveText("bez ceny");

    // No per-pozycja date, no reason, no torque tick on a historic entry.
    await expect(page.locator("#performedAt")).toHaveCount(0);
    await expect(page.getByLabel(/Powód zmiany/)).toHaveCount(0);
    await expect(page.getByText("Dokręcone kluczem dynamometrycznym (R5)")).toHaveCount(0);
    if (viewport) await expectPhoneFriendly(page, /^Dodaj wpis z 4 pozycjami$/);

    await page.getByRole("button", { name: "Dodaj wpis z 4 pozycjami" }).click();
    await expect(page).toHaveURL(/\/wizyty\/[0-9a-f-]{36}\?tab=pozycje$/);
    const visitUrl = page.url().replace(/\?.*$/, "");
    for (const name of ["Płyn hamulcowy", "Płyn chłodniczy", "Rozrząd (pasek/łańcuch)", "Wymiana wycieraczek"]) {
      await expect(page.getByText(name, { exact: true })).toBeVisible();
    }
    // No prices typed: staff see "bez ceny", and that the customer sees no amount.
    await expect(page.getByText("Pozycje nie mają cen — klient nie zobaczy żadnej kwoty.")).toBeVisible();
    if (viewport) expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    // More pozycje later, several at once, still on the card's date.
    await page.getByRole("link", { name: "Dodaj pozycje", exact: true }).click();
    await expect(page.getByText(/Wpis historyczny z 10\.05\.2024/)).toBeVisible();
    await page.getByRole("checkbox", { name: /^Filtr kabinowy/ }).check();
    await page.getByRole("checkbox", { name: /^Filtr powietrza/ }).check();
    await expect(page.getByLabel(/Powód zmiany/)).toHaveCount(0);
    if (viewport) await expectPhoneFriendly(page, /^Zapisz 2 pozycje$/);
    await page.getByRole("button", { name: "Zapisz 2 pozycje" }).click();
    await expect(page).toHaveURL(/tab=pozycje$/);
    await expect(page.getByText("Filtr powietrza", { exact: true })).toBeVisible();

    // Closing is the last step, below the pozycje, and asks first.
    page.once("dialog", (d) => d.dismiss());
    await page.getByRole("button", { name: "Zakończ wpis historyczny" }).click();
    await expect(page.getByRole("button", { name: "Zakończ wpis historyczny" })).toBeVisible();
    page.once("dialog", (d) => d.accept());
    await page.getByRole("button", { name: "Zakończ wpis historyczny" }).click();
    await expect(page.getByText(/^Zlecenie zamknięte/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Zakończ wpis historyczny" })).toHaveCount(0);

    // The admin adds a forgotten pozycja to the closed entry: no reason asked.
    await page.goto(`${visitUrl}/pozycje/nowa`);
    await page.getByRole("checkbox", { name: /^Świece zapłonowe/ }).check();
    await expect(page.getByLabel(/Powód zmiany/)).toHaveCount(0);
    await page.getByRole("button", { name: "Zapisz 1 pozycję" }).click();
    await expect(page).toHaveURL(/tab=pozycje$/);
    await expect(page.getByText("Świece zapłonowe", { exact: true })).toBeVisible();
  });
}

test("a quick-add chip brings back the zlecenie's unsent draft with its pozycja ticked in (375 px)", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const { h, kuba, vehicleId } = await world();
  const { checkIn } = await import("@/server/visits/service");
  const visit = await checkIn(h.actorFor(kuba), vehicleId, { mileage: { value: 81000, unit: "km" } });
  const { db } = await import("@/server/db/client");
  // The schema file itself: the index's re-exports don't survive Playwright's module loader.
  const { serviceActions } = await import("@/server/db/schema/catalog");
  const { eq } = await import("drizzle-orm");
  const [wash] = await db.select({ id: serviceActions.id }).from(serviceActions).where(eq(serviceActions.namePl, "Filtr kabinowy"));
  await staffSignIn(page, "kuba@e2e.test", kuba.id);

  // "Dodaj pozycje": one pozycja with a price, not saved.
  await page.goto(`/wizyty/${visit.id}/pozycje/nowa`);
  await page.waitForLoadState("networkidle");
  await page.getByRole("checkbox", { name: /^Płyn hamulcowy/ }).check();
  await page.getByLabel("Robocizna netto (zł)").fill("120");
  await expect(page.getByTestId("batch-gross")).toHaveText(/147,60\s*zł/);

  // Then a "+ Filtr kabinowy" chip on the same zlecenie: the draft is back, with both.
  await page.goto(`/wizyty/${visit.id}/pozycje/nowa?akcja=${wash.id}`);
  await expect(page.getByText("Przywrócono niezapisany szkic.")).toBeVisible();
  await expect(page.getByText("Wybrano 2 pozycje")).toBeVisible();
  await expect(page.getByLabel("Robocizna netto (zł)").first()).toHaveValue("120");
  await expect(page.getByRole("button", { name: "Zapisz 2 pozycje" })).toBeVisible();
});

test("own pozycje open right under their button, newest first, and Enter adds the next one (375 px)", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const { h, kuba, vehicleId } = await world();
  const { checkIn } = await import("@/server/visits/service");
  const visit = await checkIn(h.actorFor(kuba), vehicleId, { mileage: { value: 81000, unit: "km" } });
  await staffSignIn(page, "kuba@e2e.test", kuba.id);
  await page.goto(`/wizyty/${visit.id}/pozycje/nowa`);
  await page.waitForLoadState("networkidle");

  const button = page.getByRole("button", { name: "+ Wpisz własną pozycję" });
  // The button sits above the catalogue, not at its end.
  const search = await page.getByLabel("Szukaj w katalogu").boundingBox();
  expect((await button.boundingBox())!.y).toBeLessThan(search!.y);

  await button.click();
  const names = page.getByLabel("Nazwa pozycji");
  await expect(names.first()).toBeFocused();
  await page.keyboard.type("Wymiana wycieraczek");
  // Enter opens the next one, right under the button, focused; the form is not sent.
  await page.keyboard.press("Enter");
  await expect(names).toHaveCount(2);
  await expect(names.first()).toBeFocused();
  await expect(names.first()).toHaveValue("");
  await page.keyboard.type("Uzupełnienie płynu do spryskiwaczy");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Smarowanie zawiasów");
  await expect(names).toHaveCount(3);
  await expect(page).toHaveURL(/\/pozycje\/nowa$/);
  // Newest first, the newest card directly below the button, without scrolling.
  await expect(names.nth(0)).toHaveValue("Smarowanie zawiasów");
  await expect(names.nth(2)).toHaveValue("Wymiana wycieraczek");
  const b = (await button.boundingBox())!;
  const first = (await names.first().boundingBox())!;
  expect(first.y - (b.y + b.height)).toBeLessThan(160);
  await expect(names.first()).toBeInViewport();
  // Enter on an empty name adds nothing.
  await page.keyboard.press("Control+A");
  await page.keyboard.press("Delete");
  await page.keyboard.press("Enter");
  await expect(names).toHaveCount(3);
  await names.first().fill("Smarowanie zawiasów");

  await page.getByRole("button", { name: "Zapisz 3 pozycje" }).click();
  await expect(page).toHaveURL(/tab=pozycje$/);
  for (const name of ["Wymiana wycieraczek", "Uzupełnienie płynu do spryskiwaczy", "Smarowanie zawiasów"]) {
    await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
  }
});
