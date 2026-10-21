import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { CustomerVisitView } from "@/components/customer/visit-view";
import { Page } from "@/components/ui/layout";
import { requireCustomer } from "@/server/auth/next";
import { isDomainError } from "@/server/errors";
import { customerVisitPage } from "@/server/visits/queries";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("customerVisit");
  return { title: t("timeline") };
}

/** Active visit or a history entry, for its own customer only. */
export default async function CustomerVisitPage({ params }: PageProps<"/garaz/[vehicleId]/wizyty/[visitId]">) {
  const actor = await requireCustomer();
  const { vehicleId, visitId } = await params;
  let view;
  try {
    view = await customerVisitPage(actor, vehicleId, visitId);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  return (
    <Page>
      <CustomerVisitView view={view} />
    </Page>
  );
}
