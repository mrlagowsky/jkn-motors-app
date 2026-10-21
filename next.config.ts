import path from "node:path";
import type { NextConfig } from "next";

/**
 * next-intl's request config, wired without `next-intl/plugin`.
 *
 * The plugin's only effect for this app is this alias (we use none of its
 * experimental message-extraction features), but importing it loads
 * `@swc/core`, whose runtime-extracted native addon is blocked by Windows
 * Smart App Control on the dev machine ("Zasady kontroli aplikacji
 * zablokowały ten plik"). See docs/assumptions.md (A-14).
 */
const I18N_REQUEST_CONFIG = "./src/i18n/request.ts";

const nextConfig: NextConfig = {
  // Cache Components is deliberately off: every screen is per-user, and the
  // spec requires a strict nonce-based CSP, which is incompatible with a
  // prerendered static shell. See docs/assumptions.md (A-01).
  cacheComponents: false,
  // End-to-end tests run a second dev server next to `npm run dev`; it needs its own build dir.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  poweredByHeader: false,
  typedRoutes: true,
  serverExternalPackages: ["@node-rs/argon2", "pg-boss", "sharp", "web-push", "@tus/server", "@tus/file-store"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
    // Turbopack aliases must be relative (as next-intl's plugin sets them).
    resolveAlias: { "next-intl/config": I18N_REQUEST_CONFIG },
  },
  // Fallback for `--webpack` builds; webpack aliases must be absolute.
  webpack(config: { resolve?: { alias?: Record<string, string> }; context?: string }) {
    config.resolve ??= {};
    config.resolve.alias ??= {};
    config.resolve.alias["next-intl/config"] = path.resolve(config.context ?? process.cwd(), I18N_REQUEST_CONFIG);
    return config;
  },
  async headers() {
    return [
      {
        source: "/sw.js",
        headers: [
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
    ];
  },
};

export default nextConfig;
