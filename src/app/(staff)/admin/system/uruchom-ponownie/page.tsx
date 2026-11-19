import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { ButtonLink } from "@/components/ui/button";
import { Card, Notice, Page, ScreenHeader } from "@/components/ui/layout";
import { formatDateTime } from "@/lib/format";
import { requireAdmin } from "@/server/auth/next";
import { addMinutes, now } from "@/server/clock";
import { getSettings } from "@/server/settings/service";
import { appServerStatus } from "@/server/system/status";
import { RestartForm } from "./restart-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.system.restart");
  return { title: t("title") };
}

/**
 * Panel techniczny → "Uruchom ponownie aplikację": the confirm step. 2FA is
 * confirmed before the page (like Zespół → Dodaj pracownika), so the button
 * here acts at once; the service checks role and 2FA again
 * (src/server/system/status.ts requestAppRestart).
 */
export default async function RestartPage() {
  const actor = await requireAdmin();
  const auth = await getSettings("auth");
  if (!actor.mfaAt || addMinutes(actor.mfaAt, auth.stepUpMinutes) < now()) {
    redirect(`/zespol/potwierdz?next=${encodeURIComponent("/admin/system/uruchom-ponownie")}`);
  }
  const t = await getTranslations("admin.system");
  const tr = await getTranslations("admin.system.restart");
  const ts = await getTranslations("admin.system.server");
  const sup = appServerStatus(actor);
  const st = sup.status;

  return (
    <Page narrow>
      <ScreenHeader eyebrow={t("title")} title={tr("title")} lead={tr("lead")} />
      <div className="space-y-6">
        <Card>
          <ul className="list-disc space-y-2 pl-5 text-[15px]">
            <li>{tr("what1")}</li>
            <li>{tr("what2")}</li>
          </ul>
          {st ? (
            <p className="mt-4 text-[15px] text-muted">
              {ts("state", { state: ts(`states.${st.state}`) })} {ts("since", { date: formatDateTime(new Date(st.startedAt)), version: st.version })}
            </p>
          ) : null}
        </Card>
        {sup.alive ? (
          <RestartForm />
        ) : (
          <div className="space-y-4">
            <Notice tone="warning">{ts("notRunning")}</Notice>
            <ButtonLink href="/admin/system" variant="secondary" block>
              {tr("back")}
            </ButtonLink>
          </div>
        )}
      </div>
    </Page>
  );
}
