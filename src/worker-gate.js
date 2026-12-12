// The worker reply loop is a second, independent way for answers to arrive (it polls
// the Cloudflare worker's queue). It is off by default in deployments where the ntfy
// transport carries answers, and it must be switchable from the environment rather
// than by editing code: an operator turns it back on with WORKER_REPLY_LOOP=on.
export function shouldStartWorkerReplyLoop(config) {
  if (!config) return false;
  if (config.workerReplyLoopEnabled === false) return false;
  return Boolean(config.workerUrl && config.workerToken);
}
