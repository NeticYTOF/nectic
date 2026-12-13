import test from 'node:test';
import assert from 'node:assert/strict';
import { createReplyHandler } from '../src/reply-http.js';

function request(url, body, secret = 's3cr3t') {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    method: 'POST',
    url,
    headers: secret ? { 'x-nectic-secret': secret } : {},
    async *[Symbol.asyncIterator]() { yield Buffer.from(raw); }
  };
}

function response() {
  return {
    status: null,
    payload: null,
    writeHead(status) { this.status = status; },
    end(body) { this.payload = body ? JSON.parse(body) : null; }
  };
}

const actionIdentity = { config: { relaySharedSecret: 's3cr3t' }, db: { getPingRequest: (id) => id === 'req1' ? { status: 'open', requester: 'U_OWNER' } : null } };
const actionBody = { request_id: 'req1', actor_user_id: 'SPOOFED_IGNORED', action: 'post_message', args: { channel: 'C1', text: 'hi' } };

test('/action passes explicit owner request to the dispatcher', async () => {
  let received;
  const handler = createReplyHandler({
    relay: {},
    ...actionIdentity,
    actionDispatcher: { dispatch: async (value) => { received = value; return { ok: true, result: { ok: true } }; } }
  });
  const res = response();
  await handler(request('/action', actionBody), res);
  assert.equal(res.status, 200);
  assert.deepEqual(received, { secret: 's3cr3t', actorUserId: 'U_OWNER', action: 'post_message', args: { channel: 'C1', text: 'hi' } });
  assert.deepEqual(res.payload, { ok: true, data: { ok: true } });
});

test('/action maps owner and validation errors to clear statuses without leaking the secret', async () => {
  const responses = [
    { ok: false, error: { code: 'forbidden', message: 'Owner-only action' } },
    { ok: false, error: { code: 'invalid_arguments', message: 'Invalid argument: channel' } },
    { ok: false, error: { code: 'rate_limited', message: 'Slack rate limit reached' } },
    { ok: false, error: { code: 'slack_api_error', message: 'Slack API call failed' } }
  ];
  const handler = createReplyHandler({ relay: {}, ...actionIdentity, actionDispatcher: { dispatch: async () => responses.shift() } });
  for (const [secret, expected] of [['wrong', 401], ['s3cr3t', 403], ['s3cr3t', 400], ['s3cr3t', 429], ['s3cr3t', 502]]) {
    const res = response();
    await handler(request('/action', actionBody, secret), res);
    assert.equal(res.status, expected);
    assert.equal(JSON.stringify(res.payload).includes('s3cr3t'), false);
  }
});

test('/reply posts authenticated replies and malformed requests are rejected', async () => {
  let received;
  const handler = createReplyHandler({
    relay: { postReply: async (value) => { received = value; return { kind: 'reply' }; } },
    actionDispatcher: { dispatch: async () => ({ ok: true }) }
  });
  const res = response();
  await handler(request('/reply', { request_id: 'req1', text: 'verbatim', from: 'receiver@example.com', message_id: 'm1' }), res);
  assert.equal(res.status, 200);
  assert.equal(received.text, 'verbatim');
  assert.equal(received.secret, 's3cr3t');

  const bad = response();
  await handler(request('/action', '{'), bad);
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.payload, { ok: false, error: { code: 'bad_request', message: 'Malformed request' } });

  const missing = response();
  await handler({ ...request('/nope', actionBody), method: 'GET' }, missing);
  assert.equal(missing.status, 404);
});

test('conflict responses carry the next sequence and /actions is generated and secret-gated', async () => {
  const handler = createReplyHandler({
    relay: { postReply: async () => ({ kind: 'conflict', reason: 'sequence_required' }) },
    actionDispatcher: { actions: () => ['post_message'] },
    config: { relaySharedSecret: 's3cr3t' },
    db: { getReplyStream: () => ({ next_sequence: 2 }) }
  });
  let res = response();
  await handler(request('/reply', { request_id: 'req1', text: 'x' }), res);
  assert.equal(res.status, 409);
  assert.equal(res.payload.next_sequence, 2);
  res = response();
  await handler({ method: 'GET', url: '/actions', headers: { 'x-nectic-secret': 's3cr3t' } }, res);
  assert.deepEqual(res.payload, { ok: true, actions: ['post_message'] });
  res = response();
  await handler({ method: 'GET', url: '/actions', headers: {} }, res);
  assert.equal(res.status, 401);
});
