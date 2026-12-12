import test from 'node:test';
import assert from 'node:assert/strict';
import { startWorkerReplyLoop } from '../src/worker-reply.js';

function stubFetch(items) {
  let index = 0;
  return async () => {
    const item = items[index];
    index += 1;
    if (!item) return { status: 204 };
    return { status: 200, json: async () => ({ ok: true, item }) };
  };
}

test('the bot loop hands each reply to postReply so the acknowledgement is edited', async () => {
  const seen = [];
  const relay = {
    postReply: async (args) => {
      seen.push(args);
      return { kind: 'reply', edited: true };
    }
  };
  const config = { workerUrl: 'https://relay.example', workerToken: 'tok', relaySharedSecret: 's', relayExpectedFrom: '' };
  const loop = startWorkerReplyLoop({
    config,
    relay,
    isThreadCurrent: async () => true,
    fetchImpl: stubFetch([{ request_id: 'r1', text: 'the answer' }])
  });
  await new Promise((resolve) => setTimeout(resolve, 120));
  loop.stop();
  assert.equal(seen.length >= 1, true);
  assert.equal(seen[0].requestId, 'r1');
  assert.equal(seen[0].text, 'the answer');
  assert.equal(seen[0].secret, 's');
});

test('no loop starts without the worker settings', () => {
  assert.equal(startWorkerReplyLoop({ config: { workerUrl: '', workerToken: '' }, relay: {}, isThreadCurrent: async () => true }), null);
});
