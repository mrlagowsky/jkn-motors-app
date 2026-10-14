import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Eyebrow } from "@/components/brand/speed-lines";
import { Card, Notice, Page, ScreenHeader } from "@/components/ui/layout";
import { formatDateTime } from "@/lib/format";
import { requireAdmin } from "@/server/auth/next";
import { isDomainError } from "@/server/errors";
import { getStaffMember } from "@/server/staff/service";
import { updateEmployeeAction } from "../actions";
import { AccountActions } from "./account-actions";
import { EmployeeForm } from "../employee-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.team");
  return { title: t("title") };
}

export default async function EmployeePage({ params, searchParams }: PageProps<"/admin/zespol/[id]">) {
  const actor = await requireAdmin();
  const { id } = await params;
  const { done } = await searchParams;
  const t = await getTranslations("admin.team");
  const tr = await getTranslations("admin.roles");
  const ts = await getTranslations("admin.statuses");
  let member;
  try {
    member = await getStaffMember(actor, id);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  return (
    <Page>
      <ScreenHeader
        eyebrow={t("title")}
        title={`${member.firstName} ${member.lastName}`.trim()}
        lead={`${tr(member.role)} · ${ts(member.status)} · ${
          member.lastLoginAt ? t("lastLogin", { date: formatDateTime(member.lastLoginAt) }) : t("neverLoggedIn")
        }`}
      />
      {done === "invited" && (
        <div className="mb-6">
          <Notice tone="success">{t("done.invited")}</Notice>
        </div>
      )}
      <div className="space-y-6">
        <Card>
          <EmployeeForm
            mode="edit"
            action={updateEmployeeAction}
            initial={{
              id: member.id,
              firstName: member.firstName,
              lastName: member.lastName,
              email: member.email ?? "",
              phone: member.phone ?? "",
              role: member.role as "employee" | "admin",
              capabilities: member.capabilities,
            }}
          />
        </Card>
        <Card>
          <Eyebrow className="mb-4">{t("dangerTitle")}</Eyebrow>
          <AccountActions
            id={member.id}
            status={member.status}
            hasPassword={member.hasPassword}
            isSelf={member.id === actor.user.id}
          />
        </Card>
      </div>
    </Page>
  );
}
