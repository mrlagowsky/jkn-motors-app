import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { EmptyState, Page, ScreenHeader } from "@/components/ui/layout";
import { requireCustomer } from "@/server/auth/next";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("customer.garage");
  return { title: t("title") };
}

/**
 * Garaż (home): answers "what is happening with my car?" within 3 seconds.
 * Phase 0 shell — car cards, the active-visit banner and reminders arrive in phase 1.
 */
export default async function GaragePage() {
  const actor = await requireCustomer();
  const t = await getTranslations("customer.garage");
  return (
    <Page>
      <ScreenHeader eyebrow={t("title")} title={t("greeting", { name: actor.user.firstName })} />
      <EmptyState title={t("emptyTitle")}>{t("empty")}</EmptyState>
    </Page>
  );
}
