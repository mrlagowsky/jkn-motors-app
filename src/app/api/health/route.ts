import { healthCheck } from "@/server/system/status";

/**
 * For an uptime monitor (no sign-in, no personal data): 200 {"status":"ok"}
 * when the database answers, the worker is alive, messages leave on time, the
 * job queue starts and the last backup is good; otherwise 503 with the codes
 * of what is wrong (src/server/system/status.ts healthCheck).
 */
export const dynamic = "force-dynamic";

export async function GET() {
  let result: Awaited<ReturnType<typeof healthCheck>>;
  try {
    result = await healthCheck();
  } catch (err) {
    console.error("[health] check failed", err);
    result = { ok: false, problems: ["database"], checks: {} };
  }
  return Response.json(
    { status: result.ok ? "ok" : "error", problems: result.problems, ...result.checks },
    { status: result.ok ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
