import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { ActionForm } from "@/components/ui/action-form";
import { Field, Select } from "@/components/ui/field";
import { ChevronRightIcon } from "@/components/ui/icons";
import { Card, EmptyState, Page, ScreenHeader } from "@/components/ui/layout";
import { formatDateTime } from "@/lib/format";
import { requireAdmin } from "@/server/auth/next";
import { CAMPAIGN_TYPES, listCampaigns } from "@/server/campaigns/service";
import { createCampaignAction } from "./actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("campaigns");
  return { title: t("title") };
}

/** Kampanie (spec §7): small, precise audiences; consent filtering; spread sending. Admin only. */
export default async function CampaignsPage() {
  const actor = await requireAdmin();
  const t = await getTranslations("campaigns");
  const list = await listCampaigns(actor);
  return (
    <Page>
      <ScreenHeader eyebrow={(await getTranslations("admin"))("title")} title={t("title")} lead={t("lead")} />
      <div className="space-y-6">
        <Card>
          <Eyebrow className="mb-3">{t("new")}</Eyebrow>
          <ActionForm action={createCampaignAction} submitLabel={t("create")} variant="primary">
            <Select id="type" name="type" label={t("type")} defaultValue="seasonal">
              {CAMPAIGN_TYPES.map((x) => (
                <option key={x} value={x}>{t(`type_${x}`)} — {t(`typeHint_${x}`)}</option>
              ))}
            </Select>
            <Field id="name" name="name" label={t("name")} hint={t("nameHint")} />
          </ActionForm>
        </Card>
        {list.length === 0 ? (
          <EmptyState>{t("empty")}</EmptyState>
        ) : (
          <ul className="divide-y divide-line border-y border-line">
            {list.map((c) => (
              <li key={c.id}>
                <Link href={`/admin/kampanie/${c.id}` as Route} className="flex min-h-touch items-center justify-between gap-3 py-3 hover:text-red2">
                  <span>
                    <span className="label block text-muted">{t(`type_${c.type}`)} · {t(`status_${c.status}`)}</span>
                    <span className="block font-bold">{c.name}</span>
                    <span className="block text-[15px] text-muted">
                      {c.lastRunAt ? t("lastRun", { date: formatDateTime(c.lastRunAt) }) : c.nextRunAt ? t("nextRun", { date: formatDateTime(c.nextRunAt) }) : formatDateTime(c.updatedAt)}
                      {c.stats.recipients != null ? ` · ${t("recipientsN", { n: c.stats.recipients })}` : ""}
                    </span>
                  </span>
                  <ChevronRightIcon className="shrink-0 text-muted" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Page>
  );
}
