import type { Metadata, Viewport } from "next";
import { NextIntlClientProvider } from "next-intl";
import { getTranslations } from "next-intl/server";
import { connection } from "next/server";
import type { ReactNode } from "react";
import { Curtain } from "@/components/brand/curtain";
import { BuildWatcher } from "@/components/pwa/build-watcher";
import { ServiceWorkerRegistration } from "@/components/pwa/sw-registration";
import { buildId } from "@/server/system/build-id";
import { archivo } from "./fonts";
import "./globals.css";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("common");
  return {
    metadataBase: new URL(process.env.APP_URL ?? "http://localhost:3000"),
    title: { default: t("appName"), template: `%s · ${t("appName")}` },
    description: t("tagline"),
    applicationName: t("appName"),
    appleWebApp: { capable: true, title: "JKN", statusBarStyle: "black-translucent" },
    formatDetection: { telephone: false },
    icons: {
      icon: [{ url: "/favicon.ico" }, { url: "/icons/favicon-32.png", sizes: "32x32", type: "image/png" }],
      apple: [{ url: "/icons/apple-touch-icon-180.png", sizes: "180x180" }],
    },
    openGraph: { images: ["/icons/og-image-1200x630.png"] },
    robots: { index: false, follow: false },
    // The build this page came from (BuildWatcher, e2e): compared with /api/health/build after an update.
    other: { "jkn-build": buildId() },
  };
}

export const viewport: Viewport = {
  themeColor: "#0A0A0B",
  colorScheme: "dark",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Every page renders per request: Next.js applies the CSP nonce from
  // src/proxy.ts only to dynamically rendered pages.
  await connection();
  return (
    <html lang="pl" className={archivo.variable} suppressHydrationWarning>
      <body className="min-h-dvh bg-bg text-ink antialiased">
        <NextIntlClientProvider>
          {children}
          <Curtain />
          <ServiceWorkerRegistration />
          <BuildWatcher build={buildId()} />
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
