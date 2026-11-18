import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Notice } from "@/components/ui/layout";
import type { Actor } from "@/server/authz/actor";
import { isProduction } from "@/server/env";
import { systemAlerts } from "@/server/system/status";

/**
 * Staff home: what stops the app from doing its job unattended. Admins get
 * each problem and a link to Stan systemu; employees a short neutral notice
 * when messages may not go out. Production builds only: in development the
 * worker and providers are whatever the developer runs.
 */
export async function SystemBanner({ actor }: { actor: Actor }) {
  if (!isProduction()) return null;
  const alerts = await systemAlerts(actor);
  const t = await getTranslations("admin.system.banner");

  if (!alerts.admin) {
    if (!alerts.workerDown && !alerts.messagesBlocked) return null;
    return (
      <div className="mb-6">
        <Notice tone="warning" role="status">
          {t("employee")}
        </Notice>
      </div>
    );
  }

  const a = alerts.admin;
  const errors = [
    alerts.workerDown && t("workerDown"),
    a.configErrors > 0 && t("configErrors", { count: a.configErrors }),
    a.backup === "missing" && t("backupMissing"),
    a.backup === "failed" && t("backupFailed"),
    a.backup === "stale" && t("backupStale"),
  ].filter((x): x is string => !!x);
  const warnings = [a.smsOff && t("smsOff"), a.emailOff && t("emailOff")].filter((x): x is string => !!x);
  if (errors.length === 0 && warnings.length === 0) return null;

  return (
    <div className="mb-6">
      <Notice tone={errors.length > 0 ? "danger" : "warning"} role="status">
        <ul className="list-disc space-y-1 pl-5">
          {[...errors, ...warnings].map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <Link href="/admin/system" className="mt-1 inline-flex min-h-touch items-center font-semibold underline underline-offset-4 hover:text-red2">
          {t("open")}
        </Link>
      </Notice>
    </div>
  );
}
