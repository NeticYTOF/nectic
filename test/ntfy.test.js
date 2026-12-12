import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPingPayload, publishPing } from '../src/ntfy.js';

test('payload carries only identifiers and exact escalated text', () => {
  const text = 'line one\nline two with spaces';
  const payload = buildPingPayload({
    requestId: 'req1', channelId: 'C1', threadTs: '1.1', requester: 'U1', text
  });
  assert.deepEqual(Object.keys(payload).sort(), [
    'channel_id', 'request_id', 'requester', 'text', 'thread_ts'
  ]);
  assert.equal(payload.text, text);
});

test('publish uses the secret topic and measures latency', async () => {
  let captured;
  const fetchImpl = async (url, options) => {
    captured = { url, options };
    return { ok: true };
  };
  let t = 100;
  const config = { ntfyUrl: 'https://ntfy.sh', ntfyTopic: 'secret-topic' };
  const result = await publishPing({
    payload: { request_id: 'req1' },
    config,
    fetchImpl,
    now: () => { t += 287; return t; }
  });
  assert.equal(captured.url, 'https://ntfy.sh/secret-topic');
  assert.equal(JSON.parse(captured.options.body).request_id, 'req1');
  assert.equal(result.latencyMs, 287);
});
