import { eq } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Page, ScreenHeader } from "@/components/ui/layout";
import { warsawDay } from "@/lib/calendar";
import { formatDate } from "@/lib/format";
import { moneyToInput } from "@/lib/money";
import { requireStaff } from "@/server/auth/next";
import { hasCapability } from "@/server/authz/capabilities";
import { now } from "@/server/clock";
import { db } from "@/server/db/client";
import { serviceItems } from "@/server/db/schema";
import { isDomainError } from "@/server/errors";
import { getSettings } from "@/server/settings/service";
import { getVisitForStaff, staffDirectory } from "@/server/visits/queries";
import { editReasonRequired, needsExtraApproval } from "@/server/visits/rules";
import { loadItemCatalog } from "./catalog-data";
import { ItemForm } from "./item-form";
import { dueFrom, newItemDefaults, type ItemDraft } from "./item-logic";

/** One pozycja in the single form: "edit item", or a duplicate of one (?z=); several new ones go through the batch form. */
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
  const tv = await getTranslations("visit");
  const visit = data.visit;
  const [{ catalog, categories }, staff, pricing, checklists] = await Promise.all([
    // Each action with this car's own interval where it has one (F7).
    loadItemCatalog(visit.vehicleId),
    staffDirectory(actor),
    getSettings("pricing"),
    getSettings("checklists"),
  ]);
  const sourceId = itemId ?? duplicateOf;
  const [source] = sourceId ? await db.select().from(serviceItems).where(eq(serviceItems.id, sourceId)).limit(1) : [];
  if (itemId && (!source || source.visitId !== visitId)) notFound();
  const canEditCosts = hasCapability(actor.user, "costs.edit");
  const today = warsawDay(now());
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
        grossMax: canEditCosts && source.grossMaxGrosze ? moneyToInput(source.grossMaxGrosze) : "",
        priceEstimated: source.priceEstimated,
        performedBy: itemId ? source.performedBy ?? "" : defaults.performedBy,
        // F5: a historic entry's pozycje keep their date; the form shows it, never sends it.
        performedAt: visit.isBackfill ? "" : itemId ? (source.performedAt ? warsawDay(source.performedAt) : "") : defaults.performedAt,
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
        grossMax: "",
        priceEstimated: false,
        performedBy: defaults.performedBy,
        performedAt: visit.isBackfill ? "" : defaults.performedAt,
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
  // The day shown on a historic entry: the pozycja's own (older records may differ), else the entry's.
  const backfillDay = visit.isBackfill ? formatDate(itemId && source?.performedAt ? source.performedAt : visit.checkedInAt) : null;

  return (
    <Page>
      <ScreenHeader eyebrow={`${visit.number ? tv("number", { number: visit.number }) : tv("backfill")} · ${data.vehicle.make} ${data.vehicle.model}`} title={itemId ? t("editTitle") : t("newTitle")} />
      <ItemForm
        visitId={visitId}
        itemId={itemId ?? null}
        // A catalogue pre-fill or a duplicate keeps its own draft, apart from the blank form's.
        prefill={itemId ? null : action ? `a-${action.id}` : source ? `z-${source.id}` : null}
        initial={initial}
        today={today}
        backfill={visit.isBackfill ? { external: visit.externalWorkshopName, date: backfillDay ?? "", dueBase: warsawDay(visit.checkedInAt) } : null}
        visitItems={data.items.map((i) => ({ id: i.id, name: i.name }))}
        catalog={catalog}
        categories={categories}
        staff={staff.map((s) => ({ id: s.id, firstName: s.firstName, lastName: s.lastName ?? "" }))}
        canEditCosts={canEditCosts}
        labourRateGrosze={pricing.labourRateNetGrosze}
        needsExtraApproval={!itemId && needsExtraApproval({ scopeApproved: !!visit.scopeApproval, isBackfill: visit.isBackfill })}
        reasonRequired={editReasonRequired({ locked: !!visit.lockedAt, isBackfill: visit.isBackfill, change: itemId ? "update" : "create" })}
        torqueRequired={checklists.torqueRequired}
        mileageInKm={visit.mileageInKm}
        recommendations={data.recommendations.filter((r) => r.status === "open" || r.status === "scheduled").map((r) => ({ id: r.id, title: r.title }))}
      />
    </Page>
  );
}
