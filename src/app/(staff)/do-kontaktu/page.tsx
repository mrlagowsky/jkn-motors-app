import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { EmptyState, Page, ScreenHeader } from "@/components/ui/layout";
import { requireStaff } from "@/server/auth/next";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("staff.toContact");
  return { title: t("title") };
}

/** Call list, requests, questions, failed messages, bounced invites (phase 2). */
export default async function ToContactPage() {
  await requireStaff();
  const t = await getTranslations("staff.toContact");
  return (
    <Page>
      <ScreenHeader title={t("title")} />
      <EmptyState>{t("empty")}</EmptyState>
    </Page>
  );
}
