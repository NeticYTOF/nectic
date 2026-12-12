import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWorkerPayload, publishWorkerPing } from '../src/worker-publish.js';

test('worker publish posts the documented body with the bearer token', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200 };
  };
  const payload = { request_id: 'req-1234', channel_id: 'C1', thread_ts: '1.2', requester: 'U1', text: 'hi', ack_ts: '1.3' };
  const { latencyMs } = await publishWorkerPing({
    payload,
    config: { workerUrl: 'https://relay.example', workerToken: 'tok' },
    fetchImpl,
    now: () => 5
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://relay.example/publish');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.authorization, 'Bearer tok');
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    request_id: 'req-1234', channel: 'C1', thread_ts: '1.2', requester: 'U1', text: 'hi', ack_ts: '1.3'
  });
  assert.equal(typeof latencyMs, 'number');
});

test('worker publish throws on a non-2xx response', async () => {
  const fetchImpl = async () => ({ ok: false, status: 502 });
  await assert.rejects(
    publishWorkerPing({
      payload: { request_id: 'r', channel_id: 'c', thread_ts: 't', requester: 'u', text: 'x' },
      config: { workerUrl: 'https://relay.example', workerToken: 't' },
      fetchImpl
    }),
    /502/
  );
});

test('worker publish refuses to run without a url or token', async () => {
  await assert.rejects(
    publishWorkerPing({ payload: {}, config: { workerUrl: '', workerToken: '' } }),
    /WORKER_URL and WORKER_TOKEN/
  );
});

test('buildWorkerPayload maps channel_id to channel and defaults ack_ts', () => {
  assert.deepEqual(
    buildWorkerPayload({ request_id: 'r', channel_id: 'c', thread_ts: 't', requester: 'u', text: 'x' }),
    { request_id: 'r', channel: 'c', thread_ts: 't', requester: 'u', text: 'x', ack_ts: '' }
  );
});
