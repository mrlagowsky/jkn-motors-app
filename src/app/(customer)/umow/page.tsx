import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { buttonClass } from "@/components/ui/button-styles";
import { Page, ScreenHeader } from "@/components/ui/layout";
import { requireCustomer } from "@/server/auth/next";
import { getSettings } from "@/server/settings/service";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("customer.book");
  return { title: t("title") };
}

/** Appointment request form arrives in phase 2; until then, a direct line to the workshop. */
export default async function BookPage() {
  await requireCustomer();
  const t = await getTranslations("customer.book");
  const business = await getSettings("business");
  return (
    <Page>
      <ScreenHeader title={t("title")} lead={t("lead")} />
      <a href={`mailto:${business.email}`} className={buttonClass("secondary", true)}>
        {t("write")}: {business.email}
      </a>
    </Page>
  );
}
