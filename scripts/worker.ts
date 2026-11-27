// Standalone worker process (production shape). Each tick publishes due scheduled
// posts, retries failed targets whose backoff elapsed, and runs background inbox +
// metrics sync. Maps to BullMQ workers when Redis is introduced.
//
//   npm run worker
//
// Run this alongside `npm start` and set ST_DISABLE_INLINE_WORKER=1 on the web app so
// the scheduler doesn't run in both places (running both is safe — work is claimed
// atomically — just redundant).

import { runSchedulerTick } from "../src/lib/core/scheduler";

const INTERVAL = Number(process.env.WORKER_INTERVAL_MS ?? 15000);
let running = false;

async function tick() {
  if (running) return; // never overlap a slow tick (e.g. a video upload)
  running = true;
  try {
    await runSchedulerTick();
  } catch (err) {
    console.error("[worker] tick error", err);
  } finally {
    running = false;
  }
}

console.log(`[worker] started; polling every ${INTERVAL}ms`);
tick();
setInterval(tick, INTERVAL);
