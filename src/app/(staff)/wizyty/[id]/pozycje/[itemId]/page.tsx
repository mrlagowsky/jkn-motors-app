import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { ItemPage } from "../item-page";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("itemForm");
  return { title: t("editTitle") };
}

export default async function EditItemPage({ params }: PageProps<"/wizyty/[id]/pozycje/[itemId]">) {
  const { id, itemId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(itemId)) notFound();
  return <ItemPage visitId={id} itemId={itemId} />;
}
