import test from 'node:test';
import assert from 'node:assert/strict';
import { createWaitLoop, postReply, waitOnce } from '../wait-loop.mjs';

const never = () => new Promise(() => {});

test('keeps two waits in flight once the overlap point passes', async () => {
  const loop = createWaitLoop({ url: 'https://relay.example', token: 't', holdMs: 200, overlapMs: 100, fetchImpl: never });
  loop.start();
  assert.equal(loop.inFlight, 1);
  await new Promise((resolve) => setTimeout(resolve, 140));
  assert.equal(loop.inFlight, 2);
  loop.stop();
  assert.equal(loop.stopped, true);
});

test('delivers each item to the handler and reissues without a gap', async () => {
  const items = [];
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) {
      return { status: 200, json: async () => ({ ok: true, item: { request_id: 'r1', text: 'hi' } }) };
    }
    return { status: 204 };
  };
  const loop = createWaitLoop({
    url: 'https://relay.example',
    token: 't',
    holdMs: 60,
    overlapMs: 20,
    fetchImpl,
    onItem: async (item) => items.push(item)
  });
  loop.start();
  await new Promise((resolve) => setTimeout(resolve, 120));
  loop.stop();
  assert.equal(items.length, 1);
  assert.equal(items[0].request_id, 'r1');
  assert.ok(calls >= 2);
});

test('backs off and grows the delay on repeated failures', async () => {
  const retries = [];
  const loop = createWaitLoop({
    url: 'https://relay.example',
    token: 't',
    holdMs: 60,
    overlapMs: 20,
    fetchImpl: async () => {
      throw new Error('boom');
    },
    log: (event, fields) => {
      if (event === 'wait_error') retries.push(fields.retry_in_ms);
    },
    random: () => 0,
    backoffStartMs: 20
  });
  loop.start();
  await new Promise((resolve) => setTimeout(resolve, 400));
  loop.stop();
  assert.ok(retries.length >= 3, 'expected at least three retries, saw ' + retries.length);
  assert.equal(retries[0], 20);
  assert.ok(retries[1] > retries[0]);
  assert.ok(retries[2] > retries[1]);
});

test('waitOnce returns the item and reports an empty hold', async () => {
  const item = await waitOnce({
    url: 'https://relay.example/',
    token: 't',
    fetchImpl: async () => ({ status: 200, json: async () => ({ ok: true, item: { request_id: 'r2' } }) })
  });
  assert.equal(item.kind, 'item');
  assert.equal(item.item.request_id, 'r2');

  const empty = await waitOnce({ url: 'https://relay.example', token: 't', fetchImpl: async () => ({ status: 204 }) });
  assert.equal(empty.kind, 'empty');
});

test('postReply sends the bearer token and the reply body', async () => {
  const calls = [];
  const result = await postReply({
    url: 'https://relay.example',
    token: 'tok',
    requestId: 'r3',
    text: 'answer',
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 200, text: async () => '{"ok":true}' };
    }
  });
  assert.equal(calls[0].url, 'https://relay.example/reply');
  assert.equal(calls[0].init.headers.authorization, 'Bearer tok');
  assert.deepEqual(JSON.parse(calls[0].init.body), { request_id: 'r3', text: 'answer' });
  assert.equal(result.ok, true);
});

test('a completed wait leaves exactly one successor, never two', async () => {
  let concurrent = 0;
  let maxConcurrent = 0;
  const loop = createWaitLoop({
    url: 'https://relay.example',
    token: 't',
    holdMs: 60,
    overlapMs: 20,
    fetchImpl: async () => {
      concurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      await new Promise((resolve) => setTimeout(resolve, 5));
      concurrent -= 1;
      return { status: 204 };
    }
  });
  loop.start();
  await new Promise((resolve) => setTimeout(resolve, 400));
  loop.stop();
  assert.ok(maxConcurrent <= 2, 'waiter count grew past two: ' + maxConcurrent);
  assert.ok(loop.inFlight <= 2, 'in flight grew past two: ' + loop.inFlight);
});
