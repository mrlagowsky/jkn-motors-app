import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { LiveSearch } from "@/components/staff/live-search";
import { Card, Page, ScreenHeader } from "@/components/ui/layout";
import { requireStaff } from "@/server/auth/next";
import { recentFor } from "@/server/search/service";
import { todayCounts } from "@/server/staff/queries";
import { staffCounts } from "@/server/visits/queries";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("staff.search");
  return { title: t("title") };
}

/** Staff home: one search field, recently opened, today's counts (spec §9). */
export default async function StaffHomePage() {
  const actor = await requireStaff();
  const t = await getTranslations("staff.search");
  const ts = await getTranslations("search");
  const [counts, visitCounts, recent] = await Promise.all([todayCounts(actor), staffCounts(actor), recentFor(actor)]);
  const tiles = [
    { key: "inWorkshop", value: visitCounts.inWorkshop, href: "/warsztat" },
    { key: "ready", value: visitCounts.ready, href: "/warsztat" },
    { key: "requests", value: counts.requests, href: "/do-kontaktu?tab=prosby" },
    { key: "failedMessages", value: counts.failedMessages, href: "/do-kontaktu?tab=problemy", alert: counts.failedMessages > 0 },
  ] as const;
  return (
    <Page>
      <ScreenHeader title={t("title")} />
      <LiveSearch
        renderEmpty={
          <section className="mt-6 space-y-6">
            <div>
              <Eyebrow className="mb-3">{t("todayTitle")}</Eyebrow>
              <ul className="grid grid-cols-2 gap-3">
                {tiles.map((tile) => (
                  <li key={tile.key}>
                    <Link href={tile.href as Route}>
                      <Card as="div" className={"alert" in tile && tile.alert ? "border-danger/60" : ""}>
                        <p className={`display text-4xl ${"alert" in tile && tile.alert ? "text-danger" : ""}`}>{tile.value}</p>
                        <p className="mt-2 text-[15px] text-muted">{t(tile.key)}</p>
                      </Card>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <Eyebrow className="mb-2">{ts("recentTitle")}</Eyebrow>
              {recent.length === 0 ? (
                <p className="text-muted">{ts("recentEmpty")}</p>
              ) : (
                <ul className="divide-y divide-line border-y border-line">
                  {recent.map((r) => (
                    <li key={`${r.type}-${r.id}`}>
                      <Link
                        href={(r.type === "customer" ? `/klienci/${r.id}` : `/pojazdy/${r.id}`) as Route}
                        className="flex min-h-touch items-center justify-between gap-3 py-2 hover:text-red2"
                      >
                        <span className="font-semibold">{r.label}</span>
                        {r.sub && <span className="text-[15px] text-muted">{r.sub}</span>}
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
