import assert from 'node:assert/strict';
import test from 'node:test';

import { selectPublish } from '../src/ping-transport.js';
import { publishWorkerPing } from '../src/worker-publish.js';

const baseConfig = {
  pingTransport: 'worker',
  workerUrl: 'https://relay.example.workers.dev',
  workerToken: 'tok'
};

const payload = { request_id: 'r1', channel_id: 'C1', thread_ts: '1.1', requester: 'U1', text: 'hi', ack_ts: '1.2' };

test('worker transport is selected when PING_TRANSPORT=worker', () => {
  assert.equal(selectPublish(baseConfig), publishWorkerPing);
});

test('worker transport publishes to the worker and never to ntfy', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };

  const publish = selectPublish({ ...baseConfig, ntfyUrl: 'https://ntfy.sh', ntfyTopic: 'should-not-be-used' });
  await publish({ payload, config: { ...baseConfig }, fetchImpl, now: () => 1 });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://relay.example.workers.dev/publish');
  assert.equal(calls[0].init.headers.authorization, 'Bearer tok');
  assert.ok(!calls.some((call) => call.url.includes('ntfy')));
});

test('worker transport with no token fails loudly instead of falling back to ntfy', () => {
  assert.throws(
    () => selectPublish({ ...baseConfig, workerToken: '' }),
    /PING_TRANSPORT=worker requires WORKER_URL and WORKER_TOKEN/
  );
});

test('ntfy stays the default when the worker transport is not selected', () => {
  const publish = selectPublish({ pingTransport: 'ntfy', ntfyUrl: 'https://ntfy.sh', ntfyTopic: 't' });
  assert.notEqual(publish, publishWorkerPing);
});

test('an unknown PING_TRANSPORT value is refused instead of falling through to ntfy', async () => {
  const { loadConfig } = await import('../src/config.js');
  const env = {
    SLACK_BOT_TOKEN: 'xoxb-1', SLACK_APP_TOKEN: 'xapp-1',
    SLACK_BOT_USER_ID: 'U1', OWNER_SLACK_USER_ID: 'U2',
    NTFY_TOPIC: 't', RELAY_SHARED_SECRET: 's',
    PING_TRANSPORT: 'bogus'
  };
  assert.throws(() => loadConfig(env), /PING_TRANSPORT must be "worker", "ntfy", "local" or unset, got "bogus"/);
});

test('unset PING_TRANSPORT still means ntfy', async () => {
  const { loadConfig } = await import('../src/config.js');
  const env = {
    SLACK_BOT_TOKEN: 'xoxb-1', SLACK_APP_TOKEN: 'xapp-1',
    SLACK_BOT_USER_ID: 'U1', OWNER_SLACK_USER_ID: 'U2',
    NTFY_TOPIC: 't', RELAY_SHARED_SECRET: 's'
  };
  assert.equal(loadConfig(env).pingTransport, 'ntfy');
});

test('the deprecated local alias still selects ntfy and does not throw', async () => {
  const { loadConfig } = await import('../src/config.js');
  const env = {
    SLACK_BOT_TOKEN: 'xoxb-1', SLACK_APP_TOKEN: 'xapp-1',
    SLACK_BOT_USER_ID: 'U1', OWNER_SLACK_USER_ID: 'U2',
    NTFY_TOPIC: 't', RELAY_SHARED_SECRET: 's',
    PING_TRANSPORT: 'local'
  };
  const warn = console.warn;
  const seen = [];
  console.warn = (...args) => seen.push(args.join(' '));
  try {
    assert.equal(loadConfig(env).pingTransport, 'ntfy');
  } finally {
    console.warn = warn;
  }
  assert.ok(seen.some((line) => line.includes('deprecated')), 'expected a deprecation warning');
});
