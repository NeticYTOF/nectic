import { publishPing } from './ntfy.js';
import { publishWorkerPing } from './worker-publish.js';

// Picks the function that actually publishes a ping. The config value alone is not
// enough: relay.js defaults its publish function to the ntfy path, so unless the
// worker transport is injected here, PING_TRANSPORT=worker keeps posting Slack text
// to ntfy and never fills the worker queue.
export function selectPublish(config) {
  if (!config || config.pingTransport !== 'worker') return publishPing;

  if (!config.workerUrl || !config.workerToken) {
    throw new Error('PING_TRANSPORT=worker requires WORKER_URL and WORKER_TOKEN');
  }

  return publishWorkerPing;
}
