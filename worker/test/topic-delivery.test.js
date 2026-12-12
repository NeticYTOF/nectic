import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { Relay } from '../src/index.js';

function makeState() {
  const store = new Map();
  return {
    storage: {
      get: async (key) => store.get(key),
      put: async (key, value) => {
        store.set(key, value);
      },
      setAlarm: async () => {}
    }
  };
}

function makeRelay() {
  return new Relay(makeState(), { RELAY_TOKEN: 'tok', LEASE_MS: '60000' });
}

function waitRequest(topic, timeoutMs) {
  return new Request('https://relay.internal/wait?topic=' + topic + '&timeout_ms=' + timeoutMs, {
    headers: { authorization: 'Bearer tok' }
  });
}

function publishRequest(id) {
  return new Request('https://relay.internal/publish', {
    method: 'POST',
    headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
    body: JSON.stringify({
      request_id: id,
      channel: 'C1',
      thread_ts: '1.1',
      requester: 'U1',
      text: 'hello',
      ack_ts: '1.2'
    })
  });
}

test('a waiter on one topic never receives an item published to another topic', async () => {
  const relay = makeRelay();
  const pendingBotWait = relay.fetch(waitRequest('bot', 300));

  const published = await relay.fetch(publishRequest('req-123456'));
  assert.equal(published.status, 200);

  const botResponse = await pendingBotWait;
  assert.equal(botResponse.status, 204, 'the bot waiter must time out rather than take a requests item');

  const requestsResponse = await relay.fetch(waitRequest('requests', 2000));
  assert.equal(requestsResponse.status, 200, 'the requests waiter must receive the item');
  const body = await requestsResponse.json();
  assert.equal(body.item.request_id, 'req-123456');
});

test('a reply lands on the bot topic only, and a second reply is rejected', async () => {
  const relay = makeRelay();
  await relay.fetch(publishRequest('req-abcdef'));

  const reply = await relay.fetch(new Request('https://relay.internal/reply', {
    method: 'POST',
    headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
    body: JSON.stringify({ request_id: 'req-abcdef', text: 'answer' })
  }));
  assert.equal(reply.status, 200);

  const duplicate = await relay.fetch(new Request('https://relay.internal/reply', {
    method: 'POST',
    headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
    body: JSON.stringify({ request_id: 'req-abcdef', text: 'again' })
  }));
  assert.equal(duplicate.status, 409);

  const botResponse = await relay.fetch(waitRequest('bot', 2000));
  assert.equal(botResponse.status, 200);
  const botBody = await botResponse.json();
  assert.equal(botBody.item.request_id, 'req-abcdef');
  assert.equal(botBody.item.text, 'answer');

  const requestsResponse = await relay.fetch(waitRequest('requests', 300));
  assert.equal(requestsResponse.status, 204, 'a replied request must not come back on the requests topic');
});

test('the edge worker rejects a missing or wrong token before it reaches the Durable Object', async () => {
  const env = { RELAY_TOKEN: 'tok' };
  const missing = await worker.fetch(new Request('https://relay.internal/publish', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}'
  }), env);
  assert.equal(missing.status, 401);

  const wrong = await worker.fetch(new Request('https://relay.internal/wait?topic=requests', {
    headers: { authorization: 'Bearer nope' }
  }), env);
  assert.equal(wrong.status, 401);
});
