import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { VehicleList, VehicleSearch } from "@/components/staff/vehicle-search";
import { ButtonLink } from "@/components/ui/button";
import { Page, ScreenHeader } from "@/components/ui/layout";
import { requireOfficeView } from "@/server/auth/next";
import { hasCapability } from "@/server/authz/capabilities";
import { recentVehicles } from "@/server/search/service";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("booking");
  return { title: t("pickTitle") };
}

/**
 * "Umów wizytę" from the office's [+] menu (owner 22.12.2026): a customer
 * calls to book — find the car, then give a date (with the Terminarz on, a
 * booking on a bay; otherwise a confirmed date). Unlike "Przyjmij auto",
 * nothing lands on the yard.
 */
export default async function PickCarToBookPage() {
  const actor = await requireOfficeView();
  const t = await getTranslations("booking");
  const recent = await recentVehicles(actor);
  return (
    <Page>
      <ScreenHeader title={t("pickTitle")} lead={t("pickLead")} />
      <div className="space-y-10">
        <section aria-labelledby="umow-szukaj-title">
          <Eyebrow className="mb-3"><span id="umow-szukaj-title">{t("pickSearch")}</span></Eyebrow>
          <VehicleSearch
            book
            autoFocus
            renderEmpty={
              recent.length > 0 ? (
                <div className="mt-6">
                  <p className="label mb-2 text-muted">{t("pickRecent")}</p>
                  <VehicleList rows={recent} checkIn={false} book />
                </div>
              ) : null
            }
          />
        </section>
        {hasCapability(actor.user, "customers.create") && (
          <ButtonLink href="/nowy-klient" variant="secondary" block>
            {t("pickNewCustomer")}
          </ButtonLink>
        )}
      </div>
    </Page>
  );
}
