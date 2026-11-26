import { expect, type Browser, type Page } from "@playwright/test";
import { helpers } from "./db";

/** Shared steps for the end-to-end specs: a phone, staff and customer sign-in. */

export const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "pl-PL", timezoneId: "Europe/Warsaw" };

export async function staffSignIn(page: Page, email: string, userId: string) {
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

export async function customerSignIn(page: Page, phoneNumber: string) {
  const h = await helpers();
  await page.goto("/logowanie");
  await page.getByLabel("E-mail lub telefon").fill(phoneNumber);
  await page.getByRole("button", { name: "Wyślij kod" }).click();
  await expect(page).toHaveURL(/\/logowanie\/kod/);
  const sms = await h.lastMessageTo(`+48${phoneNumber.replace(/\D/g, "")}`);
  await page.getByLabel("Kod (6 cyfr)").fill(h.codeIn(sms.bodyRendered)!);
  await page.getByRole("button", { name: "Zaloguj się" }).click();
  await expect(page).toHaveURL(/\/garaz/);
}

export async function newPhone(browser: Browser) {
  const ctx = await browser.newContext(phone);
  return { ctx, page: await ctx.newPage() };
}
