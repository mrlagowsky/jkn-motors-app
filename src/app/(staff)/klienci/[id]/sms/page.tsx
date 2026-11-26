import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Notice, Page, ScreenHeader } from "@/components/ui/layout";
import { formatPhone } from "@/lib/identity";
import { requireOfficeView } from "@/server/auth/next";
import { isDomainError } from "@/server/errors";
import { customSmsContext } from "@/server/messaging/custom-sms";
import { SmsComposer } from "./sms-composer";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("customSms");
  return { title: t("title") };
}

/** "Wyślij SMS" from the customer card or the car page (spec §6, needs sms.send). */
export default async function CustomSmsPage({ params, searchParams }: PageProps<"/klienci/[id]/sms">) {
  const actor = await requireOfficeView();
  const { id } = await params;
  const { auto } = await searchParams;
  const t = await getTranslations("customSms");
  let ctx;
  try {
    ctx = await customSmsContext(actor, id);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    if (isDomainError(err) && err.code === "forbidden") {
      return (
        <Page narrow>
          <ScreenHeader title={t("title")} />
          <Notice tone="warning">{t("forbidden")}</Notice>
        </Page>
      );
    }
    throw err;
  }
  const { customer } = ctx;
  const name = `${customer.firstName} ${customer.lastName}`.trim();
  const defaultVehicleId = typeof auto === "string" && ctx.cars.some((c) => c.id === auto) ? auto : null;

  return (
    <Page narrow>
      <ScreenHeader eyebrow={name} title={t("title")} lead={customer.phone ? t("to", { phone: formatPhone(customer.phone) }) : undefined} />
      {!customer.phone ? (
        <Notice tone="warning">{t("noPhone")}</Notice>
      ) : customer.status === "deactivated" ? (
        <Notice tone="warning">{t("deactivated")}</Notice>
      ) : (
        <SmsComposer
          customerId={customer.id}
          cars={ctx.cars}
          templates={ctx.templates}
          vars={ctx.vars}
          linkSample={ctx.linkSample}
          pricePerPartGrosze={ctx.pricePerPartGrosze}
          keepPolishLettersDefault={ctx.keepPolishLettersDefault}
          marketingConsent={ctx.marketingConsent}
          defaultVehicleId={defaultVehicleId}
        />
      )}
    </Page>
  );
}
