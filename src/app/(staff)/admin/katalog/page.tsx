import { asc } from "drizzle-orm";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { Card, Page, ScreenHeader } from "@/components/ui/layout";
import { formatKm } from "@/lib/format";
import { requireAdmin } from "@/server/auth/next";
import { db } from "@/server/db/client";
import { serviceActions, serviceCategories } from "@/server/db/schema";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.catalog");
  return { title: t("title") };
}

/** Service-action catalogue seeded from spec §5; editing arrives in phase 1. */
export default async function CatalogPage() {
  await requireAdmin();
  const t = await getTranslations("admin.catalog");
  const [categories, actions] = await Promise.all([
    db.select().from(serviceCategories).orderBy(asc(serviceCategories.sortOrder)),
    db.select().from(serviceActions).orderBy(asc(serviceActions.namePl)),
  ]);
  return (
    <Page>
      <ScreenHeader eyebrow={(await getTranslations("admin"))("title")} title={t("title")} lead={t("lead")} />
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
                    <li key={a.id} className="py-3">
                      <p className="font-semibold">{a.namePl}</p>
                      <p className="text-[15px] text-muted">
                        {t("interval")}: {parts.length ? parts.join(" / ") : t("noInterval")}
                        {a.seasonStart && a.seasonEnd ? ` · ${t("season", { start: a.seasonStart, end: a.seasonEnd })}` : ""}
                        {a.requiresTorque ? ` · ${t("torque")}` : ""}
                        {a.quickAdd ? ` · ${t("quickAdd")}` : ""}
                      </p>
                      {a.notePl && <p className="text-[15px] text-muted">{a.notePl}</p>}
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
