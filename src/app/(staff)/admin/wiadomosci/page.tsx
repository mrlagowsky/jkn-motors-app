import { desc } from "drizzle-orm";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Card, EmptyState, Notice, Page, ScreenHeader } from "@/components/ui/layout";
import { formatDateTime } from "@/lib/format";
import { requireStaff } from "@/server/auth/next";
import { db } from "@/server/db/client";
import { outboundMessages } from "@/server/db/schema";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.outbox");
  return { title: t("title") };
}

/**
 * Development only: what the fake SMS/e-mail providers "sent" (sign-in codes,
 * invites). Not available in production.
 */
export default async function DevOutboxPage() {
  if (process.env.NODE_ENV === "production") notFound();
  await requireStaff();
  const t = await getTranslations("admin.outbox");
  const rows = await db.select().from(outboundMessages).orderBy(desc(outboundMessages.createdAt)).limit(50);
  return (
    <Page>
      <ScreenHeader title={t("title")} />
      <div className="mb-6">
        <Notice tone="warning">{t("lead")}</Notice>
      </div>
      {rows.length === 0 ? (
        <EmptyState>{t("empty")}</EmptyState>
      ) : (
        <ul className="space-y-3">
          {rows.map((m) => (
            <Card as="li" key={m.id}>
              <p className="label mb-2 flex flex-wrap justify-between gap-2 text-muted">
                <span>
                  {m.channel} · {m.status} · {m.templateKey}
                </span>
                <time dateTime={m.createdAt.toISOString()}>{formatDateTime(m.createdAt)}</time>
              </p>
              <p className="text-[15px] break-all text-muted">→ {m.to}</p>
              {m.subject && <p className="font-bold">{m.subject}</p>}
              <p className="whitespace-pre-line break-words">{m.bodyRendered}</p>
              {m.error && <p className="mt-2 text-danger">{m.error}</p>}
            </Card>
          ))}
        </ul>
      )}
    </Page>
  );
}
