import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { ButtonLink } from "@/components/ui/button";
import { ChevronRightIcon } from "@/components/ui/icons";
import { Card, Page, ScreenHeader } from "@/components/ui/layout";
import { formatKm } from "@/lib/format";
import { requireAdmin } from "@/server/auth/next";
import { listCatalog } from "@/server/catalog/service";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.catalog");
  return { title: t("title") };
}

/** Service-action catalogue (spec §9): default intervals, seasons, torque flag, quick add. */
export default async function CatalogPage() {
  await requireAdmin();
  const t = await getTranslations("admin.catalog");
  const { categories, actions } = await listCatalog();
  return (
    <Page>
      <ScreenHeader
        eyebrow={(await getTranslations("admin"))("title")}
        title={t("title")}
        lead={t("lead")}
        action={<ButtonLink href="/admin/katalog/nowa">{t("add")}</ButtonLink>}
      />
      <div className="space-y-6">
        {categories.map((cat) => {
          const items = actions.filter((a) => a.categoryId === cat.id);
          if (items.length === 0) return null;
          return (
            <Card key={cat.id}>
              <Eyebrow className="mb-3">{cat.name}</Eyebrow>
              <ul className="divide-y divide-line">
                {items.map((a) => {
                  const parts = [
                    a.intervalMonths ? t("months", { n: a.intervalMonths }) : null,
                    a.intervalKm ? formatKm(a.intervalKm) : null,
                  ].filter(Boolean);
                  return (
                    <li key={a.id}>
                      <Link href={`/admin/katalog/${a.id}` as Route} className={`flex min-h-touch items-center justify-between gap-3 py-3 hover:text-red2 ${a.active ? "" : "opacity-60"}`}>
                        <span className="min-w-0">
                          <span className="block font-semibold">
                            {a.namePl}
                            {!a.active && <span className="ml-2 text-[13px] font-normal text-muted">({t("archived")})</span>}
                          </span>
                          <span className="block text-[15px] text-muted">
                            {t("interval")}: {parts.length ? parts.join(" / ") : t("noInterval")}
                            {a.seasonStart && a.seasonEnd ? ` · ${t("season", { start: a.seasonStart, end: a.seasonEnd })}` : ""}
                            {a.requiresTorque ? ` · ${t("torque")}` : ""}
                            {a.quickAdd ? ` · ${t("quickAdd")}` : ""}
                          </span>
                          {a.whyItMattersPl && <span className="block text-[15px] text-muted">„{a.whyItMattersPl}”</span>}
                        </span>
                        <ChevronRightIcon className="shrink-0 text-muted" />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </Card>
          );
        })}
        <Card>
          <Eyebrow className="mb-3">{t("categories")}</Eyebrow>
          <ul className="space-y-2">
            {categories.map((c) => (
              <li key={c.id}>
                <span className="font-semibold">{c.name}</span>
                <span className="text-muted"> · {c.items.map((i) => i.name).join(", ")}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </Page>
  );
}
