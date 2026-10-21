export type TemplateVars = Record<string, string | number | null | undefined>;

const PLACEHOLDER = /\{([\p{L}_]+)\}/gu;

/**
 * Replace {placeholder} tokens. Missing values render as an empty string.
 * An optional segment "[[ Godziny: {godziny}.]]" is kept only when every
 * placeholder inside it has a value — so unknown ([BRAK]) facts such as
 * opening hours never leave a dangling "Godziny: ." in a message.
 * Shared by the server and the live SMS preview in the browser.
 */
export function fillPlaceholders(body: string, vars: TemplateVars): string {
  const withSegments = body.replace(/\[\[([\s\S]*?)\]\]/g, (_whole, inner: string) => {
    const names = [...inner.matchAll(PLACEHOLDER)].map((m) => m[1]);
    const allPresent = names.every((n) => vars[n] != null && String(vars[n]).trim() !== "");
    return allPresent ? inner : "";
  });
  return withSegments.replace(PLACEHOLDER, (whole, name: string) => {
    if (!(name in vars)) return whole;
    const v = vars[name];
    return v == null ? "" : String(v);
  });
}
