"use client";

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
import type { FormState } from "@/server/actions";

/** Field errors of the surrounding form by input name, read by Field/TextArea/Select. */
export const FieldErrorsContext = createContext<Record<string, string>>({});

type ServerAction = (prev: FormState, form: FormData) => Promise<FormState>;

/**
 * Server-action form state that keeps what the user typed when the action
 * fails. React resets an `action={fn}` form after every submission, even on a
 * validation error, so a long summary or a new customer's details would be
 * lost. Once hydrated, the submit is dispatched by hand (React then skips its
 * reset but still drives useFormStatus) and the form is reset only on
 * success. Before hydration the form still posts to the server action.
 */
export function useServerForm(serverAction: ServerAction, opts: { resetOnSuccess?: boolean } = {}) {
  const [state, dispatch] = useActionState<FormState, FormData>(serverAction, {});
  const ref = useRef<HTMLFormElement | null>(null);
  const attach = useCallback((el: HTMLFormElement | null) => {
    ref.current = el;
  }, []);
  const resetOnSuccess = opts.resetOnSuccess ?? true;
  useEffect(() => {
    if (state.ok && resetOnSuccess) ref.current?.reset();
  }, [state, resetOnSuccess]);
  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const submitter = (e.nativeEvent as SubmitEvent).submitter;
    const data = new FormData(e.currentTarget, submitter);
    startTransition(() => dispatch(data));
  }
  return { state, formProps: { action: dispatch, attach, onSubmit } };
}

/** `<form>` wired to useServerForm. */
export function ServerForm({
  form: { action, attach, onSubmit: submit },
  fieldErrors,
  onSubmit,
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
