import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Page, ScreenHeader } from "@/components/ui/layout";
import { requireCapability } from "@/server/auth/next";
import { NewCustomerForm } from "./new-customer-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("staff.newCustomer");
  return { title: t("title") };
}

/**
 * Phase 0 version of "Nowy klient": details + automatic invite. Search-first,
 * the first car (VIN scan/decode) and consents on the staff phone come in phase 1.
 */
export default async function NewCustomerPage() {
  await requireCapability("customers.create");
  const t = await getTranslations("staff.newCustomer");
  return (
    <Page>
      <ScreenHeader title={t("title")} lead={t("lead")} />
      <NewCustomerForm />
    </Page>
  );
}
