import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { PushToggle } from "@/components/pwa/push-toggle";
import { Card, Page, ScreenHeader } from "@/components/ui/layout";
import { formatDate } from "@/lib/format";
import { formatPhone } from "@/lib/identity";
import { requireStaff } from "@/server/auth/next";
import { isWorkshopView } from "@/server/authz/capabilities";
import { db } from "@/server/db/client";
import { users } from "@/server/db/schema";
import { vapidPublicKey } from "@/server/messaging/providers";
import { PasswordForm } from "./password-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("staff.profile");
  return { title: t("title") };
}

/**
 * Name and photo shown to customers on updates; 2FA status; this device's
 * notifications for the office; password change (spec §9). Photo upload is
 * not built yet.
 */
export default async function ProfilePage() {
  const actor = await requireStaff();
  const t = await getTranslations("staff.profile");
  const tr = await getTranslations("admin.roles");
  const [me] = await db
    .select({ totpEnabledAt: users.totpEnabledAt })
    .from(users)
    .where(eq(users.id, actor.user.id))
    .limit(1);
  return (
    <Page>
      <ScreenHeader title={`${actor.user.firstName} ${actor.user.lastName}`.trim()} eyebrow={t("title")} lead={t("visibleHint")} />
      <div className="space-y-6">
        <Card>
          <dl className="space-y-3">
            <div>
              <dt className="label text-muted">{t("role")}</dt>
              <dd>{tr(actor.user.role)}</dd>
            </div>
            <div>
              <dt className="label text-muted">{t("email")}</dt>
              <dd className="break-all">{actor.user.email}</dd>
            </div>
            {actor.user.phone && (
              <div>
                <dt className="label text-muted">{t("phone")}</dt>
                <dd>{formatPhone(actor.user.phone)}</dd>
              </div>
            )}
            <div>
              <dt className="label text-muted">{t("twoFa")}</dt>
              <dd>{me?.totpEnabledAt ? t("twoFaOn", { date: formatDate(me.totpEnabledAt) }) : "—"}</dd>
            </div>
          </dl>
        </Card>
        {/* Office messages (owner 22.12.2026: "a quote was accepted") reach this device too. */}
        {!isWorkshopView(actor.user) && (
          <Card>
            <h2 className="heading mb-1 text-lg">{t("pushTitle")}</h2>
            <p className="mb-3 text-[15px] text-muted">{t("pushLead")}</p>
            <PushToggle vapidPublicKey={vapidPublicKey()} />
          </Card>
        )}
        <Card>
          <PasswordForm email={actor.user.email ?? ""} />
        </Card>
      </div>
    </Page>
  );
}
