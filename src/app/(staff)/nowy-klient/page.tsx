import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Page, ScreenHeader } from "@/components/ui/layout";
import { requireCapability } from "@/server/auth/next";
import { hasCapability } from "@/server/authz/capabilities";
import { getSettings } from "@/server/settings/service";
import { makeModelSuggestions } from "@/server/vehicles/service";
import { NewCustomerFlow } from "./new-customer-flow";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("newCustomer");
  return { title: t("title") };
}

/** "New customer" at the counter, on the employee's phone (spec §3). */
export default async function NewCustomerPage() {
  const actor = await requireCapability("customers.create");
  const t = await getTranslations("newCustomer");
  const [suggestions, legal, business] = await Promise.all([makeModelSuggestions(), getSettings("legal"), getSettings("business")]);
  return (
    <Page>
      <ScreenHeader title={t("title")} />
      <NewCustomerFlow
        canVip={hasCapability(actor.user, "customers.vip")}
        suggestions={suggestions}
        privacyNotice={legal.privacyNoticePl}
        contactEmail={business.email}
      />
    </Page>
  );
}
