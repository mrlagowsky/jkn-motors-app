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

test("W warsztacie: cars at work, cars waiting on the yard and planned arrivals, ordered by arrival date either way", async ({ page }) => {
  const h = await helpers();
  const { db } = await import("@/server/db/client");
  const { settings } = await import("@/server/db/schema/catalog");
  await db.insert(settings).values({ key: "booking", value: { days: [1, 2, 3, 4, 5], morningAt: "08:00", afternoonAt: "13:00" } });
  const { addDaysToDay, isPublicHoliday, warsawDay, warsawTime, weekdayOf } = await import("@/lib/calendar");
  const { setClock } = await import("@/server/clock");
  const { createVehicle } = await import("@/server/vehicles/service");
  const { changeStatus, checkIn } = await import("@/server/visits/service");
  const { bookAppointment } = await import("@/server/booking/service");
  const kuba = await h.createStaff({ email: "kuba@e2e.test", role: "admin", firstName: "Kuba" });
  const K = h.actorFor(kuba);
  const car = async (i: number, model: string) => {
    const c = await h.createCustomerRow({ phone: `+4860010050${i}`, firstName: `Klient${i}` });
    return (await createVehicle(K, c.id, { make: "Porsche", model, origin: "eu" })).vehicle;
  };
  const today = warsawDay(new Date());
  const arriveDaysAgo = async (n: number, vehicleId: string) => {
    setClock(() => warsawTime(addDaysToDay(today, -n), "09:00"));
    try {
      return await checkIn(K, vehicleId, { mileage: { value: 10000, unit: "km" }, intakeChecked: INTAKE });
    } finally {
      setClock(null);
    }
  };
  // At work: one in diagnosis (2 days in) and one on hold (4 days in). On the yard: two cars waiting to start, 3 days and 1 day in.
  const working = await arriveDaysAgo(2, (await car(1, "911 Turbo")).id);
  await changeStatus(K, working.id, "diagnosing");
  const held = await arriveDaysAgo(4, (await car(6, "Taycan")).id);
  await changeStatus(K, held.id, "diagnosing");
  await changeStatus(K, held.id, "on_hold", { comment: "Klient się zastanawia" });
  await arriveDaysAgo(3, (await car(2, "Cayman")).id);
  await arriveDaysAgo(1, (await car(3, "Boxster")).id);
  // Two arrivals booked by staff on open days a week apart.
  const openFrom = (d: string) => {
    while (![1, 2, 3, 4, 5].includes(weekdayOf(d)) || isPublicHoliday(d)) d = addDaysToDay(d, 1);
    return d;
  };
  const soon = openFrom(addDaysToDay(today, 3));
  const later = openFrom(addDaysToDay(soon, 7));
  await bookAppointment(K, { vehicleId: (await car(4, "Macan")).id, categoryId: "mechanika", what: "Wymiana oleju", slot: { day: soon, part: "morning" }, bay: "auto" });
  await bookAppointment(K, { vehicleId: (await car(5, "Panamera")).id, categoryId: "mechanika", what: "Hamulce", slot: { day: later, part: "afternoon" }, bay: "auto" });

  await staffSignIn(page, "kuba@e2e.test", kuba.id);
  await page.goto("/warsztat");
  const MODELS = ["911 Turbo", "Taycan", "Cayman", "Boxster", "Macan", "Panamera"];
  const models = async (section: string) =>
    (await page.locator(`#${section} li`).allTextContents()).map((text) => MODELS.find((m) => text.includes(m)));
  await expect(page.locator("#w-pracy li")).toHaveCount(2);
  expect(await models("w-pracy")).toEqual(["Taycan", "911 Turbo"]);
  await expect(page.locator("#w-pracy")).toContainText("Wstrzymane");
  // Earliest arrival first: the car in for 3 days, then the one from yesterday; the nearer booking first.
  expect(await models("na-placu")).toEqual(["Cayman", "Boxster"]);
  await expect(page.locator("#na-placu")).toContainText("Czeka na rozpoczęcie");
  expect(await models("przyjazdy")).toEqual(["Macan", "Panamera"]);
  await expect(page.locator("#przyjazdy")).toContainText("Wymiana oleju");

  await page.getByRole("link", { name: "↓ Najpóźniej" }).click();
  await expect(page).toHaveURL(/kolejnosc=najpozniej/);
  expect(await models("w-pracy")).toEqual(["911 Turbo", "Taycan"]);
  expect(await models("na-placu")).toEqual(["Boxster", "Cayman"]);
  expect(await models("przyjazdy")).toEqual(["Panamera", "Macan"]);
});

test("Booking: the customer picks a free drop-off and moves it; staff find it in the Terminarz and check the car in from it", async ({ page, browser }) => {
  const h = await helpers();
  const { db } = await import("@/server/db/client");
  const { settings } = await import("@/server/db/schema/catalog");
  const { appointments } = await import("@/server/db/schema/booking");
  const { eq } = await import("drizzle-orm");
  await db.insert(settings).values({ key: "booking", value: { days: [1, 2, 3, 4, 5], morningAt: "08:00", afternoonAt: "13:00" } });
  const kuba = await h.createStaff({ email: "kuba@e2e.test", role: "admin", firstName: "Kuba" });
  const ewa = await h.createCustomerRow({ phone: "+48600100400", email: "ewa@e2e.test", firstName: "Ewa" });
  const { createVehicle } = await import("@/server/vehicles/service");
  const { vehicle } = await createVehicle(h.actorFor(kuba), ewa.id, { make: "BMW", model: "M3", origin: "eu", plate: "WX 346EW" });

  // Ewa books the first free drop-off for a mechanical job.
  const customer = await newPhone(browser);
  await customerSignIn(customer.page, "600 100 400");
  await customer.page.goto("/umow");
  await expect(customer.page.getByText("Kiedy przywieziesz auto?")).toBeVisible();
  const first = await customer.page.locator("input[name=slot]:not([disabled])").first().getAttribute("value");
  await customer.page.locator("label", { has: customer.page.locator(`input[value="${first}"]`) }).click();
  await customer.page.getByLabel("Co mamy zrobić?").fill("Wymiana oleju");
  await customer.page.getByRole("button", { name: "Rezerwuję" }).click();
  await expect(customer.page).toHaveURL(/\/terminy\?rezerwacja=/);
  await expect(customer.page.getByText("Zarezerwowane. Potwierdzenie wysłaliśmy — do zobaczenia!")).toBeVisible();

  // She moves it to the next free half-day.
  await customer.page.getByRole("link", { name: "Zmień termin" }).click();
  const moveTo = await customer.page.locator("input[name=slot]:not([disabled])").nth(1).getAttribute("value");
  await customer.page.locator("label", { has: customer.page.locator(`input[value="${moveTo}"]`) }).click();
  await customer.page.getByRole("button", { name: "Zmień na ten termin" }).click();
  await expect(customer.page).toHaveURL(/\/terminy\?rezerwacja=/);
  const [booked] = await db.select().from(appointments).where(eq(appointments.vehicleId, vehicle.id));
  expect(`${booked.day}:${booked.part === "morning" ? 0 : 1}`).toBe(moveTo);
  await customer.ctx.close();

  // Kuba finds it in the Terminarz and checks the car in from the booking.
  await staffSignIn(page, "kuba@e2e.test", kuba.id);
  await page.goto(`/terminarz?dzien=${booked.day}`);
  await page.getByRole("link", { name: /BMW M3/ }).first().click();
  await expect(page).toHaveURL(new RegExp(`/terminarz/${booked.id}$`));
  await page.getByRole("link", { name: "Przyjmij auto" }).click();
  await expect(page.getByText(/Przyjęcie z rezerwacji/)).toBeVisible();
  await expect(page.getByLabel("Prośba klienta (jego słowami)")).toHaveValue("Wymiana oleju");
  await page.getByLabel("Przebieg przy przyjęciu").fill("154000");
  await page.getByRole("button", { name: "Przyjmij auto" }).click();
  await expect(page).toHaveURL(/\/wizyty\/[0-9a-f-]{36}$/);
  const [after] = await db.select().from(appointments).where(eq(appointments.id, booked.id));
  expect(after.status).toBe("checked_in");
  expect(after.visitId).not.toBeNull();
});
