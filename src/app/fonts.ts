import localFont from "next/font/local";

/**
 * Archivo variable (SIL OFL, see ./OFL-licencja.txt), self-hosted: no external
 * font requests, for privacy and offline use (spec §13).
 * Axes: wght 100–900, wdth 62–125.
 */
export const archivo = localFont({
  src: [
    { path: "./fonts/archivo-variable.woff2", style: "normal", weight: "100 900" },
    { path: "./fonts/archivo-italic-variable.woff2", style: "italic", weight: "100 900" },
  ],
  variable: "--font-archivo",
  display: "swap",
  declarations: [{ prop: "font-stretch", value: "62% 125%" }],
  fallback: ["Helvetica Neue", "Arial", "sans-serif"],
});
