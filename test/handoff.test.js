import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { createRelay } from '../src/relay.js';
import { handleEvent } from '../src/handler.js';
import { isHandoffRequest } from '../src/gates.js';

function setup({ postFails = false, publishFails = false, failFirstPost = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'nectic-handoff-'));
  const db = openDb(join(dir, 'nectic.db'));
  const clock = { t: 1000 };
  const log = [];
  const flags = { down: false };
  let n = 0;
  const config = {
    ownerUserId: 'U_OWNER', botUserId: 'U_BOT', workspace: 'W1', relaySharedSecret: 's3cr3t',
    handoffPrefix: 'handoff:', handoffStartedText: 'starting now', handoffExpiredText: 'started, no result', handoffStillRunningText: 'still working', handoffNotStartedText: 'could not start',
    noticeIntervalMs: 600000, ackText: 'on it', stillRunningText: 'plain still working'
  };
  const relay = createRelay({
    db, config,
    client: {
      chat: {
        postMessage: async (m) => { log.push(['post', m]); if (postFails || flags.down || (failFirstPost && log.filter(([k]) => k === 'post').length === 1)) throw new Error('slack down'); return { ok: true, ts: 'ts-' + (++n) }; },
        update: async (m) => { log.push(['update', m]); return { ok: true }; }
      }
    },
    rateLimiter: { allowPublish: () => true },
    publish: async ({ payload }) => { log.push(['publish', payload]); if (publishFails) throw new Error('transport down'); return { latencyMs: 5 }; },
    now: () => clock.t
  });
  return { db, relay, config, log, flags, clock, close: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}
const ask = { user: 'U_OWNER', channel: 'C1', ts: '1.1', text: 'handoff: pull the numbers\nand post them' };
const ctx = { threadTs: '1.1', handoff: true };
const reply = (s, id, extra = {}) => s.relay.postReply({ requestId: id, secret: 's3cr3t', ...extra });

test('hand-off posts the started line before publishing, sends the verbatim ask, and keeps the request open', async () => {
  const s = setup();
  try {
    const result = await s.relay.publishEscalation({ event: ask, context: ctx });
    assert.equal(result.kind, 'escalation');
    assert.equal(result.handoff, true);
    assert.deepEqual(s.log.map(([kind]) => kind), ['post', 'publish']);
    assert.equal(s.log[0][1].text, 'starting now');
    assert.equal(s.log[0][1].thread_ts, '1.1');
    const payload = s.log[1][1];
    assert.deepEqual(
      { text: payload.text, channel_id: payload.channel_id, thread_ts: payload.thread_ts, requester: payload.requester, handoff: payload.handoff },
      { text: ask.text, channel_id: 'C1', thread_ts: '1.1', requester: 'U_OWNER', handoff: true }
    );
    const row = s.db.getPingRequest(result.requestId);
    assert.equal(row.status, 'open');
    assert.ok(row.handed_off_at);
  } finally { s.close(); }
});

test('the result arrives as its own message, leaves the started line alone, and closes the request', async () => {
  const s = setup();
  try {
    const { requestId } = await s.relay.publishEscalation({ event: ask, context: ctx });
    const out = await reply(s, requestId, { text: 'here are the numbers' });
    assert.equal(out.kind, 'reply');
    assert.equal(out.edited, false);
    assert.equal(s.log.filter(([kind]) => kind === 'update').length, 0);
    assert.deepEqual(s.log.at(-1), ['post', { channel: 'C1', thread_ts: '1.1', text: 'here are the numbers' }]);
    assert.equal(s.db.getPingRequest(requestId).status, 'delivered');
    assert.equal((await reply(s, requestId, { text: 'again' })).kind, 'dropped');
  } finally { s.close(); }
});

test('a streamed result also posts as its own message and closes on the final piece', async () => {
  const s = setup();
  try {
    const { requestId } = await s.relay.publishEscalation({ event: ask, context: ctx });
    assert.equal((await reply(s, requestId, { text: 'part one', sequence: 0, final: false })).kind, 'reply');
    assert.equal((await reply(s, requestId, { text: 'part two', sequence: 1, final: true })).kind, 'reply');
    assert.equal(s.log.filter(([kind]) => kind === 'update').length, 0);
    assert.equal(s.db.getPingRequest(requestId).status, 'delivered');
  } finally { s.close(); }
});

test('if the started line cannot be posted nothing is handed off and nothing is left open', async () => {
  const s = setup({ postFails: true });
  try {
    const result = await s.relay.publishEscalation({ event: ask, context: ctx });
    assert.deepEqual(result, { kind: 'unavailable', reason: 'handoff_started_line_failed' });
    assert.equal(s.log.some(([kind]) => kind === 'publish'), false);
    const [row] = s.db.getQuietOpenPings(Number.MAX_SAFE_INTEGER);
    assert.equal(row, undefined);
  } finally { s.close(); }
});

test('if the publish fails after the started line, the line is corrected instead of left standing', async () => {
  const s = setup({ publishFails: true });
  try {
    const result = await s.relay.publishEscalation({ event: ask, context: ctx });
    assert.equal(result.reason, 'handoff_publish_failed');
    assert.deepEqual(s.log.at(-1), ['update', { channel: 'C1', ts: 'ts-1', text: 'started, no result' }]);
  } finally { s.close(); }
});

test('the sweep never closes a hand-off: it refreshes the line once per interval and the result can still land', async () => {
  const s = setup();
  try {
    const { requestId } = await s.relay.publishEscalation({ event: ask, context: ctx });
    const startedAt = s.db.getPingRequest(requestId).handed_off_at;
    assert.equal(s.db.getPingRequest(requestId).last_notice_at, null);
    s.clock.t += 600001;
    await s.relay.expireStale();
    assert.equal(s.db.getPingRequest(requestId).status, 'open');
    assert.deepEqual(s.log.at(-1), ['update', { channel: 'C1', ts: 'ts-1', text: 'still working' }]);
    assert.equal(s.db.getPingRequest(requestId).last_notice_at, s.clock.t);
    assert.equal(s.db.getPingRequest(requestId).handed_off_at, startedAt);
    // Next sweep inside the interval does nothing; a full interval later refreshes again.
    const before = s.log.length;
    s.clock.t += 1000;
    await s.relay.expireStale();
    assert.equal(s.log.length, before);
    s.clock.t += 600000;
    await s.relay.expireStale();
    assert.equal(s.log.length, before + 1);
    assert.equal(s.db.getPingRequest(requestId).status, 'open');
    // Eight-plus minutes in, the answer still lands as its own message.
    const result = await reply(s, requestId, { text: 'the long answer' });
    assert.equal(result.kind, 'reply');
    assert.deepEqual(s.log.at(-1), ['post', { channel: 'C1', thread_ts: '1.1', text: 'the long answer' }]);
  } finally { s.close(); }
});

test('a plain request is not expired by age: it gets its own still-running line and still takes a reply', async () => {
  const s = setup();
  try {
    const { requestId } = await s.relay.publishEscalation({ event: { ...ask, text: 'hello there' }, context: { threadTs: '1.1' } });
    s.clock.t += 86400000;
    await s.relay.expireStale();
    assert.equal(s.db.getPingRequest(requestId).status, 'open');
    assert.deepEqual(s.log.at(-1), ['update', { channel: 'C1', ts: 'ts-1', text: 'plain still working' }]);
    const result = await reply(s, requestId, { text: 'a day later' });
    assert.equal(result.kind, 'reply');
    assert.equal(s.db.getPingRequest(requestId).status, 'delivered');
  } finally { s.close(); }
});

test('a late reply for an expired request posts as a new message in the stored thread, once', async () => {
  const s = setup();
  try {
    const { requestId } = await s.relay.publishEscalation({ event: { ...ask, text: 'hello there' }, context: { threadTs: '1.1' } });
    s.db.markPingExpired(requestId); // what an older build's timer did
    const result = await reply(s, requestId, { text: 'eight minute answer' });
    assert.equal(result.kind, 'late');
    assert.deepEqual(s.log.at(-1), ['post', { channel: 'C1', thread_ts: '1.1', text: 'eight minute answer' }]);
    // A replay is dropped rather than posted twice.
    const before = s.log.length;
    assert.deepEqual(await reply(s, requestId, { text: 'eight minute answer' }), { kind: 'dropped', reason: 'request' });
    assert.equal(s.log.length, before);
  } finally { s.close(); }
});

test('a late reply for an expired hand-off takes the same path, and a failed late post falls back to the old refusal', async () => {
  const s = setup();
  try {
    const { requestId } = await s.relay.publishEscalation({ event: ask, context: ctx });
    s.db.markPingExpired(requestId);
    const result = await reply(s, requestId, { text: 'result' });
    assert.equal(result.kind, 'late');
    assert.deepEqual(s.log.at(-1), ['post', { channel: 'C1', thread_ts: '1.1', text: 'result' }]);
  } finally { s.close(); }
  const f = setup();
  try {
    const { requestId } = await f.relay.publishEscalation({ event: ask, context: ctx });
    f.db.markPingExpired(requestId);
    f.flags.down = true;
    assert.deepEqual(await reply(f, requestId, { text: 'result' }), { kind: 'dropped', reason: 'request' });
  } finally { f.close(); }
});

test('a delivered request is not answered again by a late reply', async () => {
  const s = setup();
  try {
    const { requestId } = await s.relay.publishEscalation({ event: ask, context: ctx });
    await reply(s, requestId, { text: 'result' });
    const before = s.log.length;
    assert.deepEqual(await reply(s, requestId, { text: 'result' }), { kind: 'dropped', reason: 'request' });
    assert.equal(s.log.length, before);
  } finally { s.close(); }
});

test('if the started line cannot be posted, a plain fallback line is posted and the unavailable reason is kept', async () => {
  const s = setup({ failFirstPost: true });
  try {
    const result = await s.relay.publishEscalation({ event: ask, context: ctx });
    assert.deepEqual(result, { kind: 'unavailable', reason: 'handoff_started_line_failed' });
    const posts = s.log.filter(([kind]) => kind === 'post');
    assert.equal(posts.length, 2);
    assert.deepEqual(posts[1][1], { channel: 'C1', thread_ts: '1.1', text: 'could not start' });
    assert.equal(s.log.some(([kind]) => kind === 'publish'), false);
  } finally { s.close(); }
});

test('an ordinary escalation is unchanged: ack text, no hand-off flag, result edits the ack', async () => {
  const s = setup();
  try {
    const { requestId } = await s.relay.publishEscalation({ event: ask, context: { threadTs: '1.1' } });
    assert.equal(s.log[0][1].text, 'on it');
    assert.equal('handoff' in s.log[1][1], false);
    assert.equal((await reply(s, requestId, { text: 'answer' })).edited, true);
  } finally { s.close(); }
});

test('hand-off is off without a prefix, owner-only, and the prefix may follow a mention', () => {
  const on = { ownerUserId: 'U_OWNER', botUserId: 'U_BOT', handoffPrefix: 'handoff:' };
  assert.equal(isHandoffRequest(ask, { ...on, handoffPrefix: '' }), false);
  assert.equal(isHandoffRequest(ask, on), true);
  assert.equal(isHandoffRequest({ ...ask, text: '<@U_BOT>  HANDOFF: x' }, on), true);
  assert.equal(isHandoffRequest({ ...ask, user: 'U_OTHER' }, on), false);
  assert.equal(isHandoffRequest({ ...ask, text: 'please handoff: x' }, on), false);
});

test('the handler marks the context as a hand-off only for the owner, and leaves the text untouched', async () => {
  const s = setup();
  try {
    const seen = [];
    const deps = { config: s.config, db: s.db, rateLimiter: { allow: () => true },
      relay: { publishEscalation: async (args) => { seen.push(args); return { kind: 'escalation' }; } } };
    await handleEvent({ event: { ...ask, ts: '2.1', text: '<@U_BOT> handoff: do it' }, deps });
    await handleEvent({ event: { ...ask, ts: '2.2', user: 'U_OTHER', text: '<@U_BOT> handoff: do it' }, deps });
    assert.equal(seen[0].context.handoff, true);
    assert.equal(seen[0].event.text, '<@U_BOT> handoff: do it');
    assert.equal('handoff' in seen[1].context, false);
  } finally { s.close(); }
});

test('a hand-off with a first answer opens with that answer, and only then registers the hand-off', async () => {
  const s = setup();
  try {
    const result = await s.relay.publishEscalation({ event: ask, context: { ...ctx, firstAnswer: 'the channel has 3 open threads; two are about billing' } });
    assert.equal(result.kind, 'escalation');
    assert.equal(result.answeredFirst, true);
    // Order: substantive post, then publish. No started line anywhere.
    assert.deepEqual(s.log.map(([kind]) => kind), ['post', 'publish']);
    assert.equal(s.log[0][1].text, 'the channel has 3 open threads; two are about billing');
    assert.notEqual(s.log[0][1].text, 'starting now');
    assert.equal(s.log[0][1].thread_ts, '1.1');
    // The hand-off is registered after the answer: the row was open and un-handed-off when the post went out.
    const row = s.db.getPingRequest(result.requestId);
    assert.ok(row.handed_off_at);
    assert.equal(row.status, 'open');
    assert.equal(s.log[1][1].handoff, true);
    // The answer is never edited into a still-running line, and the result lands as its own message.
    s.clock.t += 600001;
    await s.relay.expireStale();
    assert.equal(s.log.filter(([kind]) => kind === 'update').length, 0);
    await reply(s, result.requestId, { text: 'the full result' });
    assert.deepEqual(s.log.at(-1), ['post', { channel: 'C1', thread_ts: '1.1', text: 'the full result' }]);
    assert.equal(s.db.getPingRequest(result.requestId).status, 'delivered');
  } finally { s.close(); }
});

test('the hand-off is registered only after the first answer has been posted', async () => {
  const s = setup();
  try {
    const seen = [];
    const realMark = s.db.markHandedOff;
    s.db.markHandedOff = (id, at) => { seen.push(s.log.map(([k]) => k)); return realMark(id, at); };
    await s.relay.publishEscalation({ event: ask, context: { ...ctx, firstAnswer: 'quick answer' } });
    assert.deepEqual(seen, [['post']]);
  } finally { s.close(); }
});

test('a failed first answer falls back to the started line; both failing gives the not-started line', async () => {
  const s = setup({ failFirstPost: true });
  try {
    const result = await s.relay.publishEscalation({ event: ask, context: { ...ctx, firstAnswer: 'quick answer' } });
    assert.equal(result.kind, 'escalation');
    assert.equal(result.answeredFirst, undefined);
    assert.equal(s.log[1][1].text, 'starting now');
  } finally { s.close(); }
  const t = setup({ postFails: true });
  try {
    const result = await t.relay.publishEscalation({ event: ask, context: { ...ctx, firstAnswer: 'quick answer' } });
    assert.equal(result.reason, 'handoff_started_line_failed');
    assert.equal(t.log.some(([k]) => k === 'publish'), false);
  } finally { t.close(); }
});

test('a publish failure after a first answer leaves the answer alone and posts the correction as a new message', async () => {
  const s = setup({ publishFails: true });
  try {
    const result = await s.relay.publishEscalation({ event: ask, context: { ...ctx, firstAnswer: 'quick answer' } });
    assert.equal(result.reason, 'handoff_publish_failed');
    assert.equal(s.log.filter(([k]) => k === 'update').length, 0);
    assert.equal(s.log.at(-1)[1].text, 'started, no result');
  } finally { s.close(); }
});

test('interim line: the caller\'s own line is posted before any read, hand-off registration or publish', async () => {
  const s = setup();
  try {
    const order = [];
    const mark = (name) => { const real = s.db[name]; s.db[name] = (...a) => { order.push(name); return real.apply(s.db, a); }; };
    ['createPingRequest', 'getPingRequest', 'isThreadTracked', 'markAckPosted', 'markHandedOff', 'markPingPublished'].forEach((n) => s.db[n] && mark(n));
    const result = await s.relay.publishEscalation({ event: ask, context: { ...ctx, interimLine: 'looking into it', firstAnswer: 'quick answer' } });
    assert.equal(result.kind, 'escalation');
    assert.equal(order[0], 'createPingRequest'); // nothing touched the db before the post...
    assert.equal(s.log[0][0], 'post');
    assert.equal(s.log[0][1].text, 'looking into it'); // ...and the first post is the interim line
    assert.notEqual(s.log[0][1].text, 'starting now');
    assert.notEqual(s.log[0][1].text, 'on it');
    // interim, then first answer, then publish; the result is a separate later message.
    assert.deepEqual(s.log.map(([k, m]) => k === 'post' ? m.text : k), ['looking into it', 'quick answer', 'publish']);
    assert.ok(order.indexOf('markHandedOff') > order.indexOf('createPingRequest'));
    assert.equal(s.log.filter(([k]) => k === 'update').length, 0);
  } finally { s.close(); }
});

test('interim line: it is posted before the db is read or written at all', async () => {
  const s = setup();
  try {
    const touched = [];
    const posts = [];
    for (const name of ['createPingRequest', 'getPingRequest', 'markAckPosted', 'markHandedOff']) {
      const real = s.db[name];
      s.db[name] = (...a) => { touched.push([name, posts.length]); return real.apply(s.db, a); };
    }
    const origLog = s.log.push.bind(s.log);
    s.log.push = (entry) => { if (entry[0] === 'post') posts.push(entry[1].text); return origLog(entry); };
    await s.relay.publishEscalation({ event: ask, context: { ...ctx, interimLine: 'starting on it' } });
    assert.ok(touched.length > 0);
    assert.ok(touched.every(([, postsSoFar]) => postsSoFar >= 1), 'interim posted before any db access');
    assert.equal(posts[0], 'starting on it');
    assert.equal(posts.length, 1); // no second default ack
  } finally { s.close(); }
});

test('interim line: a plain (non-hand-off) request uses the caller\'s line instead of the ack text', async () => {
  const s = setup();
  try {
    const result = await s.relay.publishEscalation({ event: ask, context: { threadTs: '1.1', interimLine: 'looking for it' } });
    assert.equal(s.log[0][1].text, 'looking for it');
    assert.equal(s.log.filter(([k]) => k === 'post').length, 1);
    assert.equal(s.db.getPingRequest(result.requestId).ack_ts, 'ts-1');
  } finally { s.close(); }
});

test('interim line: the default text still applies when none is supplied (blank counts as none)', async () => {
  const s = setup();
  try {
    await s.relay.publishEscalation({ event: ask, context: { threadTs: '1.1', interimLine: '   ' } });
    assert.equal(s.log[0][1].text, 'on it');
    await s.relay.publishEscalation({ event: { ...ask, ts: '2.2' }, context: { threadTs: '2.2', handoff: true } });
    assert.equal(s.log.filter(([k]) => k === 'post').at(-1)[1].text, 'starting now');
  } finally { s.close(); }
});

test('interim line: handleEvent forwards it to the relay for every request', async () => {
  const s = setup();
  try {
    const seen = [];
    const deps = { config: s.config, db: s.db, rateLimiter: { allow: () => true },
      relay: { publishEscalation: async (args) => { seen.push(args); return { kind: 'escalation' }; } } };
    await handleEvent({ event: { ...ask, ts: '3.1', text: '<@U_BOT> hi' }, deps, interimLine: 'on it' });
    await handleEvent({ event: { ...ask, ts: '3.2', text: '<@U_BOT> hi' }, deps });
    assert.equal(seen[0].context.interimLine, 'on it');
    assert.equal('interimLine' in seen[1].context, false);
  } finally { s.close(); }
});

test('interim line: a failed interim post falls back to the default text so the hand-off still starts', async () => {
  const s = setup({ failFirstPost: true });
  try {
    const result = await s.relay.publishEscalation({ event: ask, context: { ...ctx, interimLine: 'looking' } });
    assert.equal(result.kind, 'escalation');
    assert.equal(s.log[1][1].text, 'starting now');
  } finally { s.close(); }
});
