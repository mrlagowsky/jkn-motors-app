/* eslint-disable @next/next/no-img-element -- brand SVGs are served as-is; never altered (spec §3.3) */

/**
 * Official logo files from public/brand/logo (copied unmodified from the brand
 * package). Rules: never change proportions or colours, no shadows or
 * outlines; below 120 px use the "bez hasła" variant; sygnet min. 48 px.
 */
const VARIANTS = {
  full: { src: "/brand/logo/jkn-logo-pelne-biale.svg", ratio: 975 / 360, min: 120 },
  fullDark: { src: "/brand/logo/jkn-logo-pelne-czarne.svg", ratio: 975 / 360, min: 120 },
  compact: { src: "/brand/logo/jkn-logo-bez-hasla-biale.svg", ratio: 975 / 297, min: 96 },
  mark: { src: "/brand/logo/jkn-sygnet-biale.svg", ratio: 975 / 210, min: 48 },
} as const;

export function Logo({
  variant = "full",
  width,
  className = "",
  alt = "JKN Motors",
}: {
  variant?: keyof typeof VARIANTS;
  width: number;
  className?: string;
  alt?: string;
}) {
  const v = VARIANTS[variant];
  const w = Math.max(width, v.min);
  return (
    <img
      src={v.src}
      width={w}
      height={Math.round(w / v.ratio)}
      alt={alt}
      className={`block h-auto select-none ${className}`}
      draggable={false}
    />
  );
}
