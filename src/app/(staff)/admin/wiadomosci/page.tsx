import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Card, EmptyState, Notice, Page, ScreenHeader } from "@/components/ui/layout";
import { formatDateTime } from "@/lib/format";
import { requireAdmin } from "@/server/auth/next";
import { outboxEnabled } from "@/server/env";
import { outboxMessages } from "@/server/messaging/outbox";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.outbox");
  return { title: t("title") };
}

/**
 * Development and demo only: what the fake SMS/e-mail providers "sent".
 * Admins only; sign-in codes and invite links stay hidden (A-22). Not
 * available in a live system.
 */
export default async function DevOutboxPage() {
  if (!outboxEnabled()) notFound();
  const actor = await requireAdmin();
  const t = await getTranslations("admin.outbox");
  const rows = await outboxMessages(actor);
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
              <p className={m.hidden ? "text-[15px] text-muted" : "whitespace-pre-line break-words"}>{m.hidden ? t("hidden") : m.body}</p>
              {m.error && <p className="mt-2 text-danger">{m.error}</p>}
            </Card>
          ))}
        </ul>
      )}
    </Page>
  );
}
