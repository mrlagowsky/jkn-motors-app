import type { Route } from "next";
import { and, eq } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { ButtonLink } from "@/components/ui/button";
import { Notice, Page, ScreenHeader } from "@/components/ui/layout";
import { warsawDay } from "@/lib/calendar";
import { formatDate, formatKm } from "@/lib/format";
import { requireStaff } from "@/server/auth/next";
import { hasCapability } from "@/server/authz/capabilities";
import { now } from "@/server/clock";
import { db } from "@/server/db/client";
import { quotes } from "@/server/db/schema";
import { isDomainError } from "@/server/errors";
import { getSettings } from "@/server/settings/service";
import { getVisitForStaff, staffDirectory } from "@/server/visits/queries";
import { needsExtraApproval } from "@/server/visits/rules";
import { ItemsBatchForm } from "./batch-form";
import { lineFromAction, type BatchDraft } from "./batch-logic";
import { loadItemCatalog } from "./catalog-data";
import { newItemDefaults } from "./item-logic";

/**
 * /wizyty/[id]/pozycje/nowa: several pozycje at once (?akcja=<id> ticks one
 * already, e.g. from a quick-add chip). Every entry shares the zlecenie's one
 * draft: the form stores it against `initial` without the akcja line
 * (batchBase) and ticks the akcja line into a restored draft (withPreselected).
 */
export async function BatchPage({ visitId, actionId }: { visitId: string; actionId?: string }) {
  const actor = await requireStaff();
  let data;
  try {
    data = await getVisitForStaff(actor, visitId);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  const t = await getTranslations("itemsBatch");
  const tv = await getTranslations("visit");
  const tq = await getTranslations("quotes");
  const { visit, vehicle } = data;
  const eyebrow = `${visit.number ? tv("number", { number: visit.number }) : tv("backfill")} · ${vehicle.make} ${vehicle.model}`;

  // The same gates as the domain (assertEditable, the quote lock), shown before anything is typed.
  const editable = visit.status !== "cancelled" && (!visit.lockedAt || hasCapability(actor.user, "records.edit_closed"));
  const [openInitial] = await db
    .select({ id: quotes.id })
    .from(quotes)
    .where(and(eq(quotes.visitId, visit.id), eq(quotes.type, "initial"), eq(quotes.status, "sent")))
    .limit(1);
  if (!editable || openInitial) {
    return (
      <Page>
        <ScreenHeader eyebrow={eyebrow} title={t("title")} />
        <div className="space-y-4">
          <Notice tone="warning">{openInitial ? tq("lockedNote") : t("notEditable")}</Notice>
          <ButtonLink href={`/wizyty/${visit.id}?tab=pozycje` as Route} variant="secondary" block>
            {t("backToVisit")}
          </ButtonLink>
        </div>
      </Page>
    );
  }

  const [{ catalog, categories, frequentIds }, staff, pricing, checklists] = await Promise.all([
    loadItemCatalog(vehicle.id),
    staffDirectory(actor),
    getSettings("pricing"),
    getSettings("checklists"),
  ]);
  const today = warsawDay(now());
  const extra = needsExtraApproval({ scopeApproved: !!visit.scopeApproval, isBackfill: visit.isBackfill });
  const defaults = newItemDefaults({ isBackfill: visit.isBackfill, scopeApproved: !!visit.scopeApproval, checkedInAt: visit.checkedInAt }, actor.user.id, today);
  const action = actionId ? catalog.find((a) => a.id === actionId) : undefined;
  const initial: BatchDraft = {
    lines: action ? [lineFromAction(action, true)] : [],
    shared: {
      performedBy: defaults.performedBy,
      // A historic entry's pozycje take its date; the form sends none.
      performedAt: visit.isBackfill ? "" : defaults.performedAt,
      vatRate: String(pricing.defaultVatRate),
      visibleToCustomer: true,
      // R2 once per batch, "W ramach zatwierdzonego zakresu" preselected (owner decision 26.11.2026).
      extraMethod: extra ? "in_scope" : "",
      extraAt: "",
      extraNote: "",
    },
    nextCustom: 0,
  };
  const backfillLine = visit.isBackfill
    ? [
        t("backfillNotice", { date: formatDate(visit.checkedInAt) }),
        visit.externalWorkshopName ? tv("externalWorkshop", { name: visit.externalWorkshopName }) : null,
        visit.mileageInKm != null ? formatKm(visit.mileageInKm) : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : null;

  return (
    <Page>
      <ScreenHeader eyebrow={eyebrow} title={t("title")} />
      {backfillLine && (
        <div className="mb-6">
          <Notice tone="warning">{backfillLine}</Notice>
        </div>
      )}
      <ItemsBatchForm
        visitId={visit.id}
        initial={initial}
        today={today}
        backfill={visit.isBackfill ? { day: warsawDay(visit.checkedInAt), external: visit.externalWorkshopName } : null}
        visitItems={data.items.map((i) => ({ id: i.id, name: i.name }))}
        catalog={catalog}
        categories={categories}
        frequentIds={frequentIds}
        staff={staff.map((s) => ({ id: s.id, firstName: s.firstName, lastName: s.lastName ?? "" }))}
        canEditCosts={hasCapability(actor.user, "costs.edit")}
        labourRateGrosze={pricing.labourRateNetGrosze}
        needsExtraApproval={extra}
        torqueRequired={checklists.torqueRequired}
        mileageInKm={visit.mileageInKm}
        recommendations={data.recommendations.filter((r) => r.status === "open" || r.status === "scheduled").map((r) => ({ id: r.id, title: r.title }))}
      />
    </Page>
  );
}
