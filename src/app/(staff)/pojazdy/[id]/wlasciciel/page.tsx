import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { OwnerPicker } from "@/components/staff/owner-picker";
import { buttonClass } from "@/components/ui/button-styles";
import { Card, Notice, Page, ScreenHeader } from "@/components/ui/layout";
import { requireAdmin } from "@/server/auth/next";
import { isDomainError } from "@/server/errors";
import { getVehicleForStaff } from "@/server/vehicles/service";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("vehicleOwner");
  return { title: t("titleAttach") };
}

/**
 * "Przypisz do klienta" / "Zmień właściciela" (admin, owner feedback 26.11.2026):
 * pick an existing customer, or add a new one with this car. Attaching asks for
 * 2FA again; the server action sends the admin to confirm it first.
 */
export default async function VehicleOwnerPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requireAdmin();
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  let data;
  try {
    data = await getVehicleForStaff(actor, id);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  const t = await getTranslations("vehicleOwner");
  const { vehicle, owner, activeVisit } = data;
  const ownerName = owner ? `${owner.firstName} ${owner.lastName}`.trim() : null;

  return (
    <Page narrow>
      <ScreenHeader
        eyebrow={[`${vehicle.make} ${vehicle.model}`, vehicle.plate].filter(Boolean).join(" · ")}
        title={owner ? t("titleChange") : t("titleAttach")}
        lead={t("pageLead")}
      />
      <div className="space-y-6">
        {ownerName && <Notice tone="warning">{t("currentOwner", { name: ownerName })}</Notice>}
        {activeVisit ? (
          <Notice tone="warning">
            <p>{t("inWorkshop")}</p>
            <Link href={`/wizyty/${activeVisit.id}` as Route} className="mt-2 inline-flex min-h-touch items-center font-semibold underline underline-offset-4">
              {t("openVisit")}
            </Link>
          </Notice>
        ) : (
          <OwnerPicker vehicleId={vehicle.id} currentOwnerId={owner?.id ?? null} />
        )}
        {!owner && !activeVisit && (
          <Card>
            <p className="mb-4 text-muted">{t("newCustomerLead")}</p>
            <Link href={`/nowy-klient?auto=${vehicle.id}` as Route} className={buttonClass("secondary", true)}>
              {t("newCustomer")}
            </Link>
          </Card>
        )}
        <Link href={`/pojazdy/${vehicle.id}?tab=dane` as Route} className={buttonClass("ghost", true)}>
          {t("back")}
        </Link>
      </div>
    </Page>
  );
}
