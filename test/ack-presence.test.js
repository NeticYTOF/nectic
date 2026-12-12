import test from 'node:test';
import assert from 'node:assert/strict';
import { createAckPresence } from '../src/thread.js';
import { createRelay } from '../src/relay.js';

function clientReturning(messages) {
  return {
    conversations: {
      replies: async () => ({ messages })
    }
  };
}

test('a second message after the acknowledgement does not make the acknowledgement stale', async () => {
  const isAckPresent = createAckPresence({
    client: clientReturning([
      { ts: '1.0', text: 'mention' },
      { ts: '1.1', text: 'on it - thinking it through...' },
      { ts: '1.2', text: 'any update?' }
    ])
  });
  assert.equal(await isAckPresent({ channelId: 'C1', threadTs: '1.0', messageTs: '1.1' }), true);
});

test('an acknowledgement that is gone from the thread is not present', async () => {
  const isAckPresent = createAckPresence({
    client: clientReturning([
      { ts: '1.0', text: 'mention' },
      { ts: '1.2', text: 'any update?' }
    ])
  });
  assert.equal(await isAckPresent({ channelId: 'C1', threadTs: '1.0', messageTs: '1.1' }), false);
});

test('no acknowledgement ts means nothing to edit', async () => {
  const isAckPresent = createAckPresence({ client: clientReturning([{ ts: '1.0' }]) });
  assert.equal(await isAckPresent({ channelId: 'C1', threadTs: '1.0', messageTs: '' }), false);
});

function relayWith(isAckPresent) {
  const rows = new Map();
  const updates = [];
  const relay = createRelay({
    db: {
      createPingRequest: (row) => rows.set(row.requestId, { ...row, status: 'open', ack_ts: '1.1' }),
      markPingPublished: () => {},
      markAckPosted: () => {},
      getPingRequest: (id) => rows.get(id),
      getStaleOpenPings: () => [],
      markPingDelivered: () => {},
      markPingExpired: () => {},
      markMailSeen: () => true,
      getThreads: () => []
    },
    config: { relaySharedSecret: 's', relayExpectedFrom: '', ackTimeoutMs: 1000 },
    client: {
      chat: {
        update: async (args) => {
          updates.push(args);
        },
        postMessage: async () => ({ ts: '1.1' })
      }
    },
    rateLimiter: { allowPublish: () => true },
    publish: async () => ({ latencyMs: 1 })
  });
  rows.set('req-1', {
    request_id: 'req-1',
    channel_id: 'C1',
    thread_ts: '1.0',
    message_ts: '1.0',
    ack_ts: '1.1',
    status: 'open',
    sent_at: 0
  });
  return { relay, updates, isAckPresent };
}

test('the reply is posted even when someone has spoken since the acknowledgement', async () => {
  const { relay, updates, isAckPresent } = relayWith(async () => true);
  const result = await relay.postReply({ requestId: 'req-1', text: 'the answer', secret: 's', isAckPresent });
  assert.equal(result.kind, 'reply');
  assert.equal(result.edited, true);
  assert.equal(updates[0].ts, '1.1');
  assert.equal(updates[0].text, 'the answer');
});

test('a reply is still dropped when the acknowledgement is gone', async () => {
  const { relay, updates, isAckPresent } = relayWith(async () => false);
  const result = await relay.postReply({ requestId: 'req-1', text: 'the answer', secret: 's', isAckPresent });
  assert.equal(result.kind, 'dropped');
  assert.equal(result.reason, 'stale');
  assert.equal(updates.length, 0);
});
