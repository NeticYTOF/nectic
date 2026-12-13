import test from 'node:test';
import assert from 'node:assert/strict';
import { createCoalescer } from '../src/coalesce.js';

function harness() {
  const timers = [];
  const published = [];
  const c = createCoalescer({
    windowMs: 5000,
    publish: async (args) => { published.push(args); return { kind: 'escalation', requestId: 'r' + published.length }; },
    setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
    clearTimer: (t) => { t.cleared = true; }
  });
  const fire = async () => { const t = timers.filter((x) => !x.cleared).pop(); t.cleared = true; await t.fn(); await new Promise((r) => setImmediate(r)); };
  return { c, published, timers, fire };
}
const ev = (ts, text, channel = 'C1') => ({ event: { channel, ts, user: 'U1', text }, context: { threadTs: '1.0', channelId: channel } });

test('burst in one thread becomes one request with messages in order', async () => {
  const h = harness();
  const first = h.c.add(ev('1.1', 'one'));
  assert.deepEqual(await h.c.add(ev('1.2', 'two')), { kind: 'coalesced' });
  await h.c.add(ev('1.3', 'three'));
  assert.equal(h.published.length, 0);
  await h.fire();
  assert.equal((await first).kind, 'escalation');
  assert.equal(h.published.length, 1);
  assert.equal(h.published[0].event.text, 'one\ntwo\nthree');
  assert.equal(h.published[0].event.ts, '1.1');
  assert.deepEqual(h.published[0].event.coalesced_ts, ['1.1', '1.2', '1.3']);
});

test('a single message is published unchanged and threads do not merge', async () => {
  const h = harness();
  const a = h.c.add(ev('1.1', 'solo'));
  h.c.add({ event: { channel: 'C2', ts: '2.1', user: 'U1', text: 'other' }, context: { threadTs: '2.0' } });
  await h.c.flushAll();
  await a;
  assert.equal(h.published.length, 2);
  assert.equal(h.published[0].event.text, 'solo');
  assert.equal(h.published[0].event.coalesced_ts, undefined);
});
