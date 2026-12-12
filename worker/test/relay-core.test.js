import test from 'node:test';
import assert from 'node:assert/strict';
import { authorize, createRelayCore } from '../src/relay-core.js';

function item(id = 'req-0001') {
  return { request_id: id, channel: 'C1', thread_ts: '1.1', requester: 'U1', text: 'verbatim', ack_ts: 'ack-1' };
}

test('two concurrent pops with one publish deliver exactly once', async () => {
  const relay = createRelayCore({ now: () => 1000 });
  relay.publish(item());
  const results = await Promise.all([relay.pop('requests'), relay.pop('requests')]);
  assert.equal(results.filter((result) => result.ok).length, 1);
  assert.equal(results.find((result) => result.ok).item.request_id, 'req-0001');
});

test('publish is idempotent on request id', () => {
  const relay = createRelayCore({ now: () => 1000 });
  const first = relay.publish(item());
  const second = relay.publish(item());
  assert.equal(first.queued_at, second.queued_at);
  assert.equal(relay.pop('requests').ok, true);
  assert.equal(relay.pop('requests').ok, false);
});

test('lease expiry requeues an unreplied item', () => {
  let t = 1000;
  const relay = createRelayCore({ now: () => t, leaseMs: 1000 });
  relay.publish(item());
  assert.equal(relay.pop('requests').ok, true);
  assert.equal(relay.pop('requests').ok, false);
  t = 2100;
  relay.sweepLeases();
  const again = relay.pop('requests');
  assert.equal(again.ok, true);
  assert.equal(again.item.request_id, 'req-0001');
});

test('reply cancels the lease and queues only on bot', () => {
  let t = 1000;
  const relay = createRelayCore({ now: () => t, leaseMs: 1000 });
  relay.publish(item());
  relay.pop('requests');
  assert.equal(relay.reply({ request_id: 'req-0001', text: 'answer' }).ok, true);
  assert.equal(relay.reply({ request_id: 'req-0001', text: 'again' }).error, 'already_replied');
  t = 5000;
  relay.sweepLeases();
  assert.equal(relay.pop('requests').ok, false);
  const delivered = relay.pop('bot');
  assert.deepEqual(delivered.item, { request_id: 'req-0001', text: 'answer', received_at: 1000 });
});

test('authorization rejects wrong tokens on every route', () => {
  for (const route of ['/publish', '/wait', '/reply', '/health']) {
    assert.equal(authorize('Bearer wrong', 'right'), false, route);
    assert.equal(authorize('right', 'right'), false, route);
    assert.equal(authorize(undefined, 'right'), false, route);
    assert.equal(authorize('Bearer right', 'right'), true, route);
  }
});

test('publish and reply validate their bodies', () => {
  const relay = createRelayCore({ now: () => 1000 });
  assert.equal(relay.publish({ ...item(), request_id: 'short' }).error, 'bad_request');
  assert.equal(relay.publish({ ...item(), text: 'x'.repeat(8001) }).error, 'bad_request');
  assert.equal(relay.reply({ request_id: 'unknown', text: 'x' }).error, 'unknown_request');
  assert.equal(relay.reply({ request_id: 1, text: 'x' }).error, 'bad_request');
});
