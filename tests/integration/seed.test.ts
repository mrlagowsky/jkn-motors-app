import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { closeDb, db } from "@/server/db/client";
import { messageTemplates, serviceActions } from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import { CATALOG_SEED } from "@/server/seed/catalog";
import { seedCategories, seedServiceActions } from "@/server/seed/reference";
import { seedTemplates } from "@/server/seed/templates";
import { resetDb } from "../helpers/db";

beforeEach(async () => {
  await resetDb();
});
afterAll(async () => {
  await stopProducer();
  await closeDb();
});

describe("npm run db:seed is safe to re-run (build spec §11)", () => {
  it("fills an empty catalogue once; a renamed or archived action never comes back", async () => {
    expect(await seedCategories()).toBeGreaterThan(0);
    expect(await seedServiceActions()).toEqual({ added: CATALOG_SEED.length, notInCatalogue: [] });

    // The owner's own wording, and an action he doesn't offer.
    await db.update(serviceActions).set({ namePl: "Wymiana oleju" }).where(eq(serviceActions.namePl, "Olej silnikowy i filtr"));
    await db.update(serviceActions).set({ active: false }).where(eq(serviceActions.namePl, "Filtr kabinowy"));

    expect(await seedCategories()).toBeGreaterThan(0);
    expect(await seedServiceActions()).toEqual({ added: 0, notInCatalogue: ["Olej silnikowy i filtr"] });
    const rows = await db.select().from(serviceActions);
    expect(rows).toHaveLength(CATALOG_SEED.length);
    expect(rows.find((r) => r.namePl === "Olej silnikowy i filtr")).toBeUndefined();
    expect(rows.find((r) => r.namePl === "Filtr kabinowy")?.active).toBe(false);
  });

  it("adds missing templates and leaves an admin's edit alone", async () => {
    const first = await seedTemplates();
    expect(first.added).toBeGreaterThan(0);
    const where = and(eq(messageTemplates.key, "visit_ready"), eq(messageTemplates.channel, "sms"));
    await db.update(messageTemplates).set({ bodyPl: "Auto {pojazd} gotowe. {link}" }).where(where);
    await db.delete(messageTemplates).where(and(eq(messageTemplates.key, "sign_in_code"), eq(messageTemplates.channel, "sms")));

    const again = await seedTemplates();
    expect(again.added).toBe(1);
    expect((await db.select().from(messageTemplates).where(where))[0].bodyPl).toBe("Auto {pojazd} gotowe. {link}");
  });
});
