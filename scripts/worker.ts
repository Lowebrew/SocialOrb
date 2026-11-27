// Standalone worker process (production shape). Each tick publishes due scheduled
// posts, retries failed targets whose backoff elapsed, and runs background inbox +
// metrics sync. Maps to BullMQ workers when Redis is introduced.
//
//   npm run worker
//
// Run this alongside `npm start` and set SO_DISABLE_INLINE_WORKER=1 on the web app so
// the scheduler doesn't run in both places (running both is safe — work is claimed
// atomically — just redundant).

import { runSchedulerTick } from "../src/lib/core/scheduler";
import { startTwitchChat } from "../src/lib/core/twitch-chat";
import { logger } from "../src/lib/log";

const log = logger("worker");

const INTERVAL = Number(process.env.WORKER_INTERVAL_MS ?? 15000);
let running = false;

async function tick() {
  if (running) return; // never overlap a slow tick (e.g. a video upload)
  running = true;
  try {
    await runSchedulerTick();
  } catch (err) {
    log.error("tick error", { err });
  } finally {
    running = false;
  }
}

log.info("started", { intervalMs: INTERVAL });
startTwitchChat(); // real-time Twitch chat → inbox (no-op unless Twitch is configured)
tick();
setInterval(tick, INTERVAL);
