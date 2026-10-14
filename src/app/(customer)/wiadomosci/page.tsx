import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Card, EmptyState, Page, ScreenHeader } from "@/components/ui/layout";
import { formatDateTime } from "@/lib/format";
import { requireCustomer } from "@/server/auth/next";
import { inboxFor, markInboxRead } from "@/server/customers/queries";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("customer.messages");
  return { title: t("title") };
}

/** In-app inbox: a copy of every message the customer receives (spec §6). */
export default async function MessagesPage() {
  const actor = await requireCustomer();
  const t = await getTranslations("customer.messages");
  const messages = await inboxFor(actor.user.id);
  if (messages.some((m) => !m.readAt)) await markInboxRead(actor.user.id);
  return (
    <Page>
      <ScreenHeader title={t("title")} />
      {messages.length === 0 ? (
        <EmptyState>{t("empty")}</EmptyState>
      ) : (
        <ul className="space-y-3">
          {messages.map((m) => (
            <Card as="li" key={m.id}>
              <p className="label mb-2 flex justify-between text-muted">
                <span>{t(`channel.${m.channel}`)}</span>
                <time dateTime={m.createdAt.toISOString()}>{formatDateTime(m.createdAt)}</time>
              </p>
              {m.subject && <p className="mb-1 font-bold">{m.subject}</p>}
              <p className="whitespace-pre-line">{m.body}</p>
            </Card>
          ))}
        </ul>
      )}
    </Page>
  );
}
