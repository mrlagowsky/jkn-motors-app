import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { InstallGuide } from "@/components/pwa/install-guide";
import { PushToggle } from "@/components/pwa/push-toggle";
import { vapidPublicKey } from "@/server/messaging/providers";
import { buttonClass } from "@/components/ui/button-styles";
import { SignOutButton } from "@/components/ui/sign-out-button";
import { MapPinIcon } from "@/components/ui/icons";
import { Card, Page, ScreenHeader } from "@/components/ui/layout";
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
  const [consents, business] = await Promise.all([getConsents(actor.user.id), getSettings("business")]);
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
          <p className="mt-4 text-[15px] text-muted">{t("detailsHint")}</p>
        </Card>

        <Card>
          <Eyebrow className="mb-2">{t("consentsTitle")}</Eyebrow>
          <p className="mb-2 text-[15px] text-muted">{t("consentsLead")}</p>
          <ConsentsForm
            current={{
              service_reminders: consents.service_reminders.granted,
              marketing_sms: consents.marketing_sms.granted,
              marketing_email: consents.marketing_email.granted,
              media_use: consents.media_use.granted,
            }}
          />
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
          <InstallGuide />
          <div className="mt-4">
            <PushToggle vapidPublicKey={vapidPublicKey()} />
          </div>
        </Card>

        <Card>
          <Eyebrow className="mb-2">{t("deleteTitle")}</Eyebrow>
          <p className="text-[15px] text-muted">{t("deleteLead", { email: business.email })}</p>
        </Card>

        <SignOutButton label={tc("signOut")} />
      </div>
    </Page>
  );
}
