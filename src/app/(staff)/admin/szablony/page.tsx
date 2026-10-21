import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ChevronRightIcon } from "@/components/ui/icons";
import { Card, Page, ScreenHeader } from "@/components/ui/layout";
import { smsInfo } from "@/lib/sms";
import { requireAdmin } from "@/server/auth/next";
import { editingRules, listTemplates } from "@/server/messaging/template-admin";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.templates");
  return { title: t("title") };
}

/** Message templates per event and channel (spec §6, §9), seeded from spec §6 and package §8.2. */
export default async function TemplatesPage() {
  await requireAdmin();
  const t = await getTranslations("admin.templates");
  const tm = await getTranslations("customer.messages.channel");
  const templates = await listTemplates();
  return (
    <Page>
      <ScreenHeader eyebrow={(await getTranslations("admin"))("title")} title={t("title")} lead={t("lead")} />
      <ul className="space-y-3">
        {templates.map((tpl) => {
          const info = tpl.channel === "sms" ? smsInfo(tpl.bodyPl) : null;
          const def = editingRules(tpl).defaultText;
          const edited = def && (def.body !== tpl.bodyPl || (def.subject ?? null) !== (tpl.subject ?? null));
          return (
            <Card as="li" key={tpl.id}>
              <Link href={`/admin/szablony/${tpl.id}` as Route} className="flex items-start justify-between gap-3 hover:text-red2">
                <span className="min-w-0">
                  <span className="label mb-2 flex flex-wrap gap-2 text-muted">
                    <span>
                      {tm(tpl.channel)} · {tpl.kind === "operational" ? t("kindOperational") : t("kindMarketing")}
                    </span>
                    {edited && <span className="text-warning">· {t("edited")}</span>}
                    {!tpl.active && <span className="text-danger">· {t("inactive")}</span>}
                  </span>
                  <span className="block font-bold">{tpl.labelPl}</span>
                  {tpl.subject && <span className="block text-muted">{tpl.subject}</span>}
                  <span className="mt-2 block whitespace-pre-line text-ink/90">{tpl.bodyPl}</span>
                  {info && <span className="mt-2 block text-[13px] text-muted">{t("smsParts", { parts: info.parts, chars: info.units })}</span>}
                </span>
                <ChevronRightIcon className="mt-1 shrink-0 text-muted" />
              </Link>
            </Card>
          );
        })}
      </ul>
    </Page>
  );
}
