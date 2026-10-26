/* eslint-disable @next/next/no-img-element -- signed private media URLs */
import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { EmptyState, Page, ScreenHeader } from "@/components/ui/layout";
import { requireCustomer } from "@/server/auth/next";
import { customerGarage } from "@/server/visits/queries";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("customer.garage");
  return { title: t("title") };
}

/**
 * Garaż (home): answers "what is happening with my car?" in 3 seconds.
 * One card per car; a car in the workshop shows its status and pick-up date.
 * With one car, the app opens straight on that car (spec §8).
 */
export default async function GaragePage({ searchParams }: PageProps<"/garaz">) {
  const actor = await requireCustomer();
  const { wszystkie } = await searchParams;
  const cars = await customerGarage(actor);
  if (cars.length === 1 && !wszystkie) redirect(`/garaz/${cars[0].id}` as Route);
  const t = await getTranslations("customer.garage");
  const tc = await getTranslations("car");
  const ts = await getTranslations("statuses");
  return (
    <Page>
      <ScreenHeader eyebrow={t("title")} title={t("greeting", { name: actor.user.firstName })} />
      {cars.length === 0 ? (
        <EmptyState title={t("emptyTitle")}>{t("empty")}</EmptyState>
      ) : (
        <ul className="space-y-5">
          {cars.map((c) => (
            <li key={c.id} className="jkn-rise">
              <Link
                href={`/garaz/${c.id}` as Route}
                className="block overflow-hidden rounded-card border border-line bg-bg2 transition-[border-color,transform] duration-200 hover:border-muted active:scale-[0.99]"
              >
                {c.coverUrl ? (
                  <img src={c.coverUrl} alt="" className="aspect-video w-full object-cover" />
                ) : (
                  <div aria-hidden="true" className="aspect-[16/5] w-full bg-gradient-to-br from-bg3 to-bg" />
                )}
                <div className="space-y-2 p-5">
                  <p className="heading text-xl">{c.nickname || `${c.make} ${c.model}`}</p>
                  <p className="flex items-center gap-2 text-[15px] text-muted">
                    {c.colourHex && <span aria-hidden="true" className="h-3 w-3 rounded-full border border-line" style={{ background: c.colourHex }} />}
                    {[c.nickname ? `${c.make} ${c.model}` : null, c.colour, c.modelYear].filter(Boolean).join(" · ")}
                  </p>
                  {c.activeVisit ? (
                    <p className="mt-2 rounded-media border border-red/60 bg-red/10 px-3 py-2 font-semibold">
                      {tc("inWorkshop", { status: ts(c.activeVisit.status) })}
                      {c.activeVisit.eta ? ` · ${tc("pickup", { date: c.activeVisit.eta.split("-").reverse().join(".") })}` : ""}
                    </p>
                  ) : c.nextReminder ? (
                    <p className="text-[15px]">{tc("nextReminder", { title: c.nextReminder.title })}</p>
                  ) : null}
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}
