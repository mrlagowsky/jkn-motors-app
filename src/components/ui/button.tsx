"use client";

import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { SpeedLines } from "@/components/brand/speed-lines";
import { buttonClass, type ButtonVariant as Variant } from "./button-styles";

export function Button({
  variant = "primary",
  block = false,
  className = "",
  ...props
}: ComponentProps<"button"> & { variant?: Variant; block?: boolean }) {
  return <button className={`${buttonClass(variant, block)} ${className}`} {...props} />;
}

export function ButtonLink({
  variant = "primary",
  block = false,
  className = "",
  ...props
}: ComponentProps<typeof Link> & { variant?: Variant; block?: boolean }) {
  return <Link className={`${buttonClass(variant, block)} ${className}`} {...props} />;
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
      {pending ? <SpeedLines animated /> : null}
      <span>{children}</span>
    </button>
  );
}
