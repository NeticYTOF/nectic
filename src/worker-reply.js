import { createWaitLoop } from '../consumer/wait-loop.mjs';
import { log } from './log.js';

export function startWorkerReplyLoop({ config, relay, isThreadCurrent, fetchImpl = fetch }) {
  if (!config.workerUrl || !config.workerToken) return null;

  const loop = createWaitLoop({
    url: config.workerUrl,
    token: config.workerToken,
    topic: 'bot',
    holdMs: 90000,
    overlapMs: 20000,
    fetchImpl,
    onItem: async (item) => {
      const result = await relay.postReply({
        requestId: item.request_id,
        text: item.text,
        secret: config.relaySharedSecret,
        from: config.relayExpectedFrom,
        isThreadCurrent
      });
      log('worker_reply', {
        request_id: item.request_id,
        kind: result.kind,
        reason: result.reason || '',
        edited: Boolean(result.edited)
      });
    },
    log: (event, fields) => log(event, fields)
  });

  loop.start();
  log('worker_reply_loop_started', { topic: 'bot' });
  return loop;
}
