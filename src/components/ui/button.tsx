"use client";

import Link, { useLinkStatus } from "next/link";
import { useEffect, useRef, type ComponentProps, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { SpeedLines } from "@/components/brand/speed-lines";
import { buttonClass, type ButtonVariant as Variant } from "./button-styles";

/** The loader's lines in the button's text colour where red would vanish (on the red button). */
const loaderClass = (variant: Variant) => (variant === "primary" || variant === "danger" ? "[&>span]:bg-current" : "");

export function Button({
  variant = "primary",
  block = false,
  className = "",
  ...props
}: ComponentProps<"button"> & { variant?: Variant; block?: boolean }) {
  return <button className={`${buttonClass(variant, block)} ${className}`} {...props} />;
}

/**
 * Link styled as a button. While the next page loads (a dynamic page over a
 * slow connection can take seconds), it shows the speed-lines loader and
 * aria-busy, so a tap never looks ignored.
 */
export function ButtonLink({
  variant = "primary",
  block = false,
  className = "",
  children,
  ...props
}: ComponentProps<typeof Link> & { variant?: Variant; block?: boolean }) {
  return (
    <Link className={`${buttonClass(variant, block)} ${className}`} {...props}>
      <LinkPending variant={variant} />
      {children}
    </Link>
  );
}

/** Inside a Link: the loader while its navigation is pending (useLinkStatus). */
function LinkPending({ variant }: { variant: Variant }) {
  const { pending } = useLinkStatus();
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const link = ref.current?.closest("a");
    if (!link) return;
    if (pending) link.setAttribute("aria-busy", "true");
    else link.removeAttribute("aria-busy");
  }, [pending]);
  // Always rendered (the ref finds the link); empty until pending, so the label doesn't move on a fast tap.
  return (
    <span ref={ref} aria-hidden="true" className={pending ? "inline-flex" : "hidden"}>
      {pending ? <SpeedLines animated className={loaderClass(variant)} /> : null}
    </span>
  );
}

/** Submit button that shows the speed-lines loader while its form is pending. */
export function SubmitButton({
  children,
  variant = "primary",
  block = true,
  className = "",
  disabled,
  ...props
}: Omit<ComponentProps<"button">, "type"> & { children: ReactNode; variant?: Variant; block?: boolean }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending || disabled}
      aria-busy={pending}
      className={`${buttonClass(variant, block)} ${className}`}
      {...props}
    >
      {pending ? <SpeedLines animated className={loaderClass(variant)} /> : null}
      <span>{children}</span>
    </button>
  );
}
