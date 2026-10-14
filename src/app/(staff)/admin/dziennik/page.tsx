import { desc, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { EmptyState, Page, ScreenHeader } from "@/components/ui/layout";
import { formatDateTime } from "@/lib/format";
import { requireAdmin } from "@/server/auth/next";
import { db } from "@/server/db/client";
import { auditLog, users } from "@/server/db/schema";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.audit");
  return { title: t("title") };
}

/** Audit log: who, what, when, before and after (spec §9). Search and CSV export come in phase 1. */
export default async function AuditPage() {
  await requireAdmin();
  const t = await getTranslations("admin.audit");
  const actor = alias(users, "actor");
  const rows = await db
    .select({
      id: auditLog.id,
      at: auditLog.at,
      entity: auditLog.entity,
      entityId: auditLog.entityId,
      action: auditLog.action,
      before: auditLog.before,
      after: auditLog.after,
      reason: auditLog.reason,
      actorFirst: actor.firstName,
      actorLast: actor.lastName,
    })
    .from(auditLog)
    .leftJoin(actor, eq(actor.id, auditLog.actorId))
    .orderBy(desc(auditLog.at))
    .limit(200);
  return (
    <Page>
      <ScreenHeader eyebrow={(await getTranslations("admin"))("title")} title={t("title")} lead={t("lead")} />
      {rows.length === 0 ? (
        <EmptyState>{t("empty")}</EmptyState>
      ) : (
        <ol className="divide-y divide-line border-y border-line">
          {rows.map((r) => (
            <li key={r.id} className="py-3">
              <p className="flex flex-wrap justify-between gap-2 text-[15px]">
                <span className="font-semibold">
                  {r.entity} · {r.action}
                </span>
                <time className="text-muted" dateTime={r.at.toISOString()}>
                  {formatDateTime(r.at)}
                </time>
              </p>
              <p className="text-[13px] text-muted">
                {r.actorFirst ? `${r.actorFirst} ${r.actorLast ?? ""}`.trim() : t("system")}
                {r.reason ? ` · ${r.reason}` : ""}
              </p>
              {(r.before != null || r.after != null) && (
                <details className="mt-1 text-[13px]">
                  <summary className="cursor-pointer text-muted">JSON</summary>
                  <pre className="mt-1 overflow-x-auto rounded-media bg-bg2 p-2 text-[12px]">
                    {JSON.stringify({ before: r.before, after: r.after }, null, 2)}
                  </pre>
                </details>
              )}
            </li>
          ))}
        </ol>
      )}
    </Page>
  );
}
