import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/ui/action-form";
import { Card, Page, ScreenHeader } from "@/components/ui/layout";
import { requireAdmin } from "@/server/auth/next";
import { getServiceAction, listCatalog } from "@/server/catalog/service";
import { isDomainError } from "@/server/errors";
import { setActiveAction } from "../actions";
import { ServiceActionForm } from "../service-action-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.catalog");
  return { title: t("editTitle") };
}

export default async function EditServiceActionPage({ params }: PageProps<"/admin/katalog/[id]">) {
  const actor = await requireAdmin();
  const { id } = await params;
  let action;
  try {
    action = await getServiceAction(actor, id);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  const t = await getTranslations("admin.catalog");
  const { categories } = await listCatalog();
  return (
    <Page narrow>
      <ScreenHeader eyebrow={t("title")} title={action.namePl} lead={action.active ? undefined : t("archivedLead")} />
      <div className="space-y-6">
        <ServiceActionForm action={action} categories={categories} />
        <Card>
          <p className="mb-3 text-[15px] text-muted">{action.active ? t("archiveHint") : t("restoreHint")}</p>
          <ActionForm action={setActiveAction} submitLabel={action.active ? t("archive") : t("restore")} variant={action.active ? "ghost" : "secondary"}>
            <input type="hidden" name="id" value={action.id} />
            <input type="hidden" name="active" value={action.active ? "0" : "1"} />
          </ActionForm>
        </Card>
      </div>
    </Page>
  );
}
