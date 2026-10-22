"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect } from "react";
import { SubmitButton } from "@/components/ui/button";
import { Select } from "@/components/ui/field";
import { Notice } from "@/components/ui/layout";
import { ServerForm, useServerForm } from "@/components/ui/server-form";
import type { FormState } from "@/server/actions";

/** "Będę" / "Nie dam rady", guests and the car they'll bring (spec §7). */
export function RsvpForm({
  action,
  hidden,
  plusOnesAllowed,
  cars,
  current,
}: {
  action: (prev: FormState, form: FormData) => Promise<FormState>;
  hidden: Record<string, string>;
  plusOnesAllowed: number;
  cars: { id: string; label: string }[];
  current: { status: string; guests: number; vehicleId: string | null } | null;
}) {
  const t = useTranslations("events");
  const router = useRouter();
  const { state, formProps } = useServerForm(action, { resetOnSuccess: false });
  useEffect(() => {
    if (state.ok) router.refresh();
  }, [state, router]);
  return (
    <ServerForm form={formProps} className="space-y-4">
      {Object.entries(hidden).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      {plusOnesAllowed > 0 && (
        <Select id="guests" name="guests" label={t("guests")} defaultValue={String(current?.guests ?? 0)}>
          {Array.from({ length: plusOnesAllowed + 1 }, (_, i) => (
            <option key={i} value={i}>{i === 0 ? t("guestsNone") : t("guestsN", { n: i })}</option>
          ))}
        </Select>
      )}
      {cars.length > 0 && (
        <Select id="vehicleId" name="vehicleId" label={t("car")} defaultValue={current?.vehicleId ?? ""}>
          <option value="">{t("carNone")}</option>
          {cars.map((c) => (
            <option key={c.id} value={c.id}>{c.label}</option>
          ))}
        </Select>
      )}
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      {state.ok && state.message && <Notice tone="success">{state.message}</Notice>}
      <div className="grid grid-cols-2 gap-2">
        <SubmitButton name="going" value="1">{t("yes")}</SubmitButton>
        <SubmitButton name="going" value="0" variant="secondary">{t("no")}</SubmitButton>
      </div>
    </ServerForm>
  );
}
