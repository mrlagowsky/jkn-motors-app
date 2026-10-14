import type { MetadataRoute } from "next";

/** PWA manifest (spec §13): name "JKN Motors", short name "JKN", #0A0A0B, standalone, brand icons. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "JKN Motors",
    short_name: "JKN",
    description: "Advanced Automotive Center — historia serwisowa, zdjęcia z prac i przypomnienia.",
    lang: "pl-PL",
    dir: "ltr",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#0A0A0B",
    theme_color: "#0A0A0B",
    categories: ["auto", "business", "lifestyle"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
