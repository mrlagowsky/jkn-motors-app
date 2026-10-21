import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { ItemPage } from "../item-page";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("itemForm");
  return { title: t("newTitle") };
}

export default async function NewItemPage({ params, searchParams }: PageProps<"/wizyty/[id]/pozycje/nowa">) {
  const { id } = await params;
  const sp = await searchParams;
  const str = (v: unknown) => (typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v) ? v : undefined);
  return <ItemPage visitId={id} actionId={str(sp.akcja)} duplicateOf={str(sp.z)} />;
}
