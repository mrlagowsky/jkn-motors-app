/**
 * Runs once when the web server starts (Node.js runtime only). It logs what a
 * live install still gets wrong (configProblems) and whether SESSION_SECRET
 * matches the database, without stopping the server: Stan systemu shows the
 * same in Polish. Under `npm run serve` it also stops gracefully when the
 * supervisor asks (Windows can't deliver SIGTERM) or is gone.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NEXT_PHASE !== "phase-production-build") {
    if (process.env.JKN_SUPERVISOR === "1" && process.send) {
      // Next.js shuts down cleanly on SIGTERM; emitting it runs that same path.
      process.on("message", (msg) => {
        if (msg === "jkn:shutdown") process.emit("SIGTERM", "SIGTERM");
      });
      process.on("disconnect", () => process.emit("SIGTERM", "SIGTERM"));
    }

    let configOk = true;
    try {
      const { configProblems, env } = await import("./server/env");
      const { storageRoot } = await import("./server/media/storage");
      const e = env();
      console.log(`[web] app ${e.APP_URL}, storage ${storageRoot()}, NODE_ENV=${e.NODE_ENV}${e.DEMO_MODE === "on" ? ", demo" : ""}`);
      for (const p of configProblems()) (p.level === "error" ? console.error : console.warn)(`[web] configuration ${p.level}: ${p.detail}`);
    } catch (err) {
      // Invalid .env: every request will fail the same way; say so once, up front.
      console.error("[web] configuration error:", err instanceof Error ? err.message : err);
      configOk = false;
    }

    // Needs the database, which may still be starting: don't hold up the server.
    if (configOk) {
      void import("./server/system/keycheck")
        .then(({ checkKey }) => checkKey())
        .then((key) => {
          if (key === "mismatch") console.error("[web] SESSION_SECRET does not match this database: codes, links and media URLs made before won't verify. Restore the original SESSION_SECRET.");
          else if (key === "missing") console.warn("[web] SESSION_SECRET check not recorded yet: run npm run db:migrate.");
        })
        .catch((err: unknown) => console.error("[web] SESSION_SECRET check failed:", err instanceof Error ? err.message : err));
    }
  }
}
