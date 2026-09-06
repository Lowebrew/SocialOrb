// Standalone worker process (production shape). Polls for due scheduled posts and
// publishes them. Maps to BullMQ workers when Redis is introduced.
//
//   npm run worker
//
// Run this alongside `npm start` and set ST_DISABLE_INLINE_WORKER=1 on the web app so
// the scheduler doesn't run in both places.

import { runDueScheduledPosts } from "../src/lib/core/scheduler";

const INTERVAL = Number(process.env.WORKER_INTERVAL_MS ?? 15000);

async function tick() {
  const ids = await runDueScheduledPosts();
  if (ids.length) console.log(`[worker] published ${ids.length} scheduled post(s): ${ids.join(", ")}`);
}

console.log(`[worker] started; polling every ${INTERVAL}ms`);
tick();
setInterval(tick, INTERVAL);
