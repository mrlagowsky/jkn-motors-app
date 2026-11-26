import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { BatchPage } from "../batch-page";
import { ItemPage } from "../item-page";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("itemsBatch");
  return { title: t("title") };
}

/** "Dodaj pozycje" (several at once; ?akcja= ticks one); ?z=<item> duplicates one pozycja in the single form. */
export default async function NewItemPage({ params, searchParams }: PageProps<"/wizyty/[id]/pozycje/nowa">) {
  const { id } = await params;
  const sp = await searchParams;
  const str = (v: unknown) => (typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v) ? v : undefined);
  const duplicateOf = str(sp.z);
  if (duplicateOf) return <ItemPage visitId={id} duplicateOf={duplicateOf} />;
  return <BatchPage visitId={id} actionId={str(sp.akcja)} />;
}
