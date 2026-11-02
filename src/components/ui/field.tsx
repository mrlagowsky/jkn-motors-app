"use client";

import { useContext, type ComponentProps, type ReactNode } from "react";
import { FieldErrorsContext } from "./server-form";

/** An explicit error wins; otherwise the surrounding form's error for this input name. */
function useFieldError(name: string | undefined, error: ReactNode) {
  const errors = useContext(FieldErrorsContext);
  return error ?? (name ? errors[name] : undefined);
}

const inputClass =
  "block w-full min-h-touch rounded-[10px] border border-line bg-bg2 px-4 text-[17px] text-ink placeholder:text-muted/70 focus:border-muted focus:outline-none aria-[invalid=true]:border-danger";

export function Label({ htmlFor, children }: { htmlFor: string; children: ReactNode }) {
  return (
    <label htmlFor={htmlFor} className="label mb-2 block text-muted">
      {children}
    </label>
  );
}

export function FieldError({ id, children }: { id: string; children?: ReactNode }) {
  if (!children) return null;
  return (
    <p id={id} role="alert" className="mt-2 text-[15px] text-danger">
      {children}
    </p>
  );
}

/** The surrounding form's error for a group of inputs (e.g. checkboxes with one name). */
export function GroupError({ name }: { name: string }) {
  const error = useFieldError(name, undefined);
  return <FieldError id={`${name}-error`}>{error}</FieldError>;
}

export function FieldHint({ id, children }: { id: string; children?: ReactNode }) {
  if (!children) return null;
  return (
    <p id={id} className="mt-2 text-[15px] text-muted">
      {children}
    </p>
  );
}

/** Labelled input with hint and error wired to aria-describedby. */
export function Field({
  id,
  label,
  hint,
  error: explicitError,
  className = "",
  ...input
}: ComponentProps<"input"> & { id: string; label: ReactNode; hint?: ReactNode; error?: ReactNode }) {
  const error = useFieldError(input.name, explicitError);
  const describedBy = [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(" ") || undefined;
  return (
    <div className={className}>
      <Label htmlFor={id}>{label}</Label>
      <input id={id} aria-invalid={error ? true : undefined} aria-describedby={describedBy} className={inputClass} {...input} />
      <FieldHint id={`${id}-hint`}>{hint}</FieldHint>
      <FieldError id={`${id}-error`}>{error}</FieldError>
    </div>
  );
}

export function TextArea({
  id,
  label,
  hint,
  error: explicitError,
  className = "",
  ...props
}: ComponentProps<"textarea"> & { id: string; label: ReactNode; hint?: ReactNode; error?: ReactNode }) {
  const error = useFieldError(props.name, explicitError);
  const describedBy = [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(" ") || undefined;
  return (
    <div className={className}>
      <Label htmlFor={id}>{label}</Label>
      <textarea
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        className={`${inputClass} min-h-28 py-3 leading-normal`}
        {...props}
      />
      <FieldHint id={`${id}-hint`}>{hint}</FieldHint>
      <FieldError id={`${id}-error`}>{error}</FieldError>
    </div>
  );
}

export function Select({
  id,
  label,
  hint,
  error: explicitError,
  className = "",
  children,
  ...props
}: ComponentProps<"select"> & { id: string; label: ReactNode; hint?: ReactNode; error?: ReactNode }) {
  const error = useFieldError(props.name, explicitError);
  return (
    <div className={className}>
      <Label htmlFor={id}>{label}</Label>
      <select id={id} aria-invalid={error ? true : undefined} className={`${inputClass} appearance-none`} {...props}>
        {children}
      </select>
      <FieldHint id={`${id}-hint`}>{hint}</FieldHint>
      <FieldError id={`${id}-error`}>{error}</FieldError>
    </div>
  );
}

/** Large on/off switch (a styled checkbox) with label and hint; at least 48 px tall. */
export function Toggle({
  id,
  label,
  hint,
  ...props
}: Omit<ComponentProps<"input">, "type"> & { id: string; label: ReactNode; hint?: ReactNode }) {
  return (
    <label htmlFor={id} className="flex min-h-touch cursor-pointer items-start justify-between gap-4 py-3">
      <span>
        <span className="block font-semibold">{label}</span>
        {hint ? <span className="mt-1 block text-[15px] text-muted">{hint}</span> : null}
      </span>
      <span className="relative mt-1 inline-flex shrink-0">
        <input id={id} type="checkbox" className="peer sr-only" {...props} />
        <span className="h-7 w-12 rounded-full border border-line bg-bg3 transition-colors peer-checked:border-red peer-checked:bg-red peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-red2" />
        <span className="absolute top-1 left-1 h-5 w-5 rounded-full bg-ink transition-transform peer-checked:translate-x-5" />
      </span>
    </label>
  );
}

/** Plain checkbox row, 48 px target. */
export function Checkbox({
  id,
  label,
  ...props
}: Omit<ComponentProps<"input">, "type"> & { id: string; label: ReactNode }) {
  return (
    <label htmlFor={id} className="flex min-h-touch cursor-pointer items-center gap-3">
      <input id={id} type="checkbox" className="h-5 w-5 shrink-0 accent-[var(--red)]" {...props} />
      <span>{label}</span>
    </label>
  );
}
