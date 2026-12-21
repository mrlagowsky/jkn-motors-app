import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { LiveSearch } from "@/components/staff/live-search";
import { VehicleList, VehicleSearch } from "@/components/staff/vehicle-search";
import { CountUp } from "@/components/ui/count-up";
import { ChevronRightIcon } from "@/components/ui/icons";
import { Page, ScreenHeader } from "@/components/ui/layout";
import { requireStaff } from "@/server/auth/next";
import { isWorkshopView } from "@/server/authz/capabilities";
import { arrivalsToday } from "@/server/booking/service";
import { recentFor, recentVehicles } from "@/server/search/service";
import { todayCounts } from "@/server/staff/queries";
import { staffCounts } from "@/server/visits/queries";
import { SystemBanner } from "./system-banner";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("staff.search");
  return { title: t("title") };
}

/**
 * Staff home: one search field, recently opened, today's counts (spec §9).
 * The workshop view searches cars only (plate, VIN, make, order number) — no tiles.
 */
export default async function StaffHomePage() {
  const actor = await requireStaff();
  const t = await getTranslations("staff.search");
  const ts = await getTranslations("search");
  if (isWorkshopView(actor.user)) {
    const tw = await getTranslations("workshopView.search");
    const recent = await recentVehicles(actor, 10);
    return (
      <Page>
        <ScreenHeader title={t("title")} lead={tw("lead")} />
        <VehicleSearch
          renderEmpty={
            <section className="mt-10">
              <Eyebrow className="mb-4">{ts("recentTitle")}</Eyebrow>
              {recent.length === 0 ? <p className="text-muted">{ts("recentEmpty")}</p> : <VehicleList rows={recent} checkIn={false} />}
            </section>
          }
        />
      </Page>
    );
  }
  const [counts, visitCounts, recent, arrivals] = await Promise.all([todayCounts(actor), staffCounts(actor), recentFor(actor), arrivalsToday(actor)]);
  const tiles = [
    { key: "arrivalsToday", value: arrivals, href: "/terminarz" },
    { key: "inWorkshop", value: visitCounts.inWorkshop, href: "/warsztat" },
    { key: "ready", value: visitCounts.ready, href: "/warsztat#do-wydania" },
    // The quotes themselves, not the cars (owner 22.12.2026).
    { key: "awaitingDecision", value: visitCounts.awaitingDecision, href: "/warsztat/wyceny" },
    { key: "requests", value: counts.requests, href: "/do-kontaktu?tab=prosby" },
    { key: "failedMessages", value: counts.failedMessages, href: "/do-kontaktu?tab=problemy", alert: counts.failedMessages > 0 },
  ] as const;
  return (
    <Page>
      <ScreenHeader title={t("title")} />
      <SystemBanner actor={actor} />
      <LiveSearch
        renderEmpty={
          <section className="mt-10 space-y-10">
            <div>
              <Eyebrow className="mb-4">{t("todayTitle")}</Eyebrow>
              <ul className="grid grid-cols-2 gap-3 sm:gap-4">
                {tiles.map((tile) => (
                  <li key={tile.key} className="jkn-rise">
                    <Link href={tile.href as Route} className="group block h-full">
                      <div
                        className={`flex h-full flex-col justify-between gap-4 rounded-card border bg-bg2 p-5 transition-[border-color,transform] duration-200 group-hover:border-muted group-active:scale-[0.98] sm:p-6 ${
                          "alert" in tile && tile.alert ? "border-danger/60" : "border-line"
                        }`}
                      >
                        <p className={`display text-[2.75rem] ${"alert" in tile && tile.alert ? "text-danger" : ""}`}>
                          <CountUp value={tile.value} />
                        </p>
                        <p className="text-[15px] leading-snug text-muted">{t(tile.key)}</p>
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <Eyebrow className="mb-4">{ts("recentTitle")}</Eyebrow>
              {recent.length === 0 ? (
                <p className="text-muted">{ts("recentEmpty")}</p>
              ) : (
                <ul className="overflow-hidden rounded-card border border-line bg-bg2">
                  {recent.map((r) => (
                    <li key={`${r.type}-${r.id}`} className="jkn-rise border-b border-line last:border-b-0">
                      <Link
                        href={(r.type === "customer" ? `/klienci/${r.id}` : `/pojazdy/${r.id}`) as Route}
                        className="flex min-h-[60px] items-center gap-4 px-5 py-3 transition-colors hover:bg-bg3"
                      >
                        <span className="label w-14 shrink-0 text-muted">{ts(r.type === "customer" ? "typeCustomer" : "typeVehicle")}</span>
                        <span className="min-w-0 flex-1 truncate font-semibold">{r.label}</span>
                        {r.sub && <span className="shrink-0 text-[15px] text-muted">{r.sub}</span>}
                        <ChevronRightIcon className="shrink-0 text-muted" />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        }
      />
    </Page>
  );
}
