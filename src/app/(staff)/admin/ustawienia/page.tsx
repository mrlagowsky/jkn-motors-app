import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Missing, Page, ScreenHeader } from "@/components/ui/layout";
import { requireAdmin } from "@/server/auth/next";
import { getAllSettings } from "@/server/settings/service";
import { getPath, SECTION_FIELDS, SECTION_ORDER } from "./fields";
import { SectionForm } from "./section-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.settings");
  return { title: t("title") };
}

/** Business facts that may change live here, not in code or env vars (spec §12). */
export default async function SettingsPage() {
  await requireAdmin();
  const t = await getTranslations("admin.settings");
  const tf = await getTranslations("settingsFields");
  const tc = await getTranslations("common");
  const all = await getAllSettings();
  return (
    <Page>
      <ScreenHeader eyebrow={(await getTranslations("admin"))("title")} title={t("title")} lead={t("lead")} />
      <div className="space-y-3">
        {SECTION_ORDER.map((section) => {
          const values = all[section] as Record<string, unknown>;
          const missing = SECTION_FIELDS[section].filter((d) => d.nullable && getPath(values, d.path) == null).length;
          return (
            <details key={section} className="group rounded-card border border-line bg-bg2 open:pb-5">
              <summary className="flex min-h-touch cursor-pointer list-none items-center justify-between gap-3 px-5 py-3 font-bold">
                <span>{tf(`${section}._title` as "business._title")}</span>
                <span className="flex items-center gap-3">
                  {missing > 0 && <Missing>{`${tc("missingValue")}: ${missing}`}</Missing>}
                  <span aria-hidden="true" className="text-muted transition-transform group-open:rotate-90">
                    ›
                  </span>
                </span>
              </summary>
              <div className="px-5 pt-2">
                <SectionForm section={section} values={values} />
              </div>
            </details>
          );
        })}
      </div>
    </Page>
  );
}
