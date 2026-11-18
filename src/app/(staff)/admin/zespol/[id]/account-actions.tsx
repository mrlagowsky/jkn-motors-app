"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { SubmitButton } from "@/components/ui/button";
import { Notice } from "@/components/ui/layout";
import { accountAction } from "../actions";
import { InviteLinkPanel, type TeamFormState } from "../invite-link";

export function AccountActions({
  id,
  status,
  hasPassword,
  isSelf,
}: {
  id: string;
  status: "invited" | "active" | "deactivated";
  hasPassword: boolean;
  isSelf: boolean;
}) {
  const t = useTranslations("admin.team");
  const [state, action] = useActionState<TeamFormState, FormData>(accountAction, {});

  const op = (name: string, label: string, hint?: string, variant: "secondary" | "danger" = "secondary", confirm?: string) => (
    <form
      action={action}
      className="space-y-2"
      onSubmit={(e) => {
        // React skips the action when the submit event was prevented.
        if (confirm && !window.confirm(confirm)) e.preventDefault();
      }}
    >
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="op" value={name} />
      <SubmitButton variant={variant}>{label}</SubmitButton>
      {hint && <p className="text-[15px] text-muted">{hint}</p>}
    </form>
  );

  return (
    <div className="space-y-5">
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      {state.message && <Notice tone="success">{state.message}</Notice>}
      {state.invite && <InviteLinkPanel invite={state.invite} />}
      {status === "invited" && !hasPassword && op("resent", t("resendInvite"), t("resendInviteHint"))}
      {status === "active" && !isSelf && op("reset", t("resetAccess"), t("resetAccessHint"), "secondary", t("resetAccessConfirm"))}
      {status !== "deactivated" && hasPassword && !isSelf && op("revoked", t("revokeSessions"))}
      {status !== "deactivated" && hasPassword && op("reset2fa", t("reset2fa"), t("reset2faHint"))}
      {status !== "deactivated" && op("deactivate", t("deactivate"), t("deactivateHint"), "danger")}
      {status === "deactivated" && op("reactivate", t("reactivate"))}
    </div>
  );
}
