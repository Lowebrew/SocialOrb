// Next.js runs register() once on server startup. We validate configuration and
// (in the Node runtime) start the in-process scheduler poller. In production, run
// the dedicated worker (`npm run worker`) instead and set ST_DISABLE_INLINE_WORKER=1.

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { assertConfig } = await import("@/lib/config");
    assertConfig();
    if (process.env.ST_DISABLE_INLINE_WORKER !== "1") {
      const { startScheduler } = await import("@/lib/core/scheduler");
      startScheduler();
    }
  }
}
