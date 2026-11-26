import { and, eq } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { Notice, Page, ScreenHeader } from "@/components/ui/layout";
import { warsawDay } from "@/lib/calendar";
import type { Actor } from "@/server/authz/actor";
import { hasCapability } from "@/server/authz/capabilities";
import { now } from "@/server/clock";
import { db } from "@/server/db/client";
import { visits } from "@/server/db/schema";
import { getSettings } from "@/server/settings/service";
import type { getVehicleForStaff } from "@/server/vehicles/service";
import { staffDirectory } from "@/server/visits/queries";
import type { BatchDraft } from "@/app/(staff)/wizyty/[id]/pozycje/batch-logic";
import { loadItemCatalog } from "@/app/(staff)/wizyty/[id]/pozycje/catalog-data";
import { BackfillForm, type BackfillDraft } from "./backfill-form";

/**
 * ?wpis=historyczny: "Dodaj wpis historyczny" for this car on ONE screen —
 * date, workshop, mileage and the pozycje from the paper card, saved in one
 * go (owner feedback 26.11.2026). No order number.
 */
export async function BackfillEntry({ actor, data }: { actor: Actor; data: Awaited<ReturnType<typeof getVehicleForStaff>> }) {
  const t = await getTranslations("checkIn");
  const te = await getTranslations("errors");
  const { vehicle } = data;
  const header = <ScreenHeader eyebrow={`${vehicle.make} ${vehicle.model}${vehicle.plate ? ` · ${vehicle.plate}` : ""}`} title={t("backfillTitle")} />;
  // A historic entry belongs to the owner at the time: an ownerless car is attached to a customer first.
  if (!data.owner) {
    return (
      <Page>
        {header}
        <Notice tone="warning">{te("vehicle_no_owner")}</Notice>
      </Page>
    );
  }

  const [{ catalog, categories, frequentIds }, staff, pricing, entries] = await Promise.all([
    loadItemCatalog(vehicle.id),
    staffDirectory(actor),
    getSettings("pricing"),
    // The car's historic entries now: a draft whose save went through after all is not offered again.
    db.select({ id: visits.id }).from(visits).where(and(eq(visits.vehicleId, vehicle.id), eq(visits.isBackfill, true))),
  ]);
  const batch: BatchDraft = {
    lines: [],
    shared: { performedBy: "", performedAt: "", vatRate: String(pricing.defaultVatRate), visibleToCustomer: true, extraMethod: "", extraAt: "", extraNote: "" },
    nextCustom: 0,
  };
  const initial: BackfillDraft = { date: "", workshop: "", mileage: "", unit: vehicle.origin === "usa" ? "mi" : "km", request: "", batch };

  return (
    <Page>
      {header}
      <BackfillForm
        vehicleId={vehicle.id}
        initial={initial}
        today={warsawDay(now())}
        entries={entries.map((e) => ({ id: e.id, name: "" }))}
        catalog={catalog}
        categories={categories}
        frequentIds={frequentIds}
        staff={staff.map((s) => ({ id: s.id, firstName: s.firstName, lastName: s.lastName ?? "" }))}
        canEditCosts={hasCapability(actor.user, "costs.edit")}
        labourRateGrosze={pricing.labourRateNetGrosze}
      />
    </Page>
  );
}
