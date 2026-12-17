import { createCloudApp } from './app.js';
import type { CloudEnv } from './types.js';
import {
  pruneOldCloudRecords,
  runOfflineWatchdog,
  runProactiveInsightAlerts,
} from './watchdog.js';

const app = createCloudApp();

export default {
  fetch(request: Request, env: CloudEnv, ctx: ExecutionContext): Promise<Response> | Response {
    return app.fetch(request, env, ctx);
  },

  async scheduled(
    _controller: ScheduledController,
    env: CloudEnv,
    ctx: ExecutionContext
  ): Promise<void> {
    const nowSec = Math.floor(Date.now() / 1000);
    const mins = new Date(nowSec * 1000).getUTCMinutes();
    const tasks: Array<Promise<unknown>> = [runOfflineWatchdog(env, nowSec)];
    if (mins % 5 === 0) {
      tasks.push(runProactiveInsightAlerts(env, nowSec));
    }
    if (mins === 0) {
      tasks.push(pruneOldCloudRecords(env, nowSec));
    }
    ctx.waitUntil(Promise.allSettled(tasks));
  },
};
