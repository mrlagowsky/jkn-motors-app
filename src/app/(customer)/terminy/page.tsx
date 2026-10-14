import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { EmptyState, Page, ScreenHeader } from "@/components/ui/layout";
import { requireCustomer } from "@/server/auth/next";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("customer.appointments");
  return { title: t("title") };
}

/** Terminy (reminders): filled by the reminder engine in phase 2. */
export default async function AppointmentsPage() {
  await requireCustomer();
  const t = await getTranslations("customer.appointments");
  return (
    <Page>
      <ScreenHeader title={t("title")} />
      <EmptyState>{t("empty")}</EmptyState>
    </Page>
  );
}
