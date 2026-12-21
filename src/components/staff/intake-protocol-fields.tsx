import { useTranslations } from "next-intl";
import { Checkbox, Select, TextArea } from "@/components/ui/field";
import { formatMoney } from "@/lib/format";
import type { IntakeProtocol } from "@/server/db/schema";

const yesNo = (v: boolean | null | undefined) => (v === true ? "yes" : v === false ? "no" : "");

/**
 * The intake protocol questions (owner's feedback 15.12.2026): test drive, wash, old parts, dirty car.
 * Shared by the check-in form and the zlecenie's card; "" means "not asked yet".
 */
export function IntakeProtocolFields({
  value,
  washFromGrosze,
  washFreeAboveGrosze,
  idPrefix = "protocol",
}: {
  value?: IntakeProtocol | null;
  washFromGrosze: number | null;
  washFreeAboveGrosze: number | null;
  idPrefix?: string;
}) {
  const t = useTranslations("intakeProtocol");
  const washHint =
    washFromGrosze != null && washFreeAboveGrosze != null
      ? t("washHintBoth", { from: formatMoney(washFromGrosze), free: formatMoney(washFreeAboveGrosze) })
      : washFromGrosze != null
        ? t("washHintFrom", { from: formatMoney(washFromGrosze) })
        : undefined;
  return (
    <div className="space-y-3">
      <input type="hidden" name="protocol" value="1" />
      <div className="grid gap-3 sm:grid-cols-2">
        <Select id={`${idPrefix}-testDrive`} name="testDrive" label={t("testDrive")} defaultValue={yesNo(value?.testDrive)}>
          <option value="">{t("notAsked")}</option>
          <option value="yes">{t("testDriveYes")}</option>
          <option value="no">{t("testDriveNo")}</option>
        </Select>
        <Select id={`${idPrefix}-wash`} name="wash" label={t("wash")} hint={washHint} defaultValue={yesNo(value?.wash)}>
          <option value="">{t("notAsked")}</option>
          <option value="yes">{t("washYes")}</option>
          <option value="no">{t("washNo")}</option>
        </Select>
        <Select id={`${idPrefix}-oldParts`} name="oldParts" label={t("oldParts")} defaultValue={value?.oldParts ?? ""}>
          <option value="">{t("notAsked")}</option>
          <option value="leave_in_car">{t("oldPartsChoices.leave_in_car")}</option>
          <option value="dispose">{t("oldPartsChoices.dispose")}</option>
        </Select>
      </div>
      <Checkbox id={`${idPrefix}-dirty`} name="dirty" label={t("dirty")} defaultChecked={value?.dirty ?? false} />
      <TextArea id={`${idPrefix}-notes`} name="protocolNotes" label={t("notes")} rows={2} maxLength={2000} defaultValue={value?.notes ?? ""} />
    </div>
  );
}

/** One line per answer, for the mechanic, the customer and the printout; empty answers are left out. */
export function IntakeProtocolSummary({ value, className = "" }: { value: IntakeProtocol; className?: string }) {
  const t = useTranslations("intakeProtocol");
  const rows: [string, string][] = [];
  if (value.testDrive != null) rows.push([t("testDrive"), value.testDrive ? t("testDriveYes") : t("testDriveNo")]);
  if (value.wash != null) rows.push([t("wash"), value.wash ? t("washYes") : t("washNo")]);
  if (value.oldParts) rows.push([t("oldParts"), t(`oldPartsChoices.${value.oldParts}`)]);
  if (value.dirty) rows.push([t("dirtyShort"), t("dirtyText")]);
  if (value.notes) rows.push([t("notes"), value.notes]);
  if (rows.length === 0) return <p className={`text-muted ${className}`}>{t("empty")}</p>;
  return (
    <dl className={`grid gap-2 sm:grid-cols-[auto_1fr] sm:gap-x-6 ${className}`}>
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="label text-muted">{k}</dt>
          <dd className="whitespace-pre-line">{v}</dd>
        </div>
      ))}
    </dl>
  );
}
