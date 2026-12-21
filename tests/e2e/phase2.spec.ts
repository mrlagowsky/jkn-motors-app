import { expect, test } from "@playwright/test";
import { helpers } from "./db";
import { customerSignIn, newPhone, staffSignIn } from "./flows";

/**
 * Phase 2 gate (build spec §15): engagement. Scenarios 4 (reminders, the call
 * list and booking), 7 (a campaign from the creator to an opt-out) and
 * 8 (events, waitlist, the day-before reminder). The worker does not run
 * here: the engine, campaign runs and deliveries are invoked directly.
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

/** The first working day at least `min` days from today (Warsaw), as YYYY-MM-DD. */
async function workingDayAfter(min: number) {
  const { addDaysToDay, isWorkingDay, warsawDay } = await import("@/lib/calendar");
  let day = addDaysToDay(warsawDay(new Date()), min);
  while (!isWorkingDay(day)) day = addDaysToDay(day, 1);
  return day;
}

const ddmm = (day: string) => `${day.slice(8, 10)}.${day.slice(5, 7)}.${day.slice(0, 4)}`;

test("Scenario 4: a reminder without consent reaches the call list; the customer books from the car's page; staff confirm the date", async ({ page, browser }) => {
  const h = await helpers();
  const { addDaysToDay, warsawDay } = await import("@/lib/calendar");
  const kuba = await h.createStaff({ email: "kuba@e2e.test", role: "admin", firstName: "Kuba" });
  const ewa = await h.createCustomerRow({ phone: "+48600800900", email: "ewa@e2e.test", firstName: "Ewa" });
  const { createVehicle } = await import("@/server/vehicles/service");
  const { vehicle } = await createVehicle(h.actorFor(kuba), ewa.id, { make: "Porsche", model: "911", origin: "eu", plate: "WX 911EW" });
  const { createManualReminder } = await import("@/server/reminders/service");
  await createManualReminder(h.actorFor(kuba), { vehicleId: vehicle.id, title: "Wymiana opon na zimowe", dueDate: addDaysToDay(warsawDay(new Date()), 10), dueKm: null });
  const { runRemindersForVehicle } = await import("@/server/reminders/engine");
  await runRemindersForVehicle(vehicle.id);

  // No service-reminder consent: nothing is sent, the call list has her.
  const { db } = await import("@/server/db/client");
  const { outboundMessages } = await import("@/server/db/schema/messaging");
  const { eq } = await import("drizzle-orm");
  expect(await db.select().from(outboundMessages).where(eq(outboundMessages.userId, ewa.id))).toHaveLength(0);
  await staffSignIn(page, "kuba@e2e.test", kuba.id);
  await page.goto("/do-kontaktu");
  const row = page.locator("li").filter({ hasText: "Wymiana opon na zimowe" });
  await expect(row).toContainText("Ewa");
  await expect(row.getByRole("link", { name: "Zadzwoń" })).toHaveAttribute("href", "tel:+48600800900");

  // Ewa books from her car's page with the one "Umów wizytę" button: what is due is filled in.
  const customer = await newPhone(browser);
  await customerSignIn(customer.page, "600 800 900");
  await customer.page.goto("/terminy");
  await expect(customer.page.locator("li").filter({ hasText: "Wymiana opon na zimowe" }).getByRole("link", { name: "Umów" })).toHaveCount(0);
  await customer.page.goto(`/garaz/${vehicle.id}`);
  await customer.page.getByRole("link", { name: "Umów wizytę", exact: true }).click();
  await expect(customer.page.getByLabel("Opisz krótko, co się dzieje (opcjonalnie)")).toHaveValue("Wymiana opon na zimowe");
  const day = await workingDayAfter(3);
  await customer.page.getByLabel("Dzień 1").fill(day);
  await customer.page.getByRole("button", { name: "Wyślij prośbę" }).click();
  await expect(customer.page.getByRole("heading", { name: "Prośba wysłana" })).toBeVisible();

  // Kuba confirms 9:00 on that day.
  await page.goto("/do-kontaktu?tab=prosby");
  await page.getByRole("link", { name: /Prośba o termin/ }).click();
  await expect(page.getByText(`${ddmm(day)} godzina jeszcze nieznana`)).toBeVisible();
  await page.getByLabel("Dzień", { exact: true }).fill(day);
  await page.getByLabel("Godzina").fill("09:00");
  await page.getByRole("button", { name: "Potwierdź i powiadom klienta" }).click();
  await expect(page.getByText(`Zamknięte: termin potwierdzony · ${ddmm(day)}, 09:00`)).toBeVisible();

  // The customer sees the date with a calendar link; the reminder is booked and off the call list.
  await customer.page.goto("/terminy");
  await expect(customer.page.getByText("Umówione wizyty")).toBeVisible();
  await expect(customer.page.getByRole("link", { name: "Dodaj do kalendarza" })).toBeVisible();
  await page.goto("/do-kontaktu");
  await expect(page.locator("li").filter({ hasText: "Wymiana opon na zimowe" })).toHaveCount(0);
  await customer.ctx.close();
});

test("Scenario 7: VIP + Porsche from the creator — consent filter, test send first, results, opt-out at once", async ({ page, browser }) => {
  const h = await helpers();
  const { db } = await import("@/server/db/client");
  const { customerProfiles } = await import("@/server/db/schema/users");
  const { recordConsents, hasConsent } = await import("@/server/consents/service");
  const { createVehicle } = await import("@/server/vehicles/service");
  const { eq } = await import("drizzle-orm");
  const kuba = await h.createStaff({ email: "kuba@e2e.test", role: "admin", firstName: "Kuba" });
  const make = async (i: number, opts: { vip: boolean; brand: string; consent: boolean }) => {
    const c = await h.createCustomerRow({ phone: `+4860070${String(1000 + i)}`, email: `k${i}@e2e.test`, firstName: `Klient${i}` });
    if (opts.vip) await db.update(customerProfiles).set({ vip: true }).where(eq(customerProfiles.userId, c.id));
    await createVehicle(h.actorFor(kuba), c.id, { make: opts.brand, model: "911", origin: "eu" });
    if (opts.consent) await recordConsents(db, c.id, { marketing_email: true }, { method: "app" }, { actorId: c.id });
    return c;
  };
  const vips = [await make(1, { vip: true, brand: "Porsche", consent: true }), await make(2, { vip: true, brand: "Porsche", consent: true })];
  await make(3, { vip: true, brand: "Porsche", consent: false });
  await make(4, { vip: false, brand: "Porsche", consent: true });
  await make(5, { vip: true, brand: "BMW", consent: true });

  await staffSignIn(page, "kuba@e2e.test", kuba.id);
  page.on("dialog", (d) => void d.accept());
  await page.goto("/admin/kampanie");
  await page.getByLabel("Rodzaj").selectOption("news");
  await page.getByLabel("Nazwa (dla zespołu)").fill("Nowe godziny otwarcia");
  await page.getByRole("button", { name: "Utwórz szkic" }).click();
  await expect(page).toHaveURL(/krok=odbiorcy/);

  // Audience: VIP + Porsche. Three match; the one without consent is skipped.
  await page.getByLabel("VIP", { exact: true }).selectOption("only");
  await page.getByLabel("Marki").fill("Porsche");
  await page.getByLabel("Marki").blur(); // comma lists apply when the field is left
  await expect(page.getByText("3 klientów pasuje")).toBeVisible();
  await expect(page.getByText("brak zgody: 1")).toBeVisible();

  // Message: e-mail only.
  await page.getByRole("link", { name: "2. Treść" }).click();
  await page.getByLabel("SMS", { exact: true }).uncheck();
  await page.getByLabel("Temat").fill("Nowe godziny otwarcia");
  const text = page.getByLabel("Tekst", { exact: true }).first();
  await text.fill("Cześć {imię}, od listopada pracujemy też w soboty.");
  await expect(page.getByText("Zapisano szkic.")).toBeVisible();

  // Sending is blocked until a test went out.
  await page.getByRole("link", { name: "4. Podsumowanie" }).click();
  await page.getByRole("button", { name: "Wyślij", exact: true }).click();
  await expect(page.getByText("Najpierw wyślij test tej wersji kampanii")).toBeVisible();
  await page.getByRole("button", { name: "Wyślij test do mnie" }).click();
  await expect(page.getByText("Test wysłany: E-mail.")).toBeVisible();
  await page.getByRole("button", { name: "Wyślij", exact: true }).click();
  await expect(page).toHaveURL(/krok=wyniki/);

  // The worker's run: two e-mails, each with its own opt-out link.
  const { campaigns } = await import("@/server/db/schema/campaigns");
  const { outboundMessages } = await import("@/server/db/schema/messaging");
  const [c] = await db.select().from(campaigns).where(eq(campaigns.name, "Nowe godziny otwarcia"));
  const { runCampaign } = await import("@/server/campaigns/send");
  await runCampaign(c.id, c.nextRunAt!.toISOString());
  const queued = await db.select().from(outboundMessages).where(eq(outboundMessages.campaignId, c.id));
  expect(queued.map((m) => m.userId).sort()).toEqual(vips.map((v) => v.id).sort());
  const { deliverMessage } = await import("@/server/messaging/deliver");
  for (const m of queued) await deliverMessage(m.id, 0);

  // Klient1 opts out from the e-mail's last line, without signing in.
  const mine = queued.find((m) => m.userId === vips[0].id)!;
  const optOut = mine.bodyRendered.match(/Rezygnacja: (\S+)$/)![1];
  const reader = await newPhone(browser);
  await reader.page.goto(optOut);
  await reader.page.getByRole("button", { name: "Wypisz mnie" }).click();
  await expect(reader.page.getByText("Gotowe. Nie wyślemy Ci już e-maili z ofertami.")).toBeVisible();
  expect(await hasConsent(vips[0].id, "marketing_email")).toBe(false);
  await reader.ctx.close();

  // Results: two delivered, one opt-out.
  await page.goto(`/admin/kampanie/${c.id}?krok=wyniki`);
  const stat = (label: string) => page.locator("main li").filter({ has: page.getByText(label, { exact: true }) });
  await expect(stat("Doręczone")).toContainText("2");
  await expect(stat("Rezygnacje")).toContainText("1");
});

test("Scenario 8: beyond capacity goes to the waitlist; 'Będę' guests get the day-before reminder", async ({ browser }) => {
  const h = await helpers();
  const { db } = await import("@/server/db/client");
  const { events, eventRsvps } = await import("@/server/db/schema/campaigns");
  const { outboundMessages } = await import("@/server/db/schema/messaging");
  const { eq } = await import("drizzle-orm");
  const { addDaysToDay, warsawTime } = await import("@/lib/calendar");
  const kuba = await h.createStaff({ email: "kuba@e2e.test", role: "admin", firstName: "Kuba" });
  const { createCampaign } = await import("@/server/campaigns/service");
  const c = await createCampaign(h.actorFor(kuba), { name: "Cars & Coffee", type: "event" });
  const eventId = c.extras.eventId!;
  // A day whose eve allows sending, so the reminder goes out the day before.
  const eve = await workingDayAfter(2);
  const day = addDaysToDay(eve, 1);
  await db.update(events).set({ title: "Cars & Coffee w JKN", capacity: 1, startsAt: warsawTime(day, "18:00") }).where(eq(events.id, eventId));
  const a = await h.createCustomerRow({ phone: "+48600800901", firstName: "Adam" });
  const b = await h.createCustomerRow({ phone: "+48600800902", firstName: "Basia" });

  const first = await newPhone(browser);
  await customerSignIn(first.page, "600 800 901");
  await first.page.goto(`/wydarzenia/${eventId}`);
  await expect(first.page.getByText("Zostało 1 miejsce")).toBeVisible();
  await first.page.getByRole("button", { name: "Będę" }).click();
  await expect(first.page.getByText("Do zobaczenia!")).toBeVisible();

  const second = await newPhone(browser);
  await customerSignIn(second.page, "600 800 902");
  await second.page.goto(`/wydarzenia/${eventId}`);
  await expect(second.page.getByText("Komplet — zapisz się na listę rezerwową.")).toBeVisible();
  await second.page.getByRole("button", { name: "Będę" }).click();
  await expect(second.page.getByText("Wszystkie miejsca są zajęte.", { exact: false })).toBeVisible();
  await second.page.reload();
  await expect(second.page.getByText("Jesteś na liście rezerwowej.")).toBeVisible();

  const rows = await db.select().from(eventRsvps).where(eq(eventRsvps.eventId, eventId));
  expect(Object.fromEntries(rows.map((r) => [r.customerId, r.status]))).toEqual({ [a.id]: "yes", [b.id]: "waitlist" });

  // The daily run on the eve: only the confirmed guest is reminded.
  const { setClock } = await import("@/server/clock");
  const { sendEventReminders } = await import("@/server/events/service");
  setClock(() => warsawTime(eve, "08:00"));
  try {
    expect(await sendEventReminders()).toBe(1);
  } finally {
    setClock(null);
  }
  const reminders = await db.select().from(outboundMessages).where(eq(outboundMessages.templateKey, "event_reminder"));
  expect(reminders.map((m) => m.userId)).toEqual([a.id]);
  await first.ctx.close();
  await second.ctx.close();
});

test("Konto → Powiadomienia changes channels without granting the push-marketing consent", async ({ page }) => {
  const h = await helpers();
  const c = await h.createCustomerRow({ phone: "+48600800903", firstName: "Celina" });
  await customerSignIn(page, "600 800 903");
  await page.goto("/konto");
  await page.getByLabel("Postęp prac: SMS").uncheck();
  await page.getByRole("button", { name: "Zapisz powiadomienia" }).click();
  await expect(page.getByText("Zapisaliśmy Twoje ustawienia powiadomień.")).toBeVisible();

  const { db } = await import("@/server/db/client");
  const { customerProfiles } = await import("@/server/db/schema/users");
  const { eq } = await import("drizzle-orm");
  const { hasConsent } = await import("@/server/consents/service");
  const [profile] = await db.select().from(customerProfiles).where(eq(customerProfiles.userId, c.id));
  expect(profile.notificationPrefs.progress?.sms).toBe(false);
  expect(await hasConsent(c.id, "marketing_push")).toBe(false);
});
