import type { Metadata, Route } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { IntakeProtocolSummary } from "@/components/staff/intake-protocol-fields";
import { ButtonLink } from "@/components/ui/button";
import { Page } from "@/components/ui/layout";
import { formatDateTime, formatKm } from "@/lib/format";
import { requireStaff } from "@/server/auth/next";
import { isDomainError } from "@/server/errors";
import { getVisitForStaff } from "@/server/visits/queries";
import { PrintButton } from "./print-button";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("intakeProtocol");
  return { title: t("printTitle") };
}

/**
 * The intake protocol on paper, for the customer's signature (owner's feedback 15.12.2026: not everyone
 * has the app, and a protocol is always needed). Printing hides the app's chrome (globals.css, .print-sheet).
 */
export default async function IntakeProtocolPrintPage({ params }: PageProps<"/wizyty/[id]/protokol">) {
  const actor = await requireStaff();
  const { id } = await params;
  let data;
  try {
    data = await getVisitForStaff(actor, id);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  const t = await getTranslations("intakeProtocol");
  const { visit, vehicle, customer } = data;
  const protection = visit.intakeChecklist?.checked ?? [];
  const row = (label: string, value: string) => (
    <div className="contents">
      <dt className="label text-muted">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
  return (
    <Page narrow>
      <div className="mb-5 grid gap-3 sm:grid-cols-2 print:hidden">
        <PrintButton label={t("printButton")} />
        <ButtonLink href={`/wizyty/${visit.id}` as Route} variant="secondary" block>
          {t("printBack")}
        </ButtonLink>
      </div>
      <article className="print-sheet space-y-6 rounded-card border border-line bg-bg2 p-5 print:border-0 print:p-0">
        <header>
          <p className="eyebrow">JKN Motors</p>
          <h1 className="display text-2xl">{t("printTitle")}</h1>
          {visit.number && <p className="text-muted">{t("printVisit", { number: visit.number })}</p>}
        </header>
        <dl className="grid gap-2 sm:grid-cols-[auto_1fr] sm:gap-x-6">
          {row(t("printCustomer"), `${customer.firstName} ${customer.lastName}`.trim())}
          {row(t("printVehicle"), `${vehicle.make} ${vehicle.model}${vehicle.plate ? ` · ${vehicle.plate}` : ""}${vehicle.vin ? ` · VIN ${vehicle.vin}` : ""}`)}
          {row(t("printArrived"), formatDateTime(visit.checkedInAt))}
          {visit.mileageInKm != null && row(t("printMileage"), formatKm(visit.mileageInKm))}
          {visit.customerRequest && row(t("printRequest"), visit.customerRequest)}
          {protection.length > 0 && row(t("printProtection"), protection.join(", "))}
        </dl>
        <section>
          <h2 className="heading mb-2 text-lg">{t("printAgreed")}</h2>
          {visit.intakeProtocol ? <IntakeProtocolSummary value={visit.intakeProtocol} /> : <p className="text-muted">{t("empty")}</p>}
        </section>
        <div className="grid grid-cols-2 gap-8 pt-16">
          <p className="border-t border-line pt-2 text-center text-[13px] text-muted">{t("printSignCustomer")}</p>
          <p className="border-t border-line pt-2 text-center text-[13px] text-muted">{t("printSignWorkshop")}</p>
        </div>
      </article>
    </Page>
  );
}
