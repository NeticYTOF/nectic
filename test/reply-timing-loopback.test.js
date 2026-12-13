import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { WebClient } from '@slack/web-api';
import { openDb } from '../src/db.js';
import { createRelay } from '../src/relay.js';
import { createReplyServer } from '../src/reply-http.js';
import { traceSlackFetch } from '../src/reply-timing.js';
import { createAckPresence } from '../src/thread.js';

for (const lazy of [false, true]) {
  test(`loopback observes request stages without changing origin, lazy history=${lazy}`, async (t) => {
    const calls = [];
    const stages = [];
    const remote = createServer(async (req, res) => {
      let body = '';
      for await (const part of req) body += part;
      const form = new URLSearchParams(body);
      calls.push([req.url, Object.fromEntries(form)]);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(req.url.endsWith('conversations.replies')
        ? { ok: true, messages: [{ ts: '2.2' }] } : { ok: true, ts: '2.2' }));
    }).listen(0, '127.0.0.1');
    t.after(() => remote.close());
    await once(remote, 'listening');
    const client = new WebClient('fixture-token', { slackApiUrl: `http://127.0.0.1:${remote.address().port}/api/`,
      fetch: traceSlackFetch(), retryConfig: { retries: 0 } });
    const config = { workspace: 'test', ownerUserId: 'UOWNER', relaySharedSecret: 'fixture-secret',
      lazyReplyHistory: lazy, replyTimingEnabled: true };
    const db = openDb(':memory:');
    t.after(() => db.close());
    const relay = createRelay({ db, config, client, rateLimiter: { allowPublish: () => true },
      publish: async () => ({ latencyMs: 1 }) });
    const server = createReplyServer({ port: 0, relay, config, isAckPresent: createAckPresence({ client, targeted: lazy }),
      timingEmit: (_event, value) => stages.push(value) });
    t.after(() => server.close());
    await once(server, 'listening');
    const send = async (channel, user, sequence) => {
      const request = await relay.publishEscalation({ event: { user, channel, ts: '1.1', text: 'fixture question' },
        context: { threadTs: '1.1' } });
      const result = await fetch(`http://127.0.0.1:${server.address().port}/reply`, { method: 'POST',
        headers: { 'x-nectic-secret': 'fixture-secret' }, body: JSON.stringify({ request_id: request.requestId,
          text: 'private fixture reply', ...(sequence ? { sequence: 0, final: true } : {}) }) });
      assert.equal((await result.json()).kind, 'reply');
      return stages.filter(stage => stage.request_id === request.requestId).map(stage => stage.stage);
    };
    const owner = await send('DOWNER', 'UOWNER', true);
    const publicReply = await send('CPUBLIC', 'UOWNER', false);
    const reads = calls.filter(([name]) => name.endsWith('conversations.replies'));
    assert.equal(reads.length, lazy ? 1 : 2);
    assert.deepEqual(reads.at(-1)[1], lazy ? { channel: 'CPUBLIC', ts: '1.1', oldest: '2.2', latest: '2.2',
      inclusive: 'true', limit: '5' } : { channel: 'CPUBLIC', ts: '1.1', limit: '200' });
    assert.equal(owner.includes(lazy ? 'slack_thread_history_skipped' : 'slack_thread_history_start'), true);
    assert.ok(owner.indexOf('db_sequence_claim_end') < owner.indexOf('slack_write_update_start'));
    assert.ok(owner.indexOf('slack_write_update_end') < owner.indexOf('db_sequence_commit_end'));
    assert.ok(publicReply.indexOf('slack_thread_history_end') < publicReply.indexOf('slack_write_update_start'));
    assert.ok(stages.some(stage => stage.stage === 'slack_http_headers' && stage.attempt === 1 && stage.status === 200));
    for (const privateValue of ['private fixture reply', 'fixture-secret', 'fixture-token', 'CPUBLIC']) {
      assert.equal(JSON.stringify(stages).includes(privateValue), false);
    }
  });
}

test('loopback 429s do not park a separate reply; lost legacy receipts never replay', async (t) => {
  const remote = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const form = new URLSearchParams(body);
    const read = req.url.endsWith('conversations.replies');
    const channel = form.get('channel');
    if ((read && channel === 'C429READ') || (!read && form.get('text') === 'write 429')) {
      res.writeHead(429, { 'retry-after': '120' });
      res.end();
      return;
    }
    if (!read && form.get('text') === 'hanging write') return; // SDK abort must terminate it
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(read ? { ok: true, messages: [{ ts: '2.2' }] } : { ok: true, ts: '2.2' }));
  }).listen(0, '127.0.0.1');
  t.after(() => { remote.closeAllConnections(); remote.close(); });
  await once(remote, 'listening');
  const options = { slackApiUrl: `http://127.0.0.1:${remote.address().port}/api/`,
    retryConfig: { retries: 0 }, rejectRateLimitedCalls: true, timeout: 300 };
  const shared = { chat: { postMessage() { assert.fail('shared write'); }, update() { assert.fail('shared write'); } } };
  const writer = new WebClient('fixture-token', options);
  const reader = new WebClient('fixture-token', options);
  const config = { workspace: 'fixture', ownerUserId: 'UOWNER', relaySharedSecret: 'fixture-secret' };
  const db = openDb(':memory:');
  t.after(() => db.close());
  const makeRelay = () => createRelay({ db, config, client: shared, sequenceClient: writer,
    rateLimiter: { allowPublish: () => true }, publish: async () => ({ latencyMs: 1 }) });
  const relay = makeRelay();
  const request = async (channel) => (await relay.publishEscalation({ event: { user: 'UOWNER', channel, ts: '1.1' },
    context: { threadTs: '1.1' } })).requestId;
  const isAckPresent = createAckPresence({ client: reader });
  const send = (requestId, text, extra = {}, target = relay) => target.postReply({ requestId, text,
    secret: 'fixture-secret', isAckPresent, ...extra });
  const ids = await Promise.all(['C429READ', 'C2', 'C3', 'C4'].map(request));
  const started = performance.now();
  const result = await Promise.all([send(ids[0], 'read 429'), send(ids[1], 'write 429'), send(ids[2], 'other reply', { sequence: 0, final: true })]);
  assert.equal(result[0].reason, 'slack_rate_limited');
  assert.equal(result[1].reason, 'slack_rate_limited');
  assert.equal(result[2].kind, 'reply');
  assert.ok(performance.now() - started < 3000);
  assert.equal((await send(ids[1], 'safe retry')).kind, 'reply');
  assert.equal((await send(ids[3], 'hanging write')).reason, 'delivery_unverified');
  assert.equal((await send(ids[3], 'should not post', {}, makeRelay())).reason, 'delivery_unverified');
});
