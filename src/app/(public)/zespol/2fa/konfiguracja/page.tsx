/* eslint-disable @next/next/no-img-element -- inline data: URL QR code */
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import QRCode from "qrcode";
import { MFA_COOKIE, readFlowCookie } from "@/server/auth/next";
import { staffEnrollStart } from "@/server/auth/staff-flows";
import { TotpForm } from "../../forms";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("auth.enroll");
  return { title: t("title") };
}

/** Mandatory TOTP enrollment for staff (first sign-in, or after an admin reset). */
export default async function EnrollPage({ searchParams }: PageProps<"/zespol/2fa/konfiguracja">) {
  const pending = await readFlowCookie(MFA_COOKIE);
  const setup = pending ? await staffEnrollStart(pending) : null;
  if (!setup) redirect("/zespol/logowanie");
  const t = await getTranslations("auth.enroll");
  const qr = await QRCode.toDataURL(setup.uri, { margin: 1, width: 240, color: { dark: "#111111", light: "#FFFFFF" } });
  const { next } = await searchParams;
  return (
    <div className="space-y-8">
      <div className="space-y-3">
        <h1 className="display text-4xl">{t("title")}</h1>
        <p className="text-muted">{t("lead")}</p>
      </div>
      <div className="flex justify-center">
        <img src={qr} width={240} height={240} alt={t("qrAlt")} className="rounded-media" />
      </div>
      <div className="space-y-2">
        <p className="text-[15px] text-muted">{t("manualKey")}</p>
        <code className="block rounded-card border border-line bg-bg2 px-4 py-3 text-center font-mono text-[15px] tracking-wider break-all select-all">
          {setup.secret.replace(/(.{4})/g, "$1 ").trim()}
        </code>
      </div>
      <TotpForm mode="enroll" next={typeof next === "string" ? next : ""} />
    </div>
  );
}
