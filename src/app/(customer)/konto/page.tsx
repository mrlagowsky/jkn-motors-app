import { eq } from "drizzle-orm";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { ActionForm } from "@/components/ui/action-form";
import { Toggle } from "@/components/ui/field";
import { db } from "@/server/db/client";
import { customerProfiles } from "@/server/db/schema";
import { CHANNELS, channelAllowed, MESSAGE_TYPES } from "@/server/notify/prefs";
import { deletionRequestAction, savePrefsAction } from "../engagement-actions";
import { InstallGuide } from "@/components/pwa/install-guide";
import { PushToggle } from "@/components/pwa/push-toggle";
import { vapidPublicKey } from "@/server/messaging/providers";
import { buttonClass } from "@/components/ui/button-styles";
import { SignOutButton } from "@/components/ui/sign-out-button";
import { MapPinIcon } from "@/components/ui/icons";
import { Card, Page, ScreenHeader } from "@/components/ui/layout";
import { toggleState } from "@/lib/consents";
import { formatPhone } from "@/lib/identity";
import { requireCustomer } from "@/server/auth/next";
import { getConsents } from "@/server/consents/service";
import { getSettings } from "@/server/settings/service";
import { ConsentsForm } from "./consents-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("customer.account");
  return { title: t("title") };
}

export default async function AccountPage() {
  const actor = await requireCustomer();
  const t = await getTranslations("customer.account");
  const tc = await getTranslations("common");
  const [consents, business, legal, profile] = await Promise.all([
    getConsents(actor.user.id),
    getSettings("business"),
    getSettings("legal"),
    db.select({ prefs: customerProfiles.notificationPrefs }).from(customerProfiles).where(eq(customerProfiles.userId, actor.user.id)).limit(1),
  ]);
  const prefs = profile[0]?.prefs ?? {};
  const address = [business.address.street, business.address.postalCode, business.address.locality]
    .filter(Boolean)
    .join(", ");
  const directions = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(
    `${business.address.street}, ${business.address.locality}, Polska`,
  )}`;
  const hours = [business.openingHours.reception, business.openingHours.pickup, business.openingHours.phone].filter(Boolean);

  return (
    <Page>
      <ScreenHeader title={t("title")} />
      <div className="space-y-6">
        <Card>
          <Eyebrow className="mb-4">{t("details")}</Eyebrow>
          <dl className="space-y-3">
            <div>
              <dt className="label text-muted">{t("name")}</dt>
              <dd>
                {actor.user.firstName} {actor.user.lastName}
              </dd>
            </div>
            {actor.user.phone && (
              <div>
                <dt className="label text-muted">{t("phone")}</dt>
                <dd>{formatPhone(actor.user.phone)}</dd>
              </div>
            )}
            {actor.user.email && (
              <div>
                <dt className="label text-muted">{t("email")}</dt>
                <dd className="break-all">{actor.user.email}</dd>
              </div>
            )}
          </dl>
          {/* Changes verified by a code come with real SMS and e-mail; until then the team changes them on request. */}
          <p className="mt-4 text-[15px] text-muted">{t("detailsHint")}</p>
          <Link
            href={`/wiadomosci?pytanie=${encodeURIComponent(t("detailsChangeTopic"))}` as Route}
            className={`${buttonClass("secondary", true)} mt-3`}
          >
            {t("detailsChange")}
          </Link>
        </Card>

        <Card>
          <Eyebrow className="mb-2">{t("consentsTitle")}</Eyebrow>
          <p className="mb-2 text-[15px] text-muted">{t("consentsLead")}</p>
          <ConsentsForm current={toggleState(consents)} />
          {/* The privacy notice (spec §14): shown at account creation and here, once the admin has entered it. */}
          {legal.privacyNoticePl && (
            <details className="mt-4 border-t border-line pt-2">
              <summary className="min-h-touch cursor-pointer content-center font-semibold">{t("privacyTitle")}</summary>
              <p className="mt-2 whitespace-pre-line text-[15px] text-muted">{legal.privacyNoticePl}</p>
              {legal.policyVersion && <p className="mt-2 text-[13px] text-muted">{t("privacyVersion", { version: legal.policyVersion })}</p>}
            </details>
          )}
        </Card>

        <Card>
          <Eyebrow className="mb-4">{t("contactTitle")}</Eyebrow>
          <p className="font-semibold">
            {business.name}
            {business.showFormerly && business.formerly ? (
              <span className="font-normal text-muted"> · {tc("formerly", { name: business.formerly })}</span>
            ) : null}
          </p>
          <p>{address}</p>
          {business.address.note && <p className="text-muted">{business.address.note}</p>}
          <div className="mt-4 space-y-3">
            <a href={directions} target="_blank" rel="noopener noreferrer" className={buttonClass("secondary", true)}>
              <MapPinIcon />
              {t("directions")}
            </a>
            {business.phone && (
              <a href={`tel:${business.phone}`} className={buttonClass("secondary", true)}>
                {t("phoneLabel")}: {formatPhone(business.phone)}
              </a>
            )}
            <a href={`mailto:${business.email}`} className={buttonClass("ghost", true)}>
              {t("emailLabel")}: {business.email}
            </a>
          </div>
          {hours.length > 0 && (
            <div className="mt-4">
              <p className="label text-muted">{t("hours")}</p>
              {hours.map((h) => (
                <p key={h}>{h}</p>
              ))}
            </div>
          )}
        </Card>

        <Card>
          <Eyebrow className="mb-2">{t("prefsTitle")}</Eyebrow>
          <p className="mb-3 text-[15px] text-muted">{t("prefsLead")}</p>
          <ActionForm action={savePrefsAction} submitLabel={t("prefsSave")}>
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead>
                  <tr className="label text-muted">
                    <th className="py-2 pr-2 font-normal">{t("prefsType")}</th>
                    {CHANNELS.map((c) => (
                      <th key={c} className="px-1 py-2 text-center font-normal">{t(`prefsChannel.${c}`)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {MESSAGE_TYPES.map((type) => (
                    <tr key={type} className="border-t border-line">
                      <th scope="row" className="py-3 pr-2 font-semibold">{t(`prefsTypes.${type}`)}</th>
                      {CHANNELS.map((c) => (
                        <td key={c} className="px-1 py-1 text-center">
                          <label className="inline-flex min-h-touch min-w-12 cursor-pointer items-center justify-center">
                            <input
                              type="checkbox"
                              name={`${type}_${c}`}
                              defaultChecked={channelAllowed(prefs, type, c)}
                              aria-label={`${t(`prefsTypes.${type}`)}: ${t(`prefsChannel.${c}`)}`}
                              className="h-5 w-5 accent-[var(--red)]"
                            />
                          </label>
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {/* Not "marketing_push": that is the table's marketing × push cell. */}
            <Toggle id="consent_marketing_push" name="consent_marketing_push" label={t("marketingPush")} hint={t("marketingPushHint")} defaultChecked={consents.marketing_push.granted} />
            <p className="text-[13px] text-muted">{t("prefsNote")}</p>
          </ActionForm>
        </Card>

        <Card>
          <InstallGuide />
          <div className="mt-4">
            <PushToggle vapidPublicKey={vapidPublicKey()} />
          </div>
        </Card>

        <Card>
          <Eyebrow className="mb-2">{t("dataTitle")}</Eyebrow>
          <p className="mb-3 text-[15px] text-muted">{t("dataLead")}</p>
          <a href="/konto/dane" className={buttonClass("secondary", true)} download>{t("dataDownload")}</a>
        </Card>

        <Card>
          <Eyebrow className="mb-2">{t("deleteTitle")}</Eyebrow>
          <p className="mb-3 text-[15px] text-muted">{t("deleteLead")}</p>
          <ActionForm action={deletionRequestAction} submitLabel={t("deleteRequest")} variant="ghost" confirm={t("deleteConfirm")} />
        </Card>

        <SignOutButton label={tc("signOut")} />
      </div>
    </Page>
  );
}
