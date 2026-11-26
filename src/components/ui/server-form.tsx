"use client";

import { useTranslations } from "next-intl";
import {
  createContext,
  startTransition,
  useActionState,
  useCallback,
  useEffect,
  useRef,
  type ComponentProps,
  type FormEvent,
} from "react";
import { classifyActionError, STALE_BUILD_EVENT } from "@/lib/action-errors";
import { clearFormDirty, markFormDirty } from "@/lib/dirty-forms";
import type { FormState } from "@/server/actions";

/** Field errors of the surrounding form by input name, read by Field/TextArea/Select. */
export const FieldErrorsContext = createContext<Record<string, string>>({});

type ServerAction = (prev: FormState, form: FormData) => Promise<FormState>;

/** Never dispatched from the browser yet: the state comes from a pre-hydration post (or is empty). */
const NOT_DISPATCHED: FormState = {};

/**
 * Server-action form state that keeps what the user typed when the action
 * fails. React resets an `action={fn}` form after every submission, even on a
 * validation error, so a long summary or a new customer's details would be
 * lost. Once hydrated, the submit is dispatched by hand (React then skips its
 * reset but still drives useFormStatus) and the form is reset only on
 * success. Before hydration the form still posts to the server action.
 *
 * In the browser the call is wrapped: when it fails on the way (a stale build
 * after an update, the maintenance answer, no network — lib/action-errors.ts)
 * the form shows that as its error instead of the error page, so nothing typed
 * is lost. After a failed submit the first error is scrolled into view and
 * focused (a long form on a phone would otherwise look unchanged).
 */
export function useServerForm(serverAction: ServerAction, opts: { resetOnSuccess?: boolean } = {}) {
  const t = useTranslations("appUpdate");
  // The plain server action: its dispatch is the form's `action`, which posts before hydration.
  const [serverState, serverDispatch] = useActionState<FormState, FormData>(serverAction, {});
  const [clientState, clientDispatch] = useActionState<FormState, FormData>(async (prev, data) => {
    try {
      return await serverAction(prev, data);
    } catch (err) {
      const kind = classifyActionError(err);
      // A redirect, notFound or a real bug: as before (router, error page).
      if (!kind) throw err;
      if (kind === "stale") window.dispatchEvent(new Event(STALE_BUILD_EVENT));
      return { ok: false, error: t(kind), data: { clientError: kind } };
    }
  }, NOT_DISPATCHED);
  const state = clientState === NOT_DISPATCHED ? serverState : clientState;
  const ref = useRef<HTMLFormElement | null>(null);
  const attach = useCallback((el: HTMLFormElement | null) => {
    ref.current = el;
  }, []);
  const resetOnSuccess = opts.resetOnSuccess ?? true;
  useEffect(() => {
    const form = ref.current;
    if (!form) return;
    if (state.ok) {
      if (resetOnSuccess) form.reset();
      clearFormDirty(form);
    } else if (state.ok === false) {
      revealFirstError(form);
    }
  }, [state, resetOnSuccess]);
  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const submitter = (e.nativeEvent as SubmitEvent).submitter;
    const data = new FormData(e.currentTarget, submitter);
    startTransition(() => clientDispatch(data));
  }
  return { state, formProps: { action: serverDispatch, attach, onSubmit } };
}

/** The staff bottom navigation covers about this much of the screen's bottom edge. */
const BOTTOM_NAV_PX = 72;

/**
 * Scroll the first marked field (or the form's error message) into the middle
 * of the screen and focus it; opens a collapsed <details> around it first.
 */
export function revealFirstError(form: HTMLElement) {
  const el = form.querySelector<HTMLElement>('[aria-invalid="true"], [data-form-error], [role="alert"]');
  if (!el) return;
  const details = el.closest("details");
  if (details && !details.open) details.open = true;
  // Not when it already shows (e.g. next to a submit bar pinned above the bottom navigation).
  const box = el.getBoundingClientRect();
  if (box.top < 0 || box.bottom > window.innerHeight - BOTTOM_NAV_PX) el.scrollIntoView({ block: "center" });
  if (!el.matches("input, select, textarea, button, a[href], [tabindex]")) el.setAttribute("tabindex", "-1");
  el.focus({ preventScroll: true });
}

/** `<form>` wired to useServerForm. */
export function ServerForm({
  form: { action, attach, onSubmit: submit },
  fieldErrors,
  onSubmit,
  onInput,
  children,
  ...props
}: Omit<ComponentProps<"form">, "action" | "ref"> & {
  form: ReturnType<typeof useServerForm>["formProps"];
  /** Errors to show on fields that do not get an explicit `error` prop. */
  fieldErrors?: Record<string, string>;
}) {
  return (
    <FieldErrorsContext.Provider value={fieldErrors ?? NO_ERRORS}>
      <form
        noValidate
        {...props}
        action={action}
        ref={attach}
        onInput={(e) => {
          markFormDirty(e.currentTarget);
          onInput?.(e);
        }}
        onSubmit={(e) => {
          onSubmit?.(e);
          if (e.defaultPrevented) return;
          submit(e);
        }}
      >
        {children}
      </form>
    </FieldErrorsContext.Provider>
  );
}

const NO_ERRORS: Record<string, string> = {};
