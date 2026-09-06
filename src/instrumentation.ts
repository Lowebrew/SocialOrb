// Next.js runs register() once on server startup. We use it to start the in-process
// scheduler poller in the Node runtime (prototype convenience). In production, run the
// dedicated worker (`npm run worker`) instead and leave this to no-op.

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.ST_DISABLE_INLINE_WORKER !== "1") {
    const { startScheduler } = await import("@/lib/core/scheduler");
    startScheduler();
  }
}
