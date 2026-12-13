import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { createRelay } from '../src/relay.js';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'nectic-relay-'));
  const db = openDb(join(dir, 'nectic.db'));
  const clock = { t: 1000 };
  const published = [];
  const posted = [];
  const updated = [];
  let ackSeq = 0;
  const config = {
    ownerUserId: 'U_OWNER',
    workspace: 'W1',
    relaySharedSecret: 's3cr3t',
    relayExpectedFrom: 'receiver@example.com',
    ntfyUrl: 'https://ntfy.sh',
    ntfyTopic: 'topic'
  };
  const relay = createRelay({
    db,
    config,
    client: { chat: {
      postMessage: async (message) => { posted.push(message); return { ok: true, ts: 'ack-' + (++ackSeq) }; },
      update: async (message) => { updated.push(message); return { ok: true }; }
    } },
    rateLimiter: { allowPublish: () => true },
    publish: async ({ payload }) => { published.push(payload); return { latencyMs: 287 }; },
    now: () => clock.t
  });
  return { db, relay, config, published, posted, updated, clock, close: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

const event = { user: 'U_OWNER', channel: 'C1', ts: '1.1', text: 'exact message\nsecond line' };

test('escalation stores request ids and publishes exact text', async () => {
  const s = setup();
  try {
    const result = await s.relay.publishEscalation({ event, context: { threadTs: '1.1' } });
    assert.equal(result.kind, 'escalation');
    assert.equal(s.published.length, 1);
    assert.deepEqual(s.published[0], {
      request_id: result.requestId,
      channel_id: 'C1',
      thread_ts: '1.1',
      requester: 'U_OWNER',
      text: 'exact message\nsecond line'
    });
    const stored = s.db.getPingRequest(result.requestId);
    assert.equal(stored.channel_id, 'C1');
    assert.equal(stored.thread_ts, '1.1');
    assert.equal(stored.message_ts, '1.1');
  } finally { s.close(); }
});

test('matching reply is posted verbatim with measured latency', async () => {
  const s = setup();
  try {
    const ping = await s.relay.publishEscalation({ event, context: { threadTs: '1.1' } });
    s.clock.t = 1287;
    const result = await s.relay.postReply({
      requestId: ping.requestId,
      text: '  reply *verbatim* :goog:  ',
      secret: 's3cr3t',
      from: 'receiver@example.com'
    });
    assert.equal(result.kind, 'reply');
    assert.equal(result.latencyMs, 287);
    assert.deepEqual(s.posted, [{ channel: 'C1', thread_ts: '1.1', text: 'on it - thinking it through...' }]);
    assert.deepEqual(s.updated, [{ channel: 'C1', ts: 'ack-1', text: '  reply *verbatim* :goog:  ' }]);
    assert.equal(s.db.getPingRequest(ping.requestId).status, 'delivered');
  } finally { s.close(); }
});

test('wrong secret, wrong sender, unknown id, duplicate and stale replies are dropped', async () => {
  const s = setup();
  try {
    const ping = await s.relay.publishEscalation({ event, context: { threadTs: '1.1' } });
    const base = { requestId: ping.requestId, text: 'reply', secret: 's3cr3t', from: 'receiver@example.com' };

    assert.equal((await s.relay.postReply({ ...base, secret: 'wrong' })).reason, 'auth');
    assert.equal((await s.relay.postReply({ ...base, from: 'someone@example.com' })).reason, 'from');
    assert.equal((await s.relay.postReply({ ...base, requestId: 'nope' })).reason, 'request');
    assert.equal((await s.relay.postReply({ ...base, isAckPresent: async () => false })).reason, 'stale');
    assert.equal(s.updated.length, 0);

    assert.equal((await s.relay.postReply({ ...base, messageId: 'm1' })).kind, 'reply');
    const second = await s.relay.publishEscalation({ event: { ...event, ts: '2.2' }, context: { threadTs: '2.2' } });
    assert.equal((await s.relay.postReply({ ...base, requestId: second.requestId, messageId: 'm1' })).reason, 'duplicate');
    assert.equal(s.updated.length, 1);
  } finally { s.close(); }
});

test('one message per request: the acknowledgement is edited into the reply', async () => {
  const s = setup();
  try {
    const ping = await s.relay.publishEscalation({ event, context: { threadTs: '1.1' } });
    assert.equal(ping.ackTs, 'ack-1');
    assert.equal(s.posted.length, 1);
    assert.equal(s.db.getPingRequest(ping.requestId).ack_ts, 'ack-1');
    const reply = await s.relay.postReply({
      requestId: ping.requestId, text: 'the answer', secret: 's3cr3t', from: 'receiver@example.com'
    });
    assert.equal(reply.edited, true);
    assert.equal(s.posted.length, 1);
    assert.deepEqual(s.updated, [{ channel: 'C1', ts: 'ack-1', text: 'the answer' }]);
  } finally { s.close(); }
});

test('nothing expires a request: an aged plain request gets a still-running line once per interval and stays open', async () => {
  const s = setup();
  try {
    const ping = await s.relay.publishEscalation({ event, context: { threadTs: '1.1' } });
    s.config.noticeIntervalMs = 300000;
    await s.relay.expireStale();
    assert.equal(s.updated.length, 0);
    s.clock.t += 300001;
    await s.relay.expireStale();
    assert.equal(s.updated.length, 1);
    assert.equal(s.updated[0].ts, 'ack-1');
    assert.match(s.updated[0].text, /still working/);
    assert.equal(s.db.getPingRequest(ping.requestId).status, 'open');
    assert.equal(s.db.getPingRequest(ping.requestId).last_notice_at, s.clock.t);
    // Not on a loop: a sweep inside the interval posts nothing.
    s.clock.t += 1000;
    await s.relay.expireStale();
    assert.equal(s.updated.length, 1);
    // Days later the request is still open and the answer edits the bubble in place.
    s.clock.t += 3 * 86400000;
    await s.relay.expireStale();
    assert.equal(s.db.getPingRequest(ping.requestId).status, 'open');
    const reply = await s.relay.postReply({ requestId: ping.requestId, text: 'late but real', secret: 's3cr3t', from: 'receiver@example.com' });
    assert.equal(reply.kind, 'reply');
    assert.deepEqual(s.updated.at(-1), { channel: 'C1', ts: 'ack-1', text: 'late but real' });
    assert.equal(s.db.getPingRequest(ping.requestId).status, 'delivered');
  } finally { s.close(); }
});

test('a multi-part reply edits the ack with part one and posts the rest in order', async () => {
  const s = setup();
  try {
    const ping = await s.relay.publishEscalation({ event, context: { threadTs: '1.1' } });
    const result = await s.relay.postReply({
      requestId: ping.requestId,
      secret: 's3cr3t',
      from: 'receiver@example.com',
      parts: ['first part', 'second part', 'third part']
    });
    assert.equal(result.kind, 'reply');
    assert.equal(result.parts, 3);
    assert.deepEqual(s.updated, [{ channel: 'C1', ts: 'ack-1', text: 'first part' }]);
    assert.deepEqual(s.posted.slice(1), [
      { channel: 'C1', thread_ts: '1.1', text: 'second part' },
      { channel: 'C1', thread_ts: '1.1', text: 'third part' }
    ]);
  } finally { s.close(); }
});

test('notices are capped: three still-running lines, then one closing line, then silence; the request stays open and can still be answered', async () => {
  const s = setup();
  try {
    const ping = await s.relay.publishEscalation({ event, context: { threadTs: '1.1' } });
    s.config.noticeIntervalMs = 300000;
    for (let i = 0; i < 8; i += 1) { s.clock.t += 300001; await s.relay.expireStale(); }
    assert.equal(s.updated.length, 4);
    assert.match(s.updated[0].text, /still working/);
    assert.match(s.updated[3].text, /still here/);
    assert.equal(s.db.getPingRequest(ping.requestId).status, 'open');
    s.clock.t += 5 * 86400000;
    await s.relay.expireStale();
    assert.equal(s.updated.length, 4);
    const reply = await s.relay.postReply({ requestId: ping.requestId, text: 'late but real', secret: 's3cr3t', from: 'receiver@example.com' });
    assert.equal(reply.kind, 'reply');
    assert.equal(s.updated.at(-1).text, 'late but real');
  } finally { s.close(); }
});

test('notices are capped by age too: a first notice past the window is the closing line', async () => {
  const s = setup();
  try {
    await s.relay.publishEscalation({ event, context: { threadTs: '1.1' } });
    s.config.noticeIntervalMs = 300000;
    s.clock.t += 4 * 3600000;
    await s.relay.expireStale();
    assert.match(s.updated[0].text, /still here/);
    s.clock.t += 3600000;
    await s.relay.expireStale();
    assert.equal(s.updated.length, 1);
  } finally { s.close(); }
});
