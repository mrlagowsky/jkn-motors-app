/** Button classes, usable from server and client components alike. */
export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

const base =
  "inline-flex min-h-touch items-center justify-center gap-2 rounded-full px-6 font-bold transition-[color,background-color,border-color,transform] duration-150 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100 focus-visible:outline-2";
const variants: Record<ButtonVariant, string> = {
  primary: "bg-red text-on-red hover:bg-red2",
  secondary: "border border-line bg-bg2 text-ink hover:border-muted",
  ghost: "text-ink underline-offset-4 hover:underline",
  danger: "border border-danger text-danger hover:bg-danger hover:text-on-red",
};

export function buttonClass(variant: ButtonVariant = "primary", block = false) {
  return `${base} ${variants[variant]} ${block ? "w-full" : ""}`;
}
