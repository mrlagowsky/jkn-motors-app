import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Page, ScreenHeader } from "@/components/ui/layout";
import { requireAdmin } from "@/server/auth/next";
import { listCatalog } from "@/server/catalog/service";
import { ServiceActionForm } from "../service-action-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.catalog");
  return { title: t("newTitle") };
}

export default async function NewServiceActionPage() {
  await requireAdmin();
  const t = await getTranslations("admin.catalog");
  const { categories } = await listCatalog();
  return (
    <Page narrow>
      <ScreenHeader eyebrow={t("title")} title={t("newTitle")} />
      <ServiceActionForm action={null} categories={categories} />
    </Page>
  );
}
