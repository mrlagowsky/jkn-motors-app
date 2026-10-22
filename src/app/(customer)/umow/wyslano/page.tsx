import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { ButtonLink } from "@/components/ui/button";
import { Page, ScreenHeader } from "@/components/ui/layout";
import { requireCustomer } from "@/server/auth/next";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("customer.book");
  return { title: t("sentTitle") };
}

/** "Odezwiemy się w godzinach pracy." (spec §8) */
export default async function BookSentPage() {
  await requireCustomer();
  const t = await getTranslations("customer.book");
  return (
    <Page narrow>
      <ScreenHeader title={t("sentTitle")} lead={t("sentLead")} />
      <ButtonLink href="/terminy" block>
        {t("toAppointments")}
      </ButtonLink>
    </Page>
  );
}
