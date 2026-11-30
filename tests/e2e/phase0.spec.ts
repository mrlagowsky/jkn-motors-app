import { expect, test, type Browser, type Page } from "@playwright/test";
import { helpers } from "./db";

test.describe.configure({ mode: "serial" });

const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "pl-PL", timezoneId: "Europe/Warsaw" };

async function staffSignIn(page: Page, email: string, userId: string) {
  const h = await helpers();
  await page.goto("/zespol/logowanie");
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Hasło").fill(h.TEST_PASSWORD);
  await page.getByRole("button", { name: "Dalej" }).click();
  await expect(page).toHaveURL(/\/zespol\/2fa/);
  await page.getByLabel("Kod", { exact: true }).fill(await h.totpFor(userId));
  await page.getByRole("button", { name: "Zaloguj się" }).click();
  // Home by view (1.1.0): the office and admins land on /szukaj, the workshop view on /zadania.
  await expect(page).toHaveURL(/\/(szukaj|zadania)$/);
}

async function newPhone(browser: Browser) {
  const ctx = await browser.newContext(phone);
  return { ctx, page: await ctx.newPage() };
}

test.beforeEach(async () => {
  const h = await helpers();
  await h.resetDb();
});

test("Phase 0 gate: an employee signs in with 2FA; a new customer gets an invite and activates", async ({ page, browser }) => {
  const h = await helpers();
  const admin = await h.createStaff({ email: "kuba@e2e.test", role: "admin", firstName: "Kuba" });

  // Anonymous visit to a staff screen → staff sign-in, keeping the target.
  await page.goto("/szukaj");
  await expect(page).toHaveURL(/\/zespol\/logowanie\?next=%2Fszukaj/);
  await staffSignIn(page, "kuba@e2e.test", admin.id);
  await expect(page.getByRole("heading", { name: "Szukaj" })).toBeVisible();

  // "+" → Nowy klient (spec §9).
  await page.getByRole("button", { name: "Dodaj nowy" }).click();
  await page.getByRole("menuitem", { name: "Nowy klient" }).click();
  await expect(page).toHaveURL(/\/nowy-klient$/);
  // Search first (spec §3), then details → car (later) → consents (at activation).
  await page.getByRole("button", { name: "To nowy klient" }).click();
  await page.getByLabel("Imię", { exact: true }).fill("Ola");
  await page.getByLabel("Nazwisko", { exact: true }).fill("Testowa");
  await page.getByLabel("Telefon", { exact: true }).fill("600 700 800");
  await page.getByLabel("E-mail", { exact: true }).fill("ola@e2e.test");
  await page.getByRole("button", { name: "Dalej" }).click();
  await page.getByText("Dodam auto później").click();
  await page.getByRole("button", { name: "Dalej" }).click();
  await page.getByRole("button", { name: "Klient zdecyduje przy aktywacji" }).click();
  await expect(page.getByText("Zaproszenie wysłane e-mailem na ola@e2e.test.")).toBeVisible();

  // The invite e-mail (fake provider) carries the activation link.
  const invite = await h.lastMessageTo("ola@e2e.test");
  expect(invite.subject).toBe("Twoje konto JKN Motors jest gotowe");
  const link = h.linkIn(invite.bodyRendered)!;

  // The customer opens it on their own phone.
  const customer = await newPhone(browser);
  await customer.page.goto(link);
  await expect(customer.page.getByRole("heading", { name: "Cześć Ola!" })).toBeVisible();
  const reminders = customer.page.getByLabel("Przypomnienia serwisowe");
  await expect(reminders).not.toBeChecked(); // all consents off by default
  await customer.page.getByText("Przypomnienia serwisowe", { exact: true }).click();
  await expect(reminders).toBeChecked();
  await customer.page.getByRole("button", { name: "Aktywuj konto" }).click();
  await expect(customer.page).toHaveURL(/\/witaj$/);
  await expect(customer.page.getByRole("heading", { name: "Gotowe" })).toBeVisible();
  await customer.page.getByRole("link", { name: "Przejdź do garażu" }).click();
  await expect(customer.page.getByRole("heading", { name: "Cześć, Ola" })).toBeVisible();

  // Customers never reach staff screens.
  await customer.page.goto("/szukaj");
  await expect(customer.page).toHaveURL(/\/garaz$/);
  await customer.page.goto("/admin/zespol");
  await expect(customer.page).toHaveURL(/\/garaz$/);

  // Konto shows the consent the customer chose.
  await customer.page.goto("/konto");
  await expect(customer.page.getByLabel("Przypomnienia serwisowe")).toBeChecked();
  await expect(customer.page.getByLabel("Oferty i wydarzenia SMS-em")).not.toBeChecked();
  await customer.ctx.close();
});

test("a returning customer signs in with a 6-digit code", async ({ page }) => {
  const h = await helpers();
  await h.createCustomerRow({ phone: "+48600700801", email: "marcin@e2e.test", firstName: "Marcin" });
  await page.goto("/logowanie");
  await page.getByLabel("E-mail lub telefon").fill("600 700 801");
  await page.getByRole("button", { name: "Wyślij kod" }).click();
  await expect(page).toHaveURL(/\/logowanie\/kod/);
  const sms = await h.lastMessageTo("+48600700801");
  await page.getByLabel("Kod (6 cyfr)").fill(h.codeIn(sms.bodyRendered)!);
  await page.getByRole("button", { name: "Zaloguj się" }).click();
  await expect(page.getByRole("heading", { name: "Cześć, Marcin" })).toBeVisible();
});

test("the customer sign-in page sends staff to their own sign-in with a full-width button (375 px)", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  await expect(page).toHaveURL(/\/logowanie$/);
  const staff = page.getByRole("link", { name: "Logowanie dla zespołu" });
  await expect(staff).toBeVisible();
  expect((await staff.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  await staff.click();
  await expect(page).toHaveURL(/\/zespol\/logowanie$/);
});

test("deactivating an employee signs them out at once (spec §15 scenario 9)", async ({ page, browser }) => {
  const h = await helpers();
  const admin = await h.createStaff({ email: "admin2@e2e.test", role: "admin", firstName: "Kuba" });
  const emp = await h.createStaff({ email: "krzysztof@e2e.test", firstName: "Krzysztof", capabilities: ["customers.create"] });

  const employee = await newPhone(browser);
  await staffSignIn(employee.page, "krzysztof@e2e.test", emp.id);

  await staffSignIn(page, "admin2@e2e.test", admin.id);
  await page.goto("/admin/zespol");
  await page.getByRole("link", { name: /Krzysztof/ }).click();
  await page.getByRole("button", { name: "Dezaktywuj" }).click();
  await expect(page.getByText("Konto dezaktywowane, sesje zakończone.")).toBeVisible();

  await employee.page.reload();
  await expect(employee.page).toHaveURL(/\/zespol\/logowanie/);
  await employee.ctx.close();
});
