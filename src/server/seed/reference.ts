import { readFileSync } from "node:fs";
import { join } from "node:path";
import { count } from "drizzle-orm";
import { db } from "../db/client";
import { serviceActions, serviceCategories } from "../db/schema";
import { CATALOG_SEED } from "./catalog";

type ServicesJson = { categories: { id: string; name: string; items: { id: string; name: string; desc: string }[] }[] };

/**
 * Service categories from docs/spec/data/services.json (the website's list).
 * Reference data the app never edits, so a re-run brings them up to date.
 */
export async function seedCategories(): Promise<number> {
  const services = JSON.parse(readFileSync(join(process.cwd(), "docs", "spec", "data", "services.json"), "utf8")) as ServicesJson;
  for (const [i, c] of services.categories.entries()) {
    await db
      .insert(serviceCategories)
      .values({ id: c.id, name: c.name, sortOrder: i, items: c.items })
      .onConflictDoUpdate({ target: serviceCategories.id, set: { name: c.name, sortOrder: i, items: c.items } });
  }
  return services.categories.length;
}

/**
 * The built-in catalogue (build spec §5) goes into an empty catalogue only.
 * From then on the catalogue belongs to the admin (Administracja → Katalog):
 * names are the only key and admins rename them, so a re-run must not add
 * a renamed action back under its old name. Built-in actions missing by name
 * (renamed, or new in a later release) are listed, never inserted.
 */
export async function seedServiceActions(): Promise<{ added: number; notInCatalogue: string[] }> {
  return db.transaction(async (tx) => {
    const [{ n }] = await tx.select({ n: count() }).from(serviceActions);
    if (n === 0) {
      await tx.insert(serviceActions).values(CATALOG_SEED.map((a) => ({ ...a })));
      return { added: CATALOG_SEED.length, notInCatalogue: [] };
    }
    const names = new Set((await tx.select({ name: serviceActions.namePl }).from(serviceActions)).map((r) => r.name));
    return { added: 0, notInCatalogue: CATALOG_SEED.map((a) => a.namePl).filter((name) => !names.has(name)) };
  });
}
