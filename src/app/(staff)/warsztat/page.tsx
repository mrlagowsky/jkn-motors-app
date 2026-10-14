import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { EmptyState, Page, ScreenHeader } from "@/components/ui/layout";
import { requireStaff } from "@/server/auth/next";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("staff.workshop");
  return { title: t("title") };
}

/** Cars currently in the workshop, grouped by status (phase 1). */
export default async function WorkshopPage() {
  await requireStaff();
  const t = await getTranslations("staff.workshop");
  return (
    <Page>
      <ScreenHeader title={t("title")} />
      <EmptyState>{t("empty")}</EmptyState>
    </Page>
  );
}
