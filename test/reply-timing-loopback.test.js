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
