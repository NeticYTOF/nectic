import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createActionDispatcher } from '../src/actions.js';
import { openDb } from '../src/db.js';
import { createRelay } from '../src/relay.js';
import { createReplyServer } from '../src/reply-http.js';

const scopes = 'chat:write,reactions:write,files:write,pins:write,canvases:write,usergroups:write,reminders:write,channels:read,channels:history,groups:read,groups:history,im:read,im:history,mpim:read,mpim:history,reactions:read,files:read,pins:read,canvases:read,users:read,users.profile:read,bookmarks:read,bookmarks:write,usergroups:read,emoji:read,reminders:read,dnd:read,team:read,channels:manage,channels:join,im:write'.split(',');

async function setup(t, { botOauthScopes = scopes, failUpdate = false, failDmPost = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'nectic-loopback-'));
  const db = openDb(join(dir, 'test.sqlite'));
  const config = { relaySharedSecret: 'unit-test-only', ownerUserId: 'U_OWNER', workspace: 'W_TEST', botOauthScopes };
  const calls = [];
  const record = (method, extra = {}) => async (args) => {
    calls.push([method, args]);
    if ((failUpdate && method === 'update') || (failDmPost && method === 'post' && args.channel === 'DOWNER')) {
      throw new Error('connection lost');
    }
    return { ok: true, ...extra };
  };
  const client = {
    chat: { postMessage: record('post', { ts: '2.2' }), update: record('update') },
    reactions: { add: record('react') },
    files: {
      getUploadURLExternal: record('ticket', { upload_url: 'https://files.slack.com/upload/v1/test', file_id: 'F1' }),
      completeUploadExternal: record('share')
    },
    conversations: {
      setTopic: record('topic'), join: record('join'), list: record('list'),
      open: record('openDm', { channel: { id: 'DOWNER' } }),
      info: async ({ channel }) => {
        calls.push(['info', { channel }]);
        return { ok: true, channel: { is_channel: true, is_private: channel === 'C_PRIVATE' } };
      }
    },
    pins: { add: record('pin') },
    users: { info: record('user') }
  };
  const actionDispatcher = createActionDispatcher({
    config, client,
    fetchImpl: async (url, init) => {
      calls.push(['bytes', { url: String(url), body: init.body.toString('hex'), headers: init.headers, redirect: init.redirect }]);
      return new Response('OK', { status: 200 });
    }
  });
  const relay = createRelay({ db, config, client, rateLimiter: { allowPublish: () => true }, publish: async () => ({ latencyMs: 1 }) });
  const server = createReplyServer({ db, config, relay, actionDispatcher, port: 0, isAckPresent: async () => true });
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const port = server.address().port;
  const request = async (path, body, secret = config.relaySharedSecret) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST', headers: { 'x-nectic-secret': secret }, body: JSON.stringify(body)
    });
    return { status: response.status, body: await response.json() };
  };
  const ping = async (user) => (await relay.publishEscalation({
    event: { user, channel: 'C_ORIGIN', ts: '1.1', text: 'original' },
    context: { threadTs: '1.1' }
  })).requestId;
  return { db, calls, request, ping };
}

test('loopback: each restored action is owner-only and upload transfers exact bytes without a token', async (t) => {
  const s = await setup(t);
  const owner = await s.ping('U_OWNER');
  const nonowner = await s.ping('U_OTHER');
  s.calls.length = 0;
  const actions = [
    ['chat_post_message', { channel: 'C_DEST', text: 'hello' }],
    ['chat_post_message', { channel: 'C_DEST', text: 'thread hello', thread_ts: '8.8' }],
    ['reactions_add', { channel: 'C_DEST', timestamp: '8.8', name: 'wave' }],
    ['files_upload', { channel: 'C_DEST', filename: 'file.bin', content_base64: 'AP8=', thread_ts: '8.8' }],
    ['conversations_set_topic', { channel: 'C_DEST', topic: 'topic' }],
    ['pins_add', { channel: 'C_DEST', timestamp: '8.8' }],
    ['users_info', { user: 'U_OTHER' }],
    ['conversations_list', { types: 'public_channel,private_channel' }],
    ['conversations_join', { channel: 'C_DEST' }]
  ];
  for (const [action, args] of actions) {
    assert.equal((await s.request('/action', { request_id: nonowner, actor_user_id: 'U_OWNER', action, args })).status, 403);
    assert.equal((await s.request('/action', { request_id: owner, action, args }, 'wrong')).status, 401);
  }
  assert.equal((await s.request('/action', { actor_user_id: 'U_OWNER', action: 'conversations_join', args: { channel: 'C_DEST' } })).status, 409);
  assert.deepEqual(s.calls, []);
  for (const [action, args] of actions) {
    const result = await s.request('/action', { request_id: owner, action, args });
    assert.equal(result.status, 200, JSON.stringify(result));
  }
  assert.deepEqual(s.calls.map(([name]) => name), ['post', 'post', 'react', 'ticket', 'bytes', 'share', 'info', 'topic', 'pin', 'user', 'list', 'join']);
  assert.deepEqual(s.calls[4][1], { url: 'https://files.slack.com/upload/v1/test', body: '00ff', headers: { 'content-type': 'application/octet-stream' }, redirect: 'error' });
  assert.deepEqual(s.calls[5][1], { channel_id: 'C_DEST', files: [{ id: 'F1', title: 'file.bin' }], thread_ts: '8.8' });
});

test('loopback: ungranted and absent-token operations give targeted reasons without writing to Slack', async (t) => {
  const s = await setup(t, { botOauthScopes: scopes.filter((scope) => scope !== 'channels:join') });
  const request_id = await s.ping('U_OWNER');
  s.calls.length = 0;
  const call = (action, args) => s.request('/action', { request_id, action, args });
  const join = await call('conversations_join', { channel: 'C_DEST' });
  assert.equal(join.body.error.code, 'missing_scope');
  assert.match(join.body.error.message, /channels:join/);
  assert.equal((await call('search_messages', { query: 'test' })).body.error.code, 'user_token_required');
  assert.equal(s.calls.length, 0);
  const topic = await call('conversations_set_topic', { channel: 'C_PRIVATE', topic: 'no' });
  assert.match(topic.body.error.message, /groups:write.topic/);
  assert.deepEqual(s.calls, [['info', { channel: 'C_PRIVATE' }]]);
});

test('loopback: one ack edit, any number of separate ordered messages, final and retries stay in origin', async (t) => {
  const s = await setup(t);
  const request_id = await s.ping('U_OTHER');
  const send = (sequence, final = false) => s.request('/reply', {
    request_id, sequence, final, text: `piece ${sequence}`, channel: 'C_INJECTED', thread_ts: '9.9'
  });
  assert.equal((await send(1)).status, 409);
  assert.equal((await send(0)).body.kind, 'reply');
  assert.equal((await send(0)).body.kind, 'duplicate');
  assert.equal((await s.request('/reply', { request_id, text: 'parallel legacy reply' })).status, 409);
  for (let i = 1; i <= 32; i++) assert.equal((await send(i, i === 32)).body.kind, 'reply');
  assert.equal((await send(32, true)).body.kind, 'duplicate');
  assert.equal((await send(33)).status, 409);
  assert.equal(s.db.getPingRequest(request_id).status, 'delivered');
  assert.deepEqual(s.calls.filter(([method]) => method === 'update'), [['update', { channel: 'C_ORIGIN', ts: '2.2', text: 'piece 0' }]]);
  assert.deepEqual(s.calls.slice(2), Array.from({ length: 32 }, (_, i) => ['post', { channel: 'C_ORIGIN', thread_ts: '1.1', text: `piece ${i + 1}` }]));
});

test('loopback: an uncertain Slack receipt leaves a persistent claim and cannot cause a second edit', async (t) => {
  const s = await setup(t, { failUpdate: true });
  const request_id = await s.ping('U_OTHER');
  const payload = { request_id, sequence: 0, final: true, text: 'first' };
  const first = await s.request('/reply', payload);
  const repeat = await s.request('/reply', payload);
  assert.equal(first.body.reason, 'delivery_unverified');
  assert.deepEqual(repeat, first);
  assert.equal(s.db.getReplyStream(request_id).state, 'posting');
  assert.equal(s.calls.filter(([method]) => method === 'update').length, 1);
});

test('loopback: explicit owner relocation posts substantive content only in the owner DM', async (t) => {
  const s = await setup(t);
  const request_id = await s.ping('U_OWNER');
  const send = (body) => s.request('/reply', { request_id, ...body });
  const start = { sequence: 0, final: false, text: 'private context', relocate: 'owner_dm',
    channel: 'DOTHER', thread_ts: '99.1', actor_user_id: 'U_OTHER' };
  assert.equal((await send(start)).body.kind, 'reply');
  assert.equal((await send(start)).body.kind, 'duplicate');
  assert.equal((await send({ sequence: 1, final: false, text: 'progress' })).body.kind, 'reply');
  assert.equal((await send({ sequence: 2, final: true, text: 'final' })).body.kind, 'reply');
  assert.deepEqual(s.calls.slice(1), [
    ['openDm', { users: 'U_OWNER' }],
    ['post', { channel: 'DOWNER', text: 'private context' }],
    ['update', { channel: 'C_ORIGIN', ts: '2.2', text: 'continued in dm.' }],
    ['post', { channel: 'DOWNER', thread_ts: '2.2', text: 'progress' }],
    ['post', { channel: 'DOWNER', thread_ts: '2.2', text: 'final' }]
  ]);
  assert.equal(s.db.getPingRequest(request_id).status, 'delivered');
  assert.equal(s.db.getReplyRelocation(request_id).root_ts, '2.2');
});

test('loopback: a non-owner or missing auth cannot relocate or choose a destination', async (t) => {
  const s = await setup(t);
  const outsider = await s.ping('U_OTHER');
  const owner = await s.ping('U_OWNER');
  s.calls.length = 0;
  const body = { sequence: 0, final: true, text: 'private', relocate: 'owner_dm', actor_user_id: 'U_OWNER' };
  assert.equal((await s.request('/reply', { ...body, request_id: outsider })).status, 403);
  assert.equal((await s.request('/reply', { ...body, request_id: owner }, 'wrong')).body.reason, 'auth');
  assert.equal((await s.request('/reply', { ...body, request_id: owner, relocate: 'DOTHER' })).body.reason, 'invalid_relocation');
  assert.deepEqual(s.calls, []);
});

test('loopback: absent grants identify their scope and lock out public reply fallback', async (t) => {
  for (const [scope, reason] of [['im:write', 'relocation_missing_im_write'], ['chat:write', 'relocation_missing_chat_write']]) {
    const s = await setup(t, { botOauthScopes: scopes.filter((grant) => grant !== scope) });
    const request_id = await s.ping('U_OWNER');
    s.calls.length = 0;
    const result = await s.request('/reply', { request_id, sequence: 0, final: true, text: 'private', relocate: 'owner_dm' });
    assert.equal(result.status, 503);
    assert.equal(result.body.reason, reason);
    assert.equal((await s.request('/reply', { request_id, text: 'bad fallback' })).status, 409);
    assert.equal((await s.request('/reply', { request_id, sequence: 0, final: true, text: 'bad fallback' })).status, 409);
    assert.deepEqual(s.calls, []);
  }
});

test('loopback: an uncertain DM delivery cannot duplicate or fall back to origin', async (t) => {
  const s = await setup(t, { failDmPost: true });
  const request_id = await s.ping('U_OWNER');
  s.calls.length = 0;
  const payload = { request_id, sequence: 0, final: true, text: 'private', relocate: 'owner_dm' };
  assert.equal((await s.request('/reply', payload)).body.reason, 'delivery_unverified');
  assert.equal((await s.request('/reply', payload)).body.reason, 'delivery_unverified');
  assert.deepEqual(s.calls.map(([method]) => method), ['openDm', 'post']);
});
