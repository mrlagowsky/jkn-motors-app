import type { Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { IntakeProtocolFields, IntakeProtocolSummary } from "@/components/staff/intake-protocol-fields";
import { ActionForm } from "@/components/ui/action-form";
import { Card, Collapsible } from "@/components/ui/layout";
import { formatDateTime } from "@/lib/format";
import type { IntakeProtocol } from "@/server/db/schema";
import { intakeProtocolAction } from "./actions";

/** Card "Protokół przyjęcia" on the zlecenie: what was agreed at check-in, editable while the visit is open, printable. */
export async function IntakeProtocolCard({
  visitId,
  value,
  editable,
  byName,
  washFromGrosze,
  washFreeAboveGrosze,
}: {
  visitId: string;
  value: IntakeProtocol | null;
  editable: boolean;
  byName: string;
  washFromGrosze: number | null;
  washFreeAboveGrosze: number | null;
}) {
  const t = await getTranslations("intakeProtocol");
  return (
    <Card id="protokol" className={value ? "" : "border-warning/60"}>
      <Eyebrow className="mb-3">{t("title")}</Eyebrow>
      {value ? (
        <>
          <IntakeProtocolSummary value={value} />
          <p className="mt-2 text-[15px] text-muted">{t("savedBy", { name: byName, date: formatDateTime(new Date(value.at)) })}</p>
          <Link href={`/wizyty/${visitId}/protokol` as Route} className="mt-3 inline-flex min-h-touch items-center font-semibold underline underline-offset-4">
            {t("print")}
          </Link>
        </>
      ) : (
        <p className="mb-3 text-warning">{t("none")}</p>
      )}
      {editable && (
        <Collapsible open={!value} label={t("change")}>
          <ActionForm action={intakeProtocolAction} submitLabel={t("save")}>
            <input type="hidden" name="id" value={visitId} />
            <IntakeProtocolFields value={value} washFromGrosze={washFromGrosze} washFreeAboveGrosze={washFreeAboveGrosze} idPrefix="card" />
          </ActionForm>
        </Collapsible>
      )}
    </Card>
  );
}
