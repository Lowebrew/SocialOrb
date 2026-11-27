// Next.js runs register() once on server startup. We validate configuration and
// (in the Node runtime) start the in-process scheduler poller. In production, run
// the dedicated worker (`npm run worker`) instead and set SO_DISABLE_INLINE_WORKER=1.

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { assertConfig } = await import("@/lib/config");
    assertConfig();
    // ST_DISABLE_INLINE_WORKER is the pre-rename (SocialTroll) name, still honoured.
    const inlineDisabled = process.env.SO_DISABLE_INLINE_WORKER === "1" || process.env.ST_DISABLE_INLINE_WORKER === "1";
    if (!inlineDisabled) {
      const { startScheduler } = await import("@/lib/core/scheduler");
      startScheduler();
    }
  }
}
