import { asc } from "drizzle-orm";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Card, Page, ScreenHeader } from "@/components/ui/layout";
import { smsInfo } from "@/lib/sms";
import { requireAdmin } from "@/server/auth/next";
import { db } from "@/server/db/client";
import { messageTemplates } from "@/server/db/schema";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.templates");
  return { title: t("title") };
}

/** Message templates seeded from spec §6 and package §8.2; editing arrives in phase 1. */
export default async function TemplatesPage() {
  await requireAdmin();
  const t = await getTranslations("admin.templates");
  const tm = await getTranslations("customer.messages.channel");
  const templates = await db
    .select()
    .from(messageTemplates)
    .orderBy(asc(messageTemplates.key), asc(messageTemplates.channel));
  return (
    <Page>
      <ScreenHeader eyebrow={(await getTranslations("admin"))("title")} title={t("title")} lead={t("lead")} />
      <ul className="space-y-3">
        {templates.map((tpl) => {
          const info = tpl.channel === "sms" ? smsInfo(tpl.bodyPl) : null;
          return (
            <Card as="li" key={tpl.id}>
              <p className="label mb-2 flex flex-wrap justify-between gap-2 text-muted">
                <span>
                  {tm(tpl.channel)} · {tpl.kind === "operational" ? t("kindOperational") : t("kindMarketing")}
                </span>
                <code className="normal-case">{tpl.key}</code>
              </p>
              <p className="font-bold">{tpl.labelPl}</p>
              {tpl.subject && <p className="text-muted">{tpl.subject}</p>}
              <p className="mt-2 whitespace-pre-line">{tpl.bodyPl}</p>
              {info && <p className="mt-2 text-[13px] text-muted">{t("smsParts", { parts: info.parts, chars: info.units })}</p>}
            </Card>
          );
        })}
      </ul>
    </Page>
  );
}
