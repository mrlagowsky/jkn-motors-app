"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { SubmitButton } from "@/components/ui/button";
import { Notice } from "@/components/ui/layout";
import type { FormState } from "@/server/actions";
import { magicLinkAction } from "../actions";

export function MagicLinkForm({ token }: { token: string }) {
  const t = useTranslations("auth.magic");
  const [state, action] = useActionState<FormState, FormData>(magicLinkAction, {});
  return (
    <form action={action} className="space-y-5">
      {state.error && (
        <Notice tone="danger">
          {state.error}{" "}
          <Link href="/logowanie" className="underline underline-offset-4">
            {t("toSignIn")}
          </Link>
        </Notice>
      )}
      <input type="hidden" name="token" value={token} />
      <SubmitButton>{t("submit")}</SubmitButton>
    </form>
  );
}
