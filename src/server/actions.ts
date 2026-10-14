import "server-only";
import { getTranslations } from "next-intl/server";
import { isDomainError } from "./errors";

/** State returned by form server actions to useActionState. */
export type FormState = {
  ok?: boolean;
  error?: string;
  fieldErrors?: Record<string, string>;
  message?: string;
  data?: Record<string, string>;
};

/**
 * Turn an expected DomainError into a translated form state. Unexpected errors
 * are logged and shown as the generic server error (spec §13 tone).
 */
export async function formError(err: unknown): Promise<FormState> {
  const t = await getTranslations("errors");
  if (isDomainError(err)) {
    const issues = (err.details?.issues as { field: string; code: string }[] | undefined) ?? [];
    const fieldErrors = Object.fromEntries(issues.map((i) => [i.field, t(i.code as "required")]));
    if (err.code === "duplicate_phone") fieldErrors.phone = t("duplicate_phone");
    if (err.code === "duplicate_email") fieldErrors.email = t("duplicate_email");
    return { ok: false, error: t(err.code), fieldErrors };
  }
  console.error("[action] unexpected error", err);
  const common = await getTranslations("common");
  return { ok: false, error: common("serverError") };
}

export function str(form: FormData, key: string): string {
  const v = form.get(key);
  return typeof v === "string" ? v : "";
}

export function bool(form: FormData, key: string): boolean {
  const v = form.get(key);
  return v === "on" || v === "true" || v === "1";
}
