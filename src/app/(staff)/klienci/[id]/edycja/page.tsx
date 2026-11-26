import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { CustomerEditForm } from "@/components/staff/record-forms";
import { Page, ScreenHeader } from "@/components/ui/layout";
import { requireOfficeView } from "@/server/auth/next";
import { getCustomerCard } from "@/server/customers/service";
import { isDomainError } from "@/server/errors";
import { updateCustomerAction } from "../actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("customerCard");
  return { title: t("editTitle") };
}

export default async function EditCustomerPage({ params }: PageProps<"/klienci/[id]/edycja">) {
  const actor = await requireOfficeView();
  const { id } = await params;
  let card;
  try {
    card = await getCustomerCard(actor, id);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  const t = await getTranslations("customerCard");
  const tc = await getTranslations("common");
  const { user, profile } = card;
  return (
    <Page>
      <ScreenHeader eyebrow={`${user.firstName} ${user.lastName}`} title={t("editTitle")} />
      <CustomerEditForm
        action={updateCustomerAction}
        id={user.id}
        submitLabel={tc("save")}
        defaults={{
          firstName: user.firstName,
          lastName: user.lastName,
          phone: user.phone ?? "",
          email: user.email ?? "",
          type: profile.type,
          companyName: profile.companyName ?? "",
          nip: profile.nip ?? "",
          preferredChannel: profile.preferredChannel ?? "",
          staffNotes: profile.staffNotes ?? "",
        }}
      />
    </Page>
  );
}
