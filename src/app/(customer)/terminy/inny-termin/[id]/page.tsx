import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/ui/action-form";
import { Field, Select, TextArea } from "@/components/ui/field";
import { Notice, Page, ScreenHeader } from "@/components/ui/layout";
import { dropOffHours } from "@/lib/booking";
import { addDaysToDay, warsawDay } from "@/lib/calendar";
import { formatDateTime, formatHour } from "@/lib/format";
import { requireCustomer } from "@/server/auth/next";
import { bookingConfig } from "@/server/booking/service";
import { now } from "@/server/clock";
import { isDomainError } from "@/server/errors";
import { canCustomerChangeDate, requestOfCustomer } from "@/server/requests/service";
import { askNewDateAction } from "../../actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("customer.appointments");
  return { title: t("newDateTitle") };
}

/**
 * "Poproś o inny termin" on a date the workshop confirmed on a request
 * (online booking off): up to 3 days that suit, with an hour or none, up to
 * the change deadline. The date is released and staff confirm a new one.
 */
export default async function NewDatePage({ params }: PageProps<"/terminy/inny-termin/[id]">) {
  const actor = await requireCustomer();
  const { id } = await params;
  let r;
  try {
    r = await requestOfCustomer(actor, id);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  const t = await getTranslations("customer.appointments");
  const tb = await getTranslations("customer.book");
  const config = await bookingConfig();
  const hours = dropOffHours(config.openFrom, config.openTo);
  const tomorrow = addDaysToDay(warsawDay(now()), 1);
  const canChange = canCustomerChangeDate(r, config.changeUntilHours);

  return (
    <Page narrow>
      <ScreenHeader title={t("newDateTitle")} lead={r.appointmentAt ? t("newDateLead", { when: formatDateTime(r.appointmentAt) }) : undefined} />
      {!canChange ? (
        <Notice tone="info">
          {t("tooLate")}{" "}
          <Link href={(r.vehicleId ? `/wiadomosci?auto=${r.vehicleId}` : "/wiadomosci") as Route} className="font-semibold underline underline-offset-4">{t("writeToUs")}</Link>
        </Notice>
      ) : (
        <ActionForm action={askNewDateAction} submitLabel={t("newDateSubmit")} variant="primary">
          <input type="hidden" name="id" value={r.id} />
          <fieldset className="space-y-3">
            <legend className="label mb-1 text-muted">{tb("slots")}</legend>
            <p className="text-[15px] text-muted">{tb("slotsHint")}</p>
            {[0, 1, 2].map((i) => (
              <div key={i} className="grid grid-cols-[1fr_auto] gap-2">
                <Field id={`slot${i}`} name={`slot${i}`} type="date" min={tomorrow} label={tb("slotDay", { n: i + 1 })} />
                <Select id={`time${i}`} name={`time${i}`} label={tb("slotTime")} defaultValue="">
                  <option value="">{tb("timeFlexibleShort", { from: formatHour(config.openFrom), to: formatHour(config.openTo) })}</option>
                  {hours.map((h) => (
                    <option key={h} value={h}>{formatHour(h)}</option>
                  ))}
                </Select>
              </div>
            ))}
          </fieldset>
          <TextArea id="note" name="note" label={tb("note")} rows={2} />
        </ActionForm>
      )}
      <p className="mt-6 text-center">
        <Link href="/terminy" className="inline-flex min-h-touch items-center font-semibold underline underline-offset-4">{tb("toAppointments")}</Link>
      </p>
    </Page>
  );
}
