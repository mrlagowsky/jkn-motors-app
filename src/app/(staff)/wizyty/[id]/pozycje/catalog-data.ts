import "server-only";
import { asc, eq } from "drizzle-orm";
import { vehicleIntervals, withVehicleIntervals } from "@/server/catalog/intervals";
import { db } from "@/server/db/client";
import { serviceActions, serviceCategories } from "@/server/db/schema";
import { quickAddActions } from "@/server/visits/items";
import type { CatalogAction } from "./item-logic";

/**
 * The active catalogue for one car's item forms: each action with the car's
 * effective interval (per-car override, F7) and its source, the categories,
 * and the most-used actions ("Najczęstsze").
 */
export async function loadItemCatalog(vehicleId: string) {
  const [actions, categories, frequent, overrides] = await Promise.all([
    db.select().from(serviceActions).where(eq(serviceActions.active, true)).orderBy(asc(serviceActions.namePl)),
    db.select({ id: serviceCategories.id, name: serviceCategories.name }).from(serviceCategories).orderBy(asc(serviceCategories.sortOrder)),
    quickAddActions(),
    vehicleIntervals(db, vehicleId),
  ]);
  const catalog: CatalogAction[] = withVehicleIntervals(
    actions.map((a) => ({
      id: a.id,
      namePl: a.namePl,
      categoryId: a.categoryId,
      defaultKind: a.defaultKind,
      intervalMonths: a.intervalMonths,
      intervalKm: a.intervalKm,
      seasonStart: a.seasonStart,
      requiresTorque: a.requiresTorque,
    })),
    overrides,
  );
  return { catalog, categories, frequentIds: frequent.map((a) => a.id) };
}
