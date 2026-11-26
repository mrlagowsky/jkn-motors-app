import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Notice, Page } from "@/components/ui/layout";
import { StatusChip } from "@/components/ui/status";
import { Tabs } from "@/components/ui/tabs";
import { formatDate } from "@/lib/format";
import { requireStaff } from "@/server/auth/next";
import { hasCapability, isWorkshopView } from "@/server/authz/capabilities";
import { isDomainError } from "@/server/errors";
import { quotesForStaff } from "@/server/quotes/service";
import { getVisitForStaff } from "@/server/visits/queries";
import { ControlTab } from "./control-tab";
import { ItemsTab } from "./items-tab";
import { MediaTab } from "./media-tab";
import { OverviewTab } from "./overview-tab";
import { TaskTab } from "./task-tab";
import { UpdatesTab } from "./updates-tab";

const TABS = ["przeglad", "pozycje", "media", "aktualnosci", "kontrola"] as const;
type Tab = (typeof TABS)[number];
const TAB_KEYS: Record<Tab, string> = { przeglad: "overview", pozycje: "items", media: "media", aktualnosci: "updates", kontrola: "control" };
const SIMPLE_TAB_KEYS: Record<Tab, "task" | "items" | "progress" | "control"> = { przeglad: "task", pozycje: "items", media: "progress", aktualnosci: "progress", kontrola: "control" };

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("visit");
  return { title: t("tabs.overview") };
}

/**
 * One zlecenie for staff: header, notices, tab navigation; each tab's body lives
 * in its own file (overview-tab, items-tab, media-tab, updates-tab, control-tab).
 */
export default async function VisitPage({ params, searchParams }: PageProps<"/wizyty/[id]">) {
  const actor = await requireStaff();
  const { id } = await params;
  const sp = await searchParams;
  const requested: Tab = TABS.includes(sp.tab as Tab) ? (sp.tab as Tab) : "przeglad";
  // The simple workshop view (owner feedback 26.11.2026): customer by first name, fewer tabs, no office tools.
  const simple = isWorkshopView(actor.user);
  let data;
  try {
    data = await getVisitForStaff(actor, id);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  const t = await getTranslations("visit");
  const tl = await getTranslations("labels");
  const tw = await getTranslations("workshopView.visit");
  const twv = await getTranslations("workshopView");
  const { visit, vehicle, customer, profile, items, media, updates } = data;
  const locked = !!visit.lockedAt;
  // Quotes (phase 3): what waits for the customer, and what can be sent next.
  const quoteData = await quotesForStaff(actor, visit.id);
  const canSendInitial = !locked && !visit.isBackfill && !visit.scopeApproval && ["checked_in", "diagnosing", "on_hold", "quote_pending"].includes(visit.status);
  const canSendAdditional = !locked && !!visit.scopeApproval && ["in_progress", "waiting_parts", "on_hold"].includes(visit.status);
  // Workshop view tabs: Zadanie · Pozycje · Zdjęcia i postęp (media + updates) · Kontrola only when it is the step.
  const showControl =
    ["quality_check", "ready", "delivered"].includes(visit.status) &&
    (hasCapability(actor.user, "quality.check") || hasCapability(actor.user, "records.close"));
  const shownTabs: readonly Tab[] = simple ? (["przeglad", "pozycje", "aktualnosci", ...(showControl ? (["kontrola"] as const) : [])] as Tab[]) : TABS;
  const mapped: Tab = simple && requested === "media" ? "aktualnosci" : requested;
  const tab: Tab = shownTabs.includes(mapped) ? mapped : "przeglad";
  const tabLabel = (k: Tab) => (simple ? tw(`tabs.${SIMPLE_TAB_KEYS[k]}`) : t(`tabs.${TAB_KEYS[k]}`));

  return (
    <Page>
      <header className="mb-5 space-y-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {/* Historic entries have no order number (owner feedback 26.11.2026). */}
          <p className="eyebrow">{visit.number ? t("number", { number: visit.number }) : t("backfill")}</p>
          <StatusChip status={visit.status} />
          {profile.vip && <span className="rounded border border-red px-1.5 text-[12px] font-bold text-red2">{tl("vip")}</span>}
          {visit.previousNumber && <span className="text-[13px] text-muted">{t("previousNumber", { number: visit.previousNumber })}</span>}
        </div>
        <h1 className="display text-[clamp(1.8rem,8vw,2.6rem)]">
          {vehicle.make} {vehicle.model}
        </h1>
        <p className="text-muted">
          <Link href={`/pojazdy/${vehicle.id}` as Route} className="underline underline-offset-4">{t("openVehicle")}</Link>
          {vehicle.plate ? ` · ${vehicle.plate}` : ""}
          {" · "}
          {simple ? (
            // Workshop view: the first name only, no customer card (owner decision 3).
            <span>{twv("customerFirstName", { name: customer.firstName })}</span>
          ) : (
            <Link href={`/klienci/${customer.id}` as Route} className="underline underline-offset-4">
              {customer.firstName} {customer.lastName}
            </Link>
          )}
        </p>
      </header>
      {locked && <div className="mb-4"><Notice tone="info">{t("locked", { date: formatDate(visit.lockedAt) })}</Notice></div>}
      {/* "Zakończ wpis historyczny" sits below its pozycje (items-tab.tsx). */}
      {visit.isBackfill && (
        <div className="mb-4">
          <Notice tone="warning">
            {t("backfill")}
            {visit.externalWorkshopName ? ` · ${t("externalWorkshop", { name: visit.externalWorkshopName })}` : ""}
          </Notice>
        </div>
      )}

      <Tabs
        current={tab}
        items={shownTabs.map((k) => ({
          key: k,
          label: tabLabel(k),
          href: `/wizyty/${visit.id}?tab=${k}`,
          count: k === "pozycje" ? items.length : k === "media" ? media.length : k === "aktualnosci" ? (simple ? media.length : updates.length) : undefined,
        }))}
      />

      {tab === "przeglad" && (simple ? <TaskTab actor={actor} data={data} /> : <OverviewTab actor={actor} data={data} quoteData={quoteData} canSendInitial={canSendInitial} />)}
      {/* Quotes are sent by the office: the workshop view gets no send buttons. */}
      {tab === "pozycje" && (
        <ItemsTab actor={actor} data={data} quoteData={quoteData} canSendInitial={!simple && canSendInitial} canSendAdditional={!simple && canSendAdditional} simple={simple} />
      )}
      {tab === "media" && <MediaTab actor={actor} data={data} />}
      {tab === "aktualnosci" && <UpdatesTab data={data} simple={simple} />}
      {tab === "kontrola" && <ControlTab actor={actor} data={data} />}
    </Page>
  );
}
