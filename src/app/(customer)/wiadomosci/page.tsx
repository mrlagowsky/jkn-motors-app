import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { ActionForm } from "@/components/ui/action-form";
import { Select, TextArea } from "@/components/ui/field";
import { Card, EmptyState, Page, ScreenHeader } from "@/components/ui/layout";
import { LinkedText } from "@/components/ui/linked-text";
import { formatDateTime } from "@/lib/format";
import { requireCustomer } from "@/server/auth/next";
import { inboxFor, markInboxRead } from "@/server/customers/queries";
import { env } from "@/server/env";
import { requestsOfCustomer } from "@/server/requests/service";
import { customerGarage } from "@/server/visits/queries";
import { askAction } from "../engagement-actions";
import { InboxSeen } from "./inbox-seen";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("customer.messages");
  return { title: t("title") };
}

/**
 * Wiadomości (spec §8): a copy of every message the customer received, plus
 * a "Mam pytanie" form that reaches the staff inbox, with the answers.
 */
export default async function MessagesPage({ searchParams }: PageProps<"/wiadomosci">) {
  const actor = await requireCustomer();
  const sp = await searchParams;
  const t = await getTranslations("customer.messages");
  const [messages, requests, cars] = await Promise.all([inboxFor(actor.user.id), requestsOfCustomer(actor), customerGarage(actor)]);
  const hadUnread = messages.some((m) => !m.readAt);
  if (hadUnread) await markInboxRead(actor.user.id);
  const questions = requests.filter((r) => r.type === "question").sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const about = typeof sp.pytanie === "string" ? sp.pytanie.slice(0, 200) : "";
  const vehicleId = typeof sp.auto === "string" && cars.some((c) => c.id === sp.auto) ? sp.auto : "";
  const origin = new URL(env().APP_URL).origin;

  return (
    <Page>
      <ScreenHeader title={t("title")} />
      {hadUnread && <InboxSeen />}
      <div className="space-y-6">
        <Card>
          <Eyebrow className="mb-3">{t("askTitle")}</Eyebrow>
          <ActionForm action={askAction} submitLabel={t("askSubmit")} variant="primary">
            {cars.length > 0 && (
              <Select id="vehicleId" name="vehicleId" label={t("askCar")} defaultValue={vehicleId}>
                <option value="">{t("askNoCar")}</option>
                {cars.map((c) => (
                  <option key={c.id} value={c.id}>{c.nickname || `${c.make} ${c.model}`}</option>
                ))}
              </Select>
            )}
            <TextArea id="question" name="question" label={t("askLabel")} rows={3} maxLength={2000} defaultValue={about ? t("askAbout", { title: about }) : ""} />
            <p className="text-[15px] text-muted">{t("askHint")}</p>
          </ActionForm>
        </Card>

        {questions.length > 0 && (
          <section>
            <Eyebrow className="mb-3">{t("questionsTitle")}</Eyebrow>
            <ul className="space-y-3">
              {questions.map((q) => (
                <Card as="li" key={q.id}>
                  <p className="label mb-1 text-muted">{formatDateTime(q.createdAt)}</p>
                  <p className="whitespace-pre-line">{q.payload.question}</p>
                  {q.answer ? (
                    <div className="mt-3 border-l-[3px] border-red pl-3">
                      <p className="label mb-1 text-muted">{t("answer")}{q.answeredAt ? ` · ${formatDateTime(q.answeredAt)}` : ""}</p>
                      <p className="whitespace-pre-line">{q.answer}</p>
                    </div>
                  ) : (
                    <p className="mt-2 text-[15px] text-muted">{t("waitingAnswer")}</p>
                  )}
                </Card>
              ))}
            </ul>
          </section>
        )}

        <section>
          <Eyebrow className="mb-3">{t("inboxTitle")}</Eyebrow>
          {messages.length === 0 ? (
            <EmptyState>{t("empty")}</EmptyState>
          ) : (
            <ul className="space-y-3">
              {messages.map((m) => (
                <Card as="li" key={m.id} className={m.readAt ? "" : "border-red/70"}>
                  <p className="label mb-2 flex justify-between text-muted">
                    <span>
                      {t(`channel.${m.channel}`)}
                      {/* What the badge counted: unread until this visit. */}
                      {!m.readAt && <span className="ml-2 text-red">{t("new")}</span>}
                    </span>
                    <time dateTime={m.createdAt.toISOString()}>{formatDateTime(m.createdAt)}</time>
                  </p>
                  {m.subject && <p className="mb-1 font-bold">{m.subject}</p>}
                  <LinkedText text={m.body} origin={origin} className="whitespace-pre-line break-words" />
                </Card>
              ))}
            </ul>
          )}
        </section>
      </div>
    </Page>
  );
}
