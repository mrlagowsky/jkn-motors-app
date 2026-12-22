import { expect, test, type Page } from "@playwright/test";
import { helpers } from "./db";

/**
 * F9 (owner feedback 26.11.2026): "Przyjmij auto" must never look like it
 * did nothing on a phone. A 375 × 812 screen (iPhone mini / SE class):
 * the error sits next to the one submit button and the field is focused,
 * mileage with thousands separators, a car already in or archived, a missed
 * booking attached, a booking whose car is in linked, version skew after an
 * update (stale server action, maintenance, the build watcher), and slow
 * navigation feedback.
 */
test.describe.configure({ mode: "serial" });
// Service workers blocked: page.route() can't see requests a service worker handles (sw.js is unit-tested).
test.use({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, locale: "pl-PL", timezoneId: "Europe/Warsaw", serviceWorkers: "block" });

test.beforeEach(async () => {
  const h = await helpers();
  await h.resetDb();
});

test.afterAll(async () => {
  const { stopProducer } = await import("@/server/jobs/boss");
  await stopProducer();
});

/** Sign in without assuming the home screen (office: /szukaj, workshop view: /zadania). */
async function signIn(page: Page, email: string, userId: string) {
  const h = await helpers();
  await page.goto("/zespol/logowanie");
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Hasło").fill(h.TEST_PASSWORD);
  await page.getByRole("button", { name: "Dalej" }).click();
  await expect(page).toHaveURL(/\/zespol\/2fa/);
  await page.getByLabel("Kod", { exact: true }).fill(await h.totpFor(userId));
  await page.getByRole("button", { name: "Zaloguj się" }).click();
  await expect(page).toHaveURL(/\/(szukaj|zadania)$/);
}

/** Admin Kuba (office view) and a customer's Porsche. */
async function world() {
  const h = await helpers();
  const kuba = await h.createStaff({ email: "kuba@e2e.test", role: "admin", firstName: "Kuba" });
  const ewa = await h.createCustomerRow({ phone: "+48600800901", email: "ewa@e2e.test", firstName: "Ewa" });
  const { createVehicle } = await import("@/server/vehicles/service");
  const { vehicle } = await createVehicle(h.actorFor(kuba), ewa.id, { make: "Porsche", model: "911", origin: "eu", plate: "WX 911EW" });
  return { h, kuba, ewa, vehicleId: vehicle.id };
}

async function db() {
  const { db } = await import("@/server/db/client");
  // Import the schema files themselves: the index's re-exports don't survive Playwright's module loader.
  const { visits } = await import("@/server/db/schema/visits");
  const { appointments } = await import("@/server/db/schema/booking");
  const { eq } = await import("drizzle-orm");
  return { db, eq, visits, appointments };
}

/** A booking whose day was yesterday, still "scheduled" (W warsztacie: "Termin minął"). */
async function missedBooking(customerId: string, vehicleId: string) {
  const { addDaysToDay, warsawDay } = await import("@/lib/calendar");
  const { db: conn, appointments } = await db();
  const yesterday = addDaysToDay(warsawDay(new Date()), -1);
  const [a] = await conn
    .insert(appointments)
    .values({ customerId, vehicleId, day: yesterday, part: "morning", endDay: yesterday, endPart: "afternoon", halfDays: 2, services: ["serwis"], what: "Wymiana oleju", source: "staff" })
    .returning();
  return a;
}

const submit = (page: Page) => page.getByRole("button", { name: "Przyjmij auto" });

test("empty mileage: the error is in view and the field focused; '152.000' is accepted", async ({ page }) => {
  const { kuba, vehicleId } = await world();
  await signIn(page, "kuba@e2e.test", kuba.id);
  await page.goto(`/pojazdy/${vehicleId}/nowa-wizyta`);
  // One submit button only (other specs locate it by name).
  await expect(submit(page)).toHaveCount(1);
  // Who works on it and the R7 checklist are folded away.
  await expect(page.locator("summary", { hasText: "Przypisani pracownicy" })).toContainText("Ty");
  await expect(page.getByLabel("Pokrowce na fotele")).toBeHidden();

  await page.getByLabel("Przebieg przy przyjęciu").fill("");
  await page.getByLabel("Prośba klienta (jego słowami)").fill("Stuki z przodu");
  await submit(page).click();
  await expect(page.locator("#mileage-error")).toHaveText("Podaj przebieg przy przyjęciu.");
  await expect(page.locator("#mileage-error")).toBeInViewport();
  await expect(page.getByLabel("Przebieg przy przyjęciu")).toBeFocused();
  // The same message right next to the button.
  await expect(page.locator("[data-form-error]")).toBeInViewport();
  await expect(page).toHaveURL(new RegExp(`/pojazdy/${vehicleId}/nowa-wizyta$`));
  await expect(page.getByLabel("Prośba klienta (jego słowami)")).toHaveValue("Stuki z przodu");

  await page.getByLabel("Przebieg przy przyjęciu").fill("152.000");
  await expect(page.locator("#mileage-error")).toHaveCount(0);
  await submit(page).click();
  await expect(page).toHaveURL(/\/wizyty\/[0-9a-f-]{36}$/);
  const { db: conn, visits, eq } = await db();
  const [visit] = await conn.select().from(visits).where(eq(visits.vehicleId, vehicleId));
  expect(visit).toMatchObject({ mileageInKm: 152000, assignedEmployeeIds: [kuba.id] });
});

test("the submit button is never covered by the bottom navigation, at any scroll", async ({ page }) => {
  const { kuba, vehicleId } = await world();
  await signIn(page, "kuba@e2e.test", kuba.id);
  await page.goto(`/pojazdy/${vehicleId}/nowa-wizyta`);
  for (const y of [0, 10_000]) {
    await page.evaluate((top) => window.scrollTo(0, top), y);
    const box = (await submit(page).boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(812);
    const hit = await page.evaluate(([x, yy]) => document.elementFromPoint(x, yy)?.closest("button")?.textContent ?? null, [box.x + box.width / 2, box.y + box.height / 2]);
    expect(hit).toContain("Przyjmij auto");
  }
  // No sideways scrolling on a 375 px phone.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test("a car already in shows its zlecenie instead of the form; an archived car can be restored", async ({ page }) => {
  const { h, kuba, ewa, vehicleId } = await world();
  const { checkIn } = await import("@/server/visits/service");
  const visit = await checkIn(h.actorFor(kuba), vehicleId, { mileage: { value: 50000, unit: "km" } });
  await signIn(page, "kuba@e2e.test", kuba.id);
  await page.goto(`/pojazdy/${vehicleId}/nowa-wizyta`);
  await expect(page.getByRole("heading", { name: "To auto jest już w warsztacie" })).toBeVisible();
  await expect(submit(page)).toHaveCount(0);
  await page.getByRole("link", { name: "Otwórz zlecenie" }).click();
  await expect(page).toHaveURL(new RegExp(`/wizyty/${visit.id}`));

  const { createVehicle, setVehicleArchived } = await import("@/server/vehicles/service");
  const { vehicle: old } = await createVehicle(h.actorFor(kuba), ewa.id, { make: "BMW", model: "E30", origin: "eu" });
  await setVehicleArchived(h.actorFor(kuba), old.id, true, "Sprzedane");
  await page.goto(`/pojazdy/${old.id}/nowa-wizyta`);
  await expect(page.getByRole("heading", { name: "Auto jest w archiwum" })).toBeVisible();
  await expect(submit(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Przywróć auto" }).click();
  await expect(submit(page)).toHaveCount(1);
});

test("a stale page (second tab) learns the car is already in, with a link to it", async ({ page }) => {
  const { h, kuba, vehicleId } = await world();
  await signIn(page, "kuba@e2e.test", kuba.id);
  await page.goto(`/pojazdy/${vehicleId}/nowa-wizyta`);
  // Someone else checks it in meanwhile.
  const { checkIn } = await import("@/server/visits/service");
  const visit = await checkIn(h.actorFor(kuba), vehicleId, { mileage: { value: 50000, unit: "km" } });
  await page.getByLabel("Przebieg przy przyjęciu").fill("152 000");
  await submit(page).click();
  await expect(page.locator("[data-form-error]")).toHaveText("To auto jest już w warsztacie.");
  await page.getByRole("link", { name: "Otwórz zlecenie" }).click();
  await expect(page).toHaveURL(new RegExp(`/wizyty/${visit.id}`));
});

test("a missed booking is attached at check-in; 'Nie łącz z tym terminem' leaves it", async ({ page }) => {
  const { h, kuba, ewa, vehicleId } = await world();
  const booking = await missedBooking(ewa.id, vehicleId);
  await signIn(page, "kuba@e2e.test", kuba.id);

  // From the Terminarz booking (W warsztacie → "Termin minął" opens it).
  await page.goto(`/terminarz/${booking.id}`);
  await page.getByRole("link", { name: "Przyjmij auto" }).click();
  await expect(page.getByText(/Przyjęcie z umówionego terminu/)).toBeVisible();
  await expect(page.getByLabel("Prośba klienta (jego słowami)")).toHaveValue(/Wymiana oleju/);
  await page.getByLabel("Przebieg przy przyjęciu").fill("152,000");
  await submit(page).click();
  await expect(page).toHaveURL(/\/wizyty\/[0-9a-f-]{36}$/);
  const { db: conn, appointments, eq } = await db();
  let [after] = await conn.select().from(appointments).where(eq(appointments.id, booking.id));
  expect(after.status).toBe("checked_in");
  expect(after.visitId).not.toBeNull();

  // Another car, opened from its own page: the missed booking is found by itself, and the opt-out works.
  const { createVehicle } = await import("@/server/vehicles/service");
  const { vehicle: second } = await createVehicle(h.actorFor(kuba), ewa.id, { make: "Audi", model: "RS4", origin: "eu" });
  const other = await missedBooking(ewa.id, second.id);
  await page.goto(`/pojazdy/${second.id}/nowa-wizyta`);
  await expect(page.getByText(/Przyjęcie z umówionego terminu/)).toBeVisible();
  await page.getByLabel("Nie łącz z tym terminem").check();
  await page.getByLabel("Przebieg przy przyjęciu").fill("80000");
  await submit(page).click();
  await expect(page).toHaveURL(/\/wizyty\/[0-9a-f-]{36}$/);
  [after] = await conn.select().from(appointments).where(eq(appointments.id, other.id));
  expect(after).toMatchObject({ status: "scheduled", visitId: null });

  // Its car is in now: the Terminarz links the booking instead of a second check-in.
  await page.goto(`/terminarz/${other.id}`);
  await expect(page.getByRole("link", { name: "Przyjmij auto" })).toHaveCount(0);
  await page.getByRole("button", { name: /^Połącz ze zleceniem \d+\/\d{4}$/ }).click();
  await expect.poll(async () => (await conn.select().from(appointments).where(eq(appointments.id, other.id)))[0].status).toBe("checked_in");
  await expect(page.getByRole("button", { name: /^Połącz ze zleceniem/ })).toHaveCount(0);
});

test("workshop view: no ETA, no staff list; the car is assigned to whoever checks it in", async ({ page }) => {
  const { h, vehicleId } = await world();
  const { DEFAULT_EMPLOYEE_CAPABILITIES } = await import("@/lib/capabilities");
  const bartek = await h.createStaff({ email: "bartek@e2e.test", firstName: "Bartek", capabilities: DEFAULT_EMPLOYEE_CAPABILITIES });
  await signIn(page, "bartek@e2e.test", bartek.id);
  await page.goto(`/pojazdy/${vehicleId}/nowa-wizyta`);
  await expect(page.getByLabel("Szacowany odbiór")).toHaveCount(0);
  await expect(page.getByText(/^Przypisani/)).toHaveCount(0);
  await page.getByLabel("Przebieg przy przyjęciu").fill("152000");
  await submit(page).click();
  await expect(page).toHaveURL(/\/wizyty\/[0-9a-f-]{36}$/);
  const { db: conn, visits, eq } = await db();
  const [visit] = await conn.select().from(visits).where(eq(visits.vehicleId, vehicleId));
  expect(visit.assignedEmployeeIds).toEqual([bartek.id]);
});

test("version skew: a stale action and the maintenance answer keep what was typed; the new-version bar reloads", async ({ page }) => {
  const { kuba, vehicleId } = await world();
  await signIn(page, "kuba@e2e.test", kuba.id);
  await page.goto(`/pojazdy/${vehicleId}/nowa-wizyta`);
  await page.getByLabel("Przebieg przy przyjęciu").fill("152000");
  await page.getByLabel("Prośba klienta (jego słowami)").fill("Wymiana klocków");

  // The server no longer knows this page's action (an update happened).
  await page.route("**/*", (route) =>
    route.request().method() === "POST" && route.request().headers()["next-action"]
      ? route.fulfill({ status: 404, headers: { "content-type": "text/plain", "x-nextjs-action-not-found": "1" }, body: "Server action not found." })
      : route.fallback(),
  );
  await submit(page).click();
  await expect(page.locator("[data-form-error]")).toHaveText("Jest nowa wersja aplikacji. Odśwież stronę i spróbuj jeszcze raz.");
  await expect(page.getByLabel("Przebieg przy przyjęciu")).toHaveValue("152000");
  await expect(page.getByLabel("Prośba klienta (jego słowami)")).toHaveValue("Wymiana klocków");
  const bar = page.getByTestId("build-banner");
  await expect(bar).toBeVisible();
  await expect(bar).toBeInViewport();
  await page.unrouteAll({ behavior: "wait" });

  // During the update the front proxy answers 503 JSON.
  await page.route("**/*", (route) =>
    route.request().method() === "POST" && route.request().headers()["next-action"]
      ? route.fulfill({ status: 503, headers: { "content-type": "application/json", "x-jkn-maintenance": "1" }, body: '{"error":"maintenance"}' })
      : route.fallback(),
  );
  await submit(page).click();
  await expect(page.locator("[data-form-error]")).toHaveText("Trwa aktualizacja. Spróbuj za minutę — wpisane dane zostały w formularzu.");
  await expect(page.getByLabel("Prośba klienta (jego słowami)")).toHaveValue("Wymiana klocków");
  await page.unrouteAll({ behavior: "wait" });

  // "Odśwież" loads the current version.
  await Promise.all([page.waitForEvent("load"), bar.getByRole("button", { name: "Odśwież" }).click()]);
  await expect(page.getByLabel("Przebieg przy przyjęciu")).toHaveValue("");
  await expect(page.getByTestId("build-banner")).toHaveCount(0);
});

test("build watcher: a new build reloads an untouched page once, and only shows the bar over typed input", async ({ page }) => {
  const { kuba, vehicleId } = await world();
  await signIn(page, "kuba@e2e.test", kuba.id);
  await page.goto(`/pojazdy/${vehicleId}/nowa-wizyta`);
  const current = await page.locator('meta[name="jkn-build"]').getAttribute("content");
  expect(current).toBeTruthy();
  await page.route("**/api/health/build", (route) => route.fulfill({ json: { build: `${current}-next` } }));
  const backToFront = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

  // Something typed: never reloaded under the user's fingers.
  await page.getByLabel("Prośba klienta (jego słowami)").fill("Nie zgub tego");
  await backToFront();
  await expect(page.getByTestId("build-banner")).toBeVisible();
  await expect(page.getByLabel("Prośba klienta (jego słowami)")).toHaveValue("Nie zgub tego");

  // Nothing typed: it reloads by itself, once (the build still differs after it, so then the bar).
  await page.goto(`/pojazdy/${vehicleId}/nowa-wizyta`);
  // The watcher listens only after hydration.
  await page.waitForLoadState("networkidle");
  await Promise.all([page.waitForEvent("load"), backToFront()]);
  await page.waitForLoadState("networkidle");
  await backToFront();
  await expect(page.getByTestId("build-banner")).toBeVisible();
  await page.unrouteAll({ behavior: "wait" });
});

test("slow network: a tapped button link shows it is loading at once", async ({ page }) => {
  const { kuba, ewa, vehicleId } = await world();
  const booking = await missedBooking(ewa.id, vehicleId);
  await signIn(page, "kuba@e2e.test", kuba.id);
  await page.goto(`/terminarz/${booking.id}`);
  await page.route("**/*", async (route) => {
    if (route.request().headers()["rsc"] === "1") await new Promise((r) => setTimeout(r, 2_000));
    await route.fallback();
  });
  const link = page.getByRole("link", { name: "Przyjmij auto" });
  await link.click();
  await expect(page.locator('a[aria-busy="true"]').or(page.getByText("Ładowanie…"))).toBeVisible({ timeout: 1_000 });
  await expect(page).toHaveURL(/\/nowa-wizyta\?rezerwacja=/, { timeout: 15_000 });
  await page.unrouteAll({ behavior: "wait" });
});
