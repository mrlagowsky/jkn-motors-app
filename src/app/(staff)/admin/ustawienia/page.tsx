import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Missing, Notice, Page, ScreenHeader } from "@/components/ui/layout";
import { requireAdmin } from "@/server/auth/next";
import { getSettingsOverview } from "@/server/settings/service";
import { getPath, isMissing, labelKey, SECTION_FIELDS, SECTION_ORDER } from "./fields";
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
  const { values: all, invalid } = await getSettingsOverview();
  const label = (section: string, path: string) => {
    const key = `${section}.${labelKey(path)}`;
    return tf.has(key) ? tf(key as "business.name") : path;
  };
  // Stored values a newer release no longer accepts: those fields run on their defaults until saved again.
  const broken = SECTION_ORDER.filter((s) => (invalid[s]?.length ?? 0) > 0);
  return (
    <Page>
      <ScreenHeader eyebrow={(await getTranslations("admin"))("title")} title={t("title")} lead={t("lead")} />
      {broken.length > 0 && (
        <div className="mb-6">
          <Notice tone="warning">
            <p className="font-bold">{t("invalidStoredTitle")}</p>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              {broken.map((s) => (
                <li key={s}>
                  {tf(`${s}._title` as "business._title")}: {invalid[s]!.map((p) => label(s, p)).join(", ")}
                </li>
              ))}
            </ul>
            <p className="mt-2">{t("invalidStoredLead")}</p>
          </Notice>
        </div>
      )}
      <div className="space-y-3">
        {SECTION_ORDER.map((section) => {
          const values = all[section] as Record<string, unknown>;
          const missing = SECTION_FIELDS[section].filter((d) => isMissing(d, getPath(values, d.path))).length;
          const unused = SECTION_FIELDS[section].every((d) => d.unused);
          return (
            <details key={section} className="group rounded-card border border-line bg-bg2 open:pb-5">
              <summary className="flex min-h-touch cursor-pointer list-none items-center justify-between gap-3 px-5 py-3 font-bold">
                <span>{tf(`${section}._title` as "business._title")}</span>
                <span className="flex items-center gap-3">
                  {invalid[section] && <Missing>{t("checkSection")}</Missing>}
                  {missing > 0 && <Missing>{`${tc("missingValue")}: ${missing}`}</Missing>}
                  {unused && <span className="text-[13px] font-normal text-muted">{t("unused")}</span>}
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
