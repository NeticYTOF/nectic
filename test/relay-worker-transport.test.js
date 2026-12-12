import test from 'node:test';
import assert from 'node:assert/strict';
import { createRelay } from '../src/relay.js';

function fakeDb() {
  const rows = new Map();
  return {
    createPingRequest: (row) => rows.set(row.requestId, { ...row, status: 'open', ack_ts: '' }),
    markPingPublished: () => {},
    markAckPosted: (id, ts) => {
      const row = rows.get(id);
      if (row) row.ack_ts = ts;
    },
    getPingRequest: (id) => rows.get(id),
    getStaleOpenPings: () => [],
    markPingDelivered: () => {},
    markPingExpired: () => {},
    markMailSeen: () => true,
    getThreads: () => []
  };
}

test('worker transport posts the acknowledgement first and publishes its ts', async () => {
  const order = [];
  const relay = createRelay({
    db: fakeDb(),
    config: { pingTransport: 'worker', ackText: 'thinking it through', ackTimeoutMs: 1000 },
    client: { chat: { postMessage: async () => { order.push('ack'); return { ts: 'ack-1' }; } } },
    rateLimiter: { allowPublish: () => true },
    publish: async ({ payload }) => {
      order.push('publish');
      assert.equal(payload.ack_ts, 'ack-1');
      return { latencyMs: 1 };
    }
  });

  const result = await relay.publishEscalation({
    event: { channel: 'C1', ts: '1.1', user: 'U1', text: 'hi' },
    context: { threadTs: '1.1' }
  });

  assert.deepEqual(order, ['ack', 'publish']);
  assert.equal(result.ackTs, 'ack-1');
});

test('ntfy transport posts the acknowledgement before publishing', async () => {
  const order = [];
  const relay = createRelay({
    db: fakeDb(),
    config: { pingTransport: 'ntfy', ackText: 'thinking it through', ackTimeoutMs: 1000 },
    client: { chat: { postMessage: async () => { order.push('ack'); return { ts: 'ack-2' }; } } },
    rateLimiter: { allowPublish: () => true },
    publish: async () => {
      order.push('publish');
      return { latencyMs: 1 };
    }
  });

  const result = await relay.publishEscalation({
    event: { channel: 'C1', ts: '1.1', user: 'U1', text: 'hi' },
    context: { threadTs: '1.1' }
  });

  assert.deepEqual(order, ['ack', 'publish']);
  assert.equal(result.ackTs, 'ack-2');
});
