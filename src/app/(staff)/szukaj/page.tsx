import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { SearchIcon } from "@/components/ui/icons";
import { Card, Page, ScreenHeader } from "@/components/ui/layout";
import { requireStaff } from "@/server/auth/next";
import { todayCounts } from "@/server/staff/queries";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("staff.search");
  return { title: t("title") };
}

/** Staff home: one search field (phase 1) and today's counts. */
export default async function StaffHomePage() {
  const actor = await requireStaff();
  const t = await getTranslations("staff.search");
  const counts = await todayCounts(actor);
  const tiles = [
    { key: "inWorkshop", value: counts.inWorkshop },
    { key: "ready", value: counts.ready },
    { key: "requests", value: counts.requests },
    { key: "failedMessages", value: counts.failedMessages, alert: counts.failedMessages > 0 },
  ] as const;
  return (
    <Page>
      <ScreenHeader title={t("title")} />
      <div className="relative mb-2">
        <SearchIcon className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-muted" />
        <input
          type="search"
          disabled
          aria-label={t("placeholder")}
          placeholder={t("placeholder")}
          className="block min-h-14 w-full rounded-full border border-line bg-bg2 pr-4 pl-12 text-[17px] placeholder:text-muted disabled:opacity-70"
        />
      </div>
      <p className="mb-8 text-[15px] text-muted">{t("comingSoon")}</p>

      <Eyebrow className="mb-3">{t("todayTitle")}</Eyebrow>
      <ul className="grid grid-cols-2 gap-3">
        {tiles.map((tile) => (
          <Card as="li" key={tile.key} className={"alert" in tile && tile.alert ? "border-danger/60" : ""}>
            <p className={`display text-4xl ${"alert" in tile && tile.alert ? "text-danger" : ""}`}>{tile.value}</p>
            <p className="mt-2 text-[15px] text-muted">{t(tile.key)}</p>
          </Card>
        ))}
      </ul>
    </Page>
  );
}
