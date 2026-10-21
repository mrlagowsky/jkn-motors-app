"use client";

import { useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import type { FormState } from "@/server/actions";
import { SubmitButton } from "./button";
import type { ButtonVariant } from "./button-styles";
import { Notice } from "./layout";
import { ServerForm, useServerForm } from "./server-form";

/**
 * Generic form around a server action: shows the error or success message and
 * refreshes the page data after success. Fields are passed as children.
 */
export function ActionForm({
  action: serverAction,
  submitLabel,
  children,
  variant = "secondary",
  block = true,
  className = "space-y-4",
  confirm,
}: {
  action: (prev: FormState, form: FormData) => Promise<FormState>;
  submitLabel: ReactNode;
  children?: ReactNode;
  variant?: ButtonVariant;
  block?: boolean;
  className?: string;
  /** Ask before submitting (destructive actions). */
  confirm?: string;
}) {
  const router = useRouter();
  const { state, formProps } = useServerForm(serverAction);
  useEffect(() => {
    if (state.ok) router.refresh();
  }, [state, router]);
  return (
    <ServerForm
      form={formProps}
      fieldErrors={state.fieldErrors}
      className={className}
      onSubmit={(e) => {
        if (confirm && !window.confirm(confirm)) e.preventDefault();
      }}
    >
      {children}
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      {state.ok && state.message && <Notice tone="success">{state.message}</Notice>}
      <SubmitButton variant={variant} block={block}>
        {submitLabel}
      </SubmitButton>
    </ServerForm>
  );
}
