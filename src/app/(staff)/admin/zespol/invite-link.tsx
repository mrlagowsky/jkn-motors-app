"use client";

/* eslint-disable @next/next/no-img-element -- inline data: URL QR code */
import { useTranslations } from "next-intl";
import { useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Eyebrow } from "@/components/brand/speed-lines";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/layout";
import { formatDateTime } from "@/lib/format";
import type { FormState } from "@/server/actions";

/** A staff invite link as the admin sees it, once (src/server/staff/service.ts). */
export type InviteLinkView = {
  userId: string;
  name: string;
  email: string;
  url: string;
  /** The same link as a QR code (PNG data URL). */
  qr: string;
  expiresAt: string;
  emailSent: boolean;
};

/** Zespół actions that hand out an invite link return it in the action state, never in a URL. */
export type TeamFormState = FormState & { invite?: InviteLinkView };

const noop = () => () => {};

/**
 * The link after an invite, a new link or an access reset: text to copy or
 * share, and a QR code the employee scans with their own phone. It lives only
 * in this page's memory and can't be shown again; a new link replaces it.
 */
export function InviteLinkPanel({ invite, children }: { invite: InviteLinkView; children?: ReactNode }) {
  const t = useTranslations("admin.team.inviteLink");
  const input = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState<"done" | "manual" | null>(null);
  // Phones offer the share sheet (SMS, WhatsApp…); desktops usually don't.
  const canShare = useSyncExternalStore(noop, () => typeof navigator.share === "function", () => false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(invite.url);
      setCopied("done");
    } catch {
      // No clipboard API over plain http: select the text for a manual copy.
      input.current?.select();
      setCopied("manual");
    }
  }

  async function share() {
    try {
      await navigator.share({ title: t("shareTitle"), url: invite.url });
    } catch {
      // Closed the share sheet: nothing to do.
    }
  }

  return (
    <div className="jkn-pop space-y-5 rounded-card border border-red/60 bg-bg2 p-5 sm:p-6">
      <div className="space-y-2">
        <Eyebrow>{t("title")}</Eyebrow>
        <p className="font-semibold break-all">{t("for", { name: invite.name, email: invite.email })}</p>
        <p className="text-muted">{t("lead")}</p>
      </div>
      {invite.emailSent ? (
        <Notice tone="info">{t("emailSent", { email: invite.email })}</Notice>
      ) : (
        <Notice tone="warning">{t("emailOff")}</Notice>
      )}
      <div className="space-y-2 text-center">
        <img src={invite.qr} width={240} height={240} alt={t("qrAlt")} className="mx-auto rounded-media" />
        <p className="text-[15px] text-muted">{t("qrHint")}</p>
      </div>
      <div className="space-y-3">
        <label htmlFor={`invite-url-${invite.userId}`} className="label block text-muted">
          {t("urlLabel")}
        </label>
        <input
          ref={input}
          id={`invite-url-${invite.userId}`}
          readOnly
          value={invite.url}
          onFocus={(e) => e.currentTarget.select()}
          className="block min-h-touch w-full rounded-[10px] border border-line bg-bg px-4 font-mono text-[15px] text-ink focus:border-muted focus:outline-none"
        />
        <div className="grid gap-3 sm:grid-cols-2">
          <Button type="button" block onClick={() => void copy()}>
            {t("copy")}
          </Button>
          {canShare && (
            <Button type="button" variant="secondary" block onClick={() => void share()}>
              {t("share")}
            </Button>
          )}
        </div>
        {copied && (
          <p role="status" className="text-[15px] text-muted">
            {copied === "done" ? t("copied") : t("copyManual")}
          </p>
        )}
      </div>
      <p className="text-[15px] text-muted">{t("validUntil", { date: formatDateTime(new Date(invite.expiresAt)) })}</p>
      {children}
    </div>
  );
}
