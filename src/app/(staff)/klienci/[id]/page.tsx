import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Eyebrow } from "@/components/brand/speed-lines";
import { ActionForm } from "@/components/ui/action-form";
import { buttonClass } from "@/components/ui/button-styles";
import { Field, Select, Toggle } from "@/components/ui/field";
import { ChevronRightIcon } from "@/components/ui/icons";
import { Card, EmptyState, Notice, Page, ScreenHeader } from "@/components/ui/layout";
import { StatusChip } from "@/components/ui/status";
import { formatDate, formatDateTime } from "@/lib/format";
import { formatPhone } from "@/lib/identity";
import { requireOfficeView } from "@/server/auth/next";
import { hasCapability } from "@/server/authz/capabilities";
import { now } from "@/server/clock";
import { getCustomerCard } from "@/server/customers/service";
import { isDomainError } from "@/server/errors";
import { contactLogFor } from "@/server/requests/queries";
import { consentHistory } from "@/server/rodo/service";
import { recordRecentView } from "@/server/search/service";
import { staffDirectory } from "@/server/visits/queries";
import { anonymiseAction, resendInviteAction, setVipAction, transferVehicleAction } from "./actions";
import { PreviousCars } from "./previous-cars";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("visit");
  return { title: t("customer") };
}

/** Customer card (spec §3): call/SMS/e-mail, VIP, consents, invite status, cars, communication log, notes. */
export default async function CustomerCardPage({ params, searchParams }: PageProps<"/klienci/[id]">) {
  const actor = await requireOfficeView();
  const { id } = await params;
  const { sent, anonimizacja } = await searchParams;
  const anonymised = anonimizacja === "1";
  let card;
  try {
    card = await getCustomerCard(actor, id);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  await recordRecentView(actor, "customer", id);
  const t = await getTranslations("customerCard");
  const tl = await getTranslations("labels");
  const tc = await getTranslations("consents");
  const tf = await getTranslations("staff.newCustomer");
  const { user, profile, consents, cars, log } = card;
  const canVip = hasCapability(actor.user, "customers.vip");
  const canSms = hasCapability(actor.user, "sms.send");
  const isAdmin = actor.user.role === "admin";
  const tk = await getTranslations("staff.toContact");
  const td = await getTranslations("deliveryErrors");
  const [calls, history, staff] = await Promise.all([contactLogFor(actor, id), consentHistory(actor, id), staffDirectory()]);

  return (
    <Page>
      <ScreenHeader
        eyebrow={profile.type === "company" ? profile.companyName ?? t("company") : undefined}
        title={`${user.firstName} ${user.lastName}`.trim()}
        action={profile.vip ? <span className="rounded border border-red px-2 py-0.5 text-[13px] font-bold text-red2">{tl("vip")}</span> : null}
      />
      <div className="mb-6 grid grid-cols-3 gap-2">
        {user.phone ? <a href={`tel:${user.phone}`} className={buttonClass("secondary")}>{t("call")}</a> : <span />}
        {user.phone && canSms ? (
          <Link href={`/klienci/${user.id}/sms` as Route} className={buttonClass("secondary")}>{t("sms")}</Link>
        ) : user.phone ? (
          <a href={`sms:${user.phone}`} className={buttonClass("secondary")}>{t("sms")}</a>
        ) : <span />}
        {user.email ? <a href={`mailto:${user.email}`} className={buttonClass("secondary")}>{t("email")}</a> : <span />}
      </div>
      {sent === "sms" && (
        <div className="mb-6">
          <Notice tone="success">{t("smsSent")}</Notice>
        </div>
      )}

      <div className="space-y-6">
        <Card>
          <dl className="space-y-2">
            {user.phone && <div><dt className="label text-muted">{tf("phone")}</dt><dd>{formatPhone(user.phone)}</dd></div>}
            {user.email && <div><dt className="label text-muted">{tf("email")}</dt><dd className="break-all">{user.email}</dd></div>}
            {profile.nip && <div><dt className="label text-muted">{tf("nip")}</dt><dd>{profile.nip}</dd></div>}
          </dl>
          <Link href={`/klienci/${user.id}/edycja` as Route} className="mt-4 inline-block font-semibold underline underline-offset-4">{t("edit")}</Link>
        </Card>

        <Card>
          <Eyebrow className="mb-3">{t("carsTitle")}</Eyebrow>
          {cars.length === 0 ? (
            <p className="text-muted">—</p>
          ) : (
            <ul className="divide-y divide-line">
              {cars.map((c) => (
                <li key={c.id}>
                  <Link href={`/pojazdy/${c.id}` as Route} className="flex min-h-touch items-center justify-between gap-3 py-2 hover:text-red2">
                    <span>
                      <span className="block font-bold">{c.make} {c.model}{c.modelYear ? ` (${c.modelYear})` : ""}</span>
                      <span className="block text-[15px] text-muted">{[c.plate, c.status === "archived" ? t("archived") : null].filter(Boolean).join(" · ")}</span>
                    </span>
                    <span className="flex items-center gap-2">
                      {c.activeVisit && <StatusChip status={c.activeVisit.status} />}
                      <ChevronRightIcon className="text-muted" />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {card.previousCars.length > 0 && <PreviousCars cars={card.previousCars} />}
          {hasCapability(actor.user, "customers.create") && (
            <Link href={`/klienci/${user.id}/nowe-auto` as Route} className={`${buttonClass("secondary", true)} mt-4`}>{t("addVehicle")}</Link>
          )}
          {/* A car whose VIN is already in the system (sold between customers, or entered under the wrong one). */}
          {isAdmin && user.status !== "deactivated" && (
            <details className="mt-4">
              <summary className="min-h-touch cursor-pointer content-center font-semibold">{t("transferTitle")}</summary>
              <p className="my-3 text-[15px] text-muted">{t("transferLead")}</p>
              <ActionForm action={transferVehicleAction} submitLabel={t("transferSubmit")} confirm={t("transferConfirm")}>
                <input type="hidden" name="id" value={user.id} />
                <Field id="transfer-vin" name="vin" label={t("transferVin")} autoComplete="off" />
                <Field id="transfer-reason" name="reason" label={t("transferReason")} />
              </ActionForm>
            </details>
          )}
        </Card>

        <Card>
          <Eyebrow className="mb-3">{t("consentsTitle")}</Eyebrow>
          <ul className="space-y-1 text-[15px]">
            {(["service_reminders", "marketing_sms", "marketing_email", "media_use"] as const).map((k) => (
              <li key={k} className="flex justify-between gap-3">
                <span>{tc(`${k}.label`)}</span>
                <span className={consents[k].granted ? "font-bold text-success" : "text-muted"}>{consents[k].granted ? t("consentYes") : t("consentNo")}</span>
              </li>
            ))}
          </ul>
          <Link href={`/klienci/${user.id}/zgody` as Route} className={`${buttonClass("secondary", true)} mt-4`}>{t("handover")}</Link>
        </Card>

        <Card>
          <Eyebrow className="mb-3">{t("inviteTitle")}</Eyebrow>
          <p className="mb-3">
            {tl(`inviteStatus.${profile.inviteStatus}`)}
            {profile.inviteSentAt ? <span className="text-muted"> · {formatDate(profile.inviteSentAt)}</span> : null}
          </p>
          {profile.inviteStatus !== "activated" && (
            <ActionForm action={resendInviteAction} submitLabel={t("resendInvite")}>
              <input type="hidden" name="id" value={user.id} />
            </ActionForm>
          )}
        </Card>

        {canVip && (
          <Card>
            <Eyebrow className="mb-3">{tl("vip")}</Eyebrow>
            {profile.vip && profile.vipSince && <p className="mb-2 text-[15px] text-muted">{t("vipSince", { date: formatDate(profile.vipSince) })}</p>}
            <ActionForm action={setVipAction} submitLabel={t("saveVip")}>
              <input type="hidden" name="id" value={user.id} />
              <Toggle id="vip" name="vip" label={t("setVip")} defaultChecked={profile.vip} />
              <Field id="vipNote" name="vipNote" label={t("vipNote")} defaultValue={profile.vipNote ?? ""} />
              <Select id="contactPersonId" name="contactPersonId" label={t("contactPerson")} hint={t("contactPersonHint")} defaultValue={profile.contactPersonId ?? ""}>
                <option value="">{t("contactPersonNone")}</option>
                {staff.map((s) => (
                  <option key={s.id} value={s.id}>{`${s.firstName} ${s.lastName}`.trim()}</option>
                ))}
              </Select>
            </ActionForm>
          </Card>
        )}

        {profile.staffNotes && (
          <Card>
            <Eyebrow className="mb-2">{t("notesTitle")}</Eyebrow>
            <p className="whitespace-pre-line">{profile.staffNotes}</p>
          </Card>
        )}

        <Card>
          <Eyebrow className="mb-3">{t("logTitle")}</Eyebrow>
          {log.length === 0 ? (
            <EmptyState>{t("logEmpty")}</EmptyState>
          ) : (
            <ul className="divide-y divide-line">
              {log.map((m) => (
                <li key={m.id} className="py-2 text-[15px]">
                  <p className="label flex justify-between gap-2 text-muted">
                    <span>
                      {tl(`channels.${m.channel}`)}
                      {m.label ? ` · ${m.label}` : ""}
                      {m.senderType === "employee" && m.senderName ? ` · ${t("sentBy", { name: m.senderName })}` : ""}
                    </span>
                    <time dateTime={m.createdAt.toISOString()}>{formatDateTime(m.createdAt)}</time>
                  </p>
                  {m.subject && <p className="font-semibold">{m.subject}</p>}
                  <p className="line-clamp-3 whitespace-pre-line text-muted">{m.hidden ? t("logHidden") : m.body}</p>
                  {m.status === "queued" && m.sendAfter && m.sendAfter > now() && <p className="text-[13px] text-info">{t("logScheduled", { at: formatDateTime(m.sendAfter) })}</p>}
                  {m.status === "cancelled" && <p className="text-[13px] text-muted">{t("logCancelled")}</p>}
                  {m.status === "failed" && <p className="text-[13px] text-danger">{t("logFailed")}{m.error ? ` · ${td.has(m.error) ? td(m.error) : m.error}` : ""}</p>}
                </li>
              ))}
            </ul>
          )}
        </Card>

        {calls.length > 0 && (
          <Card>
            <Eyebrow className="mb-3">{t("callsTitle")}</Eyebrow>
            <ul className="divide-y divide-line">
              {calls.map((c) => (
                <li key={c.log.id} className="py-2 text-[15px]">
                  <p className="label flex justify-between gap-2 text-muted">
                    <span>{tk(`outcomes.${c.log.outcome}`)} · {c.employee}</span>
                    <time dateTime={c.log.at.toISOString()}>{formatDateTime(c.log.at)}</time>
                  </p>
                  {(c.reminder || c.recommendation) && <p className="font-semibold">{c.reminder ?? c.recommendation}</p>}
                  {c.log.note && <p className="text-muted">{c.log.note}</p>}
                  {c.log.callbackOn && <p className="text-muted">{tk("callbackShort", { date: c.log.callbackOn.split("-").reverse().join(".") })}</p>}
                </li>
              ))}
            </ul>
          </Card>
        )}

        <Card>
          <Eyebrow className="mb-3">{t("consentHistory")}</Eyebrow>
          {history.length === 0 ? (
            <p className="text-[15px] text-muted">{t("consentHistoryEmpty")}</p>
          ) : (
            <ul className="divide-y divide-line text-[15px]">
              {history.map((h, i) => (
                <li key={i} className="flex flex-wrap justify-between gap-2 py-2">
                  <span>
                    {tc(`${h.type}.label` as "service_reminders.label")}: <strong>{h.granted ? t("consentYes") : t("consentNo")}</strong>
                  </span>
                  <span className="text-muted">
                    {formatDateTime(h.at)} · {tl(`consentMethods.${h.method}`)}
                    {h.witness ? ` · ${h.witness}` : ""} · {t("policyVersion", { version: h.policyVersion })}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {isAdmin && (
          <Card>
            <Eyebrow className="mb-3">{t("rodoTitle")}</Eyebrow>
            {anonymised && (
              <div className="mb-4">
                <Notice tone="success">{t("anonymised")}</Notice>
              </div>
            )}
            {/* No `download` attribute: without a fresh 2FA the route sends the admin to confirm it first. */}
            <a href={`/klienci/${user.id}/dane`} className={buttonClass("secondary", true)}>{t("exportData")}</a>
            <details className="mt-4">
              <summary className="min-h-touch cursor-pointer content-center font-semibold text-danger">{t("anonymiseTitle")}</summary>
              <p className="my-3 text-[15px] text-muted">{t("anonymiseLead")}</p>
              <ActionForm action={anonymiseAction} submitLabel={t("anonymise")} variant="danger" confirm={t("anonymiseConfirm")}>
                <input type="hidden" name="id" value={user.id} />
                <Field id="reason" name="reason" label={t("anonymiseReason")} />
              </ActionForm>
            </details>
          </Card>
        )}
      </div>
    </Page>
  );
}
