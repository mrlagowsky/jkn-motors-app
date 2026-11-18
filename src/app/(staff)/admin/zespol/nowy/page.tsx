import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { Page, ScreenHeader } from "@/components/ui/layout";
import { requireAdmin } from "@/server/auth/next";
import { DEFAULT_EMPLOYEE_CAPABILITIES } from "@/server/authz/capabilities";
import { addMinutes, now } from "@/server/clock";
import { channelLive } from "@/server/messaging/channels";
import { getSettings } from "@/server/settings/service";
import { inviteEmployeeAction } from "../actions";
import { EmployeeForm } from "../employee-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.team");
  return { title: t("addTitle") };
}

export default async function NewEmployeePage() {
  const actor = await requireAdmin();
  // Assigning a role is sensitive: confirm 2FA before the form, not after it.
  const auth = await getSettings("auth");
  if (!actor.mfaAt || addMinutes(actor.mfaAt, auth.stepUpMinutes) < now()) {
    redirect(`/zespol/potwierdz?next=${encodeURIComponent("/admin/zespol/nowy")}`);
  }
  const t = await getTranslations("admin.team");
  return (
    <Page>
      <ScreenHeader
        eyebrow={t("title")}
        title={t("addTitle")}
        lead={channelLive("email") ? `${t("addLead")} ${t("addLeadEmail")}` : t("addLead")}
      />
      <EmployeeForm
        mode="invite"
        action={inviteEmployeeAction}
        initial={{ firstName: "", lastName: "", email: "", phone: "", role: "employee", capabilities: DEFAULT_EMPLOYEE_CAPABILITIES }}
      />
    </Page>
  );
}
