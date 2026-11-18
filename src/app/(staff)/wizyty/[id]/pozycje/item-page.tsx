import { asc, eq } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Page, ScreenHeader } from "@/components/ui/layout";
import { warsawDay } from "@/lib/calendar";
import { moneyToInput } from "@/lib/money";
import { requireStaff } from "@/server/auth/next";
import { hasCapability } from "@/server/authz/capabilities";
import { now } from "@/server/clock";
import { db } from "@/server/db/client";
import { serviceActions, serviceCategories, serviceItems } from "@/server/db/schema";
import { isDomainError } from "@/server/errors";
import { getSettings } from "@/server/settings/service";
import { getVisitForStaff, staffDirectory } from "@/server/visits/queries";
import { needsExtraApproval } from "@/server/visits/rules";
import { ItemForm } from "./item-form";
import { dueFrom, newItemDefaults, type ItemDraft } from "./item-logic";

/** Shared by "new item" (optionally pre-filled from a catalogue action or a duplicated item) and "edit item". */
export async function ItemPage({ visitId, itemId, actionId, duplicateOf }: { visitId: string; itemId?: string; actionId?: string; duplicateOf?: string }) {
  const actor = await requireStaff();
  let data;
  try {
    data = await getVisitForStaff(actor, visitId);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  const t = await getTranslations("itemForm");
  const [catalog, categories, staff, pricing] = await Promise.all([
    db.select().from(serviceActions).where(eq(serviceActions.active, true)).orderBy(asc(serviceActions.namePl)),
    db.select({ id: serviceCategories.id, name: serviceCategories.name }).from(serviceCategories).orderBy(asc(serviceCategories.sortOrder)),
    staffDirectory(),
    getSettings("pricing"),
  ]);
  const sourceId = itemId ?? duplicateOf;
  const [source] = sourceId ? await db.select().from(serviceItems).where(eq(serviceItems.id, sourceId)).limit(1) : [];
  if (itemId && (!source || source.visitId !== visitId)) notFound();
  const canEditCosts = hasCapability(actor.user, "costs.edit");
  const today = warsawDay(now());
  const visit = data.visit;
  const defaults = newItemDefaults({ isBackfill: visit.isBackfill, scopeApproved: !!visit.scopeApproval, checkedInAt: visit.checkedInAt }, actor.user.id, today);
  const action = actionId ? catalog.find((a) => a.id === actionId) : null;
  // The next date counts from the day the work was done (a past record's own date).
  const dueBase = defaults.performedAt || today;

  const initial: ItemDraft = source
    ? {
        serviceActionId: source.serviceActionId ?? "",
        name: source.name,
        kind: source.kind,
        component: source.component ?? "",
        description: source.description ?? "",
        parts: source.parts.map((p) => ({ name: p.name, brand: p.brand ?? "", partNo: p.partNo ?? "", qty: String(p.qty) })),
        labourHours: source.labourHours != null ? String(source.labourHours).replace(".", ",") : "",
        labourNet: canEditCosts && source.labourNetGrosze ? moneyToInput(source.labourNetGrosze) : "",
        partsNet: canEditCosts && source.partsNetGrosze ? moneyToInput(source.partsNetGrosze) : "",
        vatRate: String(source.vatRate ?? pricing.defaultVatRate),
        performedBy: itemId ? source.performedBy ?? "" : defaults.performedBy,
        performedAt: itemId ? (source.performedAt ? warsawDay(source.performedAt) : "") : defaults.performedAt,
        torqueConfirmed: itemId ? source.torqueConfirmed : false,
        extraMethod: "",
        extraAt: "",
        extraNote: "",
        nextDueDate: source.nextDueDate ?? "",
        nextDueKm: source.nextDueKm != null ? String(source.nextDueKm) : "",
        visibleToCustomer: source.visibleToCustomer,
        resolvesRecommendationId: source.resolvesRecommendationId ?? "",
        editReason: "",
      }
    : {
        serviceActionId: action?.id ?? "",
        name: action?.namePl ?? "",
        kind: action?.defaultKind ?? "other",
        component: "",
        description: "",
        parts: [],
        labourHours: "",
        labourNet: "",
        partsNet: "",
        vatRate: String(pricing.defaultVatRate),
        performedBy: defaults.performedBy,
        performedAt: defaults.performedAt,
        torqueConfirmed: false,
        extraMethod: "",
        extraAt: "",
        extraNote: "",
        nextDueDate: dueFrom(dueBase, action ?? null) ?? "",
        nextDueKm: action?.intervalKm && visit.mileageInKm != null ? String(visit.mileageInKm + action.intervalKm) : "",
        visibleToCustomer: true,
        resolvesRecommendationId: "",
        editReason: "",
      };

  return (
    <Page>
      <ScreenHeader eyebrow={`${visit.number} · ${data.vehicle.make} ${data.vehicle.model}`} title={itemId ? t("editTitle") : t("newTitle")} />
      <ItemForm
        visitId={visitId}
        itemId={itemId ?? null}
        // A catalogue pre-fill or a duplicate keeps its own draft, apart from the blank form's.
        prefill={itemId ? null : action ? `a-${action.id}` : source ? `z-${source.id}` : null}
        initial={initial}
        today={today}
        backfill={visit.isBackfill ? { external: visit.externalWorkshopName } : null}
        visitItems={data.items.map((i) => ({ id: i.id, name: i.name }))}
        catalog={catalog.map((a) => ({ id: a.id, namePl: a.namePl, categoryId: a.categoryId, defaultKind: a.defaultKind, intervalMonths: a.intervalMonths, intervalKm: a.intervalKm, seasonStart: a.seasonStart, requiresTorque: a.requiresTorque }))}
        categories={categories}
        staff={staff}
        canEditCosts={canEditCosts}
        labourRateGrosze={pricing.labourRateNetGrosze}
        needsExtraApproval={!itemId && needsExtraApproval({ scopeApproved: !!visit.scopeApproval, isBackfill: visit.isBackfill })}
        locked={!!visit.lockedAt}
        mileageInKm={visit.mileageInKm}
        recommendations={data.recommendations.filter((r) => r.status === "open" || r.status === "scheduled").map((r) => ({ id: r.id, title: r.title }))}
      />
    </Page>
  );
}
