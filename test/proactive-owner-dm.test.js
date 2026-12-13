import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { WebClient } from '@slack/web-api';
import { createOwnerNoticeLedger } from '../src/proactive-ledger.js';
import { ownsPrivateConfig, sendOwnerNotice } from '../src/proactive-owner-dm.js';
import { createReplyServer } from '../src/reply-http.js';

const config = { ownerUserId: 'UOWNER', botUserId: 'UBOT', botOauthScopes: ['im:write', 'chat:write'] };

test('local file gate rejects another uid, permissive files and symlinks', () => {
  const mock = (uid, mode, regular) => () => ({ uid, mode, isFile: () => regular });
  for (const [uid, mode, regular, expected] of [[2, 0o600, true, false], [1, 0o644, true, false],
    [1, 0o600, false, false], [1, 0o600, true, true]]) {
    assert.equal(ownsPrivateConfig('/unused', { uid: 1, stat: mock(uid, mode, regular) }), expected);
  }
});

test('loopback: operator sends only to verified owner, SQLite throttles and replays do not send', async (t) => {
  const calls = [];
  const slack = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    calls.push([req.url, Object.fromEntries(new URLSearchParams(body))]);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(req.url.endsWith('conversations.open')
      ? { ok: true, channel: { id: 'DOWNER' } } : { ok: true, ts: '123.45' }));
  }).listen(0, '127.0.0.1');
  t.after(() => slack.close());
  await once(slack, 'listening');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const client = new WebClient('loopback-fixture', { slackApiUrl: `http://127.0.0.1:${slack.address().port}/api/`, retryConfig: { retries: 0 } });
  const args = { config, client, ledger: createOwnerNoticeLedger(db), text: 'it landed', now: () => 3000 };
  assert.equal((await sendOwnerNotice({ ...args, actorUserId: 'UOWNER', channel: 'COTHER' })).reason, 'operator_required');
  assert.equal(calls.length, 0);
  assert.deepEqual(await sendOwnerNotice({ ...args, operatorAuthorized: true, channel: 'COTHER' }), { ok: true, ts: '123.45' });
  const nextLedger = createOwnerNoticeLedger(db);
  assert.equal((await sendOwnerNotice({ ...args, ledger: nextLedger, operatorAuthorized: true })).reason, 'duplicate');
  assert.equal((await sendOwnerNotice({ ...args, ledger: nextLedger, operatorAuthorized: true, text: 'another notice' })).reason, 'rate_limited');
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], ['/api/conversations.open', { users: 'UOWNER' }]);
  assert.equal(calls[1][1].channel, 'DOWNER');
  assert.equal(calls[1][1].text, 'it landed');
  assert.equal(calls[1][1].unfurl_links, 'false');
  assert.equal(calls[1][1].unfurl_media, 'false');
});

test('loopback: no HTTP notice entry point, even with correct reply secret and forged owner', async (t) => {
  const server = createReplyServer({ port: 0, config: { relaySharedSecret: 'local-test' }, relay: {
    postReply() { assert.fail('no proactive relay callback'); }
  } });
  t.after(() => server.close());
  await once(server, 'listening');
  const res = await fetch(`http://127.0.0.1:${server.address().port}/notify-owner`, { method: 'POST',
    headers: { 'x-nectic-secret': 'local-test' }, body: JSON.stringify({ actor_user_id: 'UOWNER', text: 'spoof' }) });
  assert.equal(res.status, 404);
});

test('unverified delivery cannot be replayed; a non-DM destination never receives a post', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let calls = 0;
  const ledger = createOwnerNoticeLedger(db);
  const args = { config, ledger, text: 'it landed', operatorAuthorized: true };
  const client = { conversations: { open: async () => ({ ok: true, channel: { id: 'CPUBLIC' } }) },
    chat: { postMessage: async () => { calls++; throw new Error('lost'); } } };
  assert.equal((await sendOwnerNotice({ ...args, client })).reason, 'dm_open_failed');
  assert.equal(calls, 0);
  client.conversations.open = async () => ({ ok: true, channel: { id: 'DOWNER' } });
  assert.equal((await sendOwnerNotice({ ...args, client })).reason, 'delivery_unverified');
  assert.equal((await sendOwnerNotice({ ...args, client })).reason, 'delivery_unverified');
  assert.equal(calls, 1);
});
