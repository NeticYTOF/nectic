import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { createRelay } from '../src/relay.js';
import { loadConfig } from '../src/config.js';

function setup({ updateFails = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'nectic-stream-close-'));
  const db = openDb(join(dir, 'nectic.db'));
  const clock = { t: 1000 };
  const posted = [];
  const updated = [];
  let n = 0;
  const config = {
    ownerUserId: 'U_OWNER', workspace: 'W1', relaySharedSecret: 's3cr3t', relayExpectedFrom: 'r@example.com',
    ntfyUrl: 'https://ntfy.sh', ntfyTopic: 'topic', streamIdleMs: 900000, noticeIntervalMs: 300000
  };
  const relay = createRelay({
    db, config,
    client: { chat: {
      postMessage: async (m) => { posted.push(m); return { ok: true, ts: 'ts-' + (++n) }; },
      update: async (m) => { updated.push(m); if (updateFails) throw new Error('message_not_found'); return { ok: true }; }
    } },
    rateLimiter: { allowPublish: () => true },
    publish: async () => ({ latencyMs: 5 }),
    now: () => clock.t
  });
  return { db, relay, config, posted, updated, clock, close: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}
const event = { user: 'U_OWNER', channel: 'C1', ts: '1.1', text: 'compare the three vendors on price and uptime' };
const piece = (s, id, sequence, final, text) => s.relay.postReply({
  requestId: id, text, sequence, final, secret: 's3cr3t', from: 'r@example.com'
});
const MIN = 60000;

test('the idle threshold is config and defaults to 15 minutes', () => {
  const base = { NTFY_TOPIC: 't', RELAY_SHARED_SECRET: 's' };
  assert.equal(loadConfig(base, { requireSlack: false }).streamIdleMs, 15 * MIN);
  assert.equal(loadConfig({ ...base, STREAM_IDLE_CLOSE_MS: '60000' }, { requireSlack: false }).streamIdleMs, 60000);
});

test('a zombie stream gets exactly one closing piece, marked final, and a late real piece is refused', async () => {
  const s = setup();
  try {
    const { requestId } = await s.relay.publishEscalation({ event, context: { threadTs: '1.1' } });
    assert.equal((await piece(s, requestId, 0, false, 'vendor a: cheapest')).kind, 'reply');
    s.clock.t += 16 * MIN;
    await s.relay.expireStale();
    const closing = s.posted.slice(1);
    assert.equal(closing.length, 1);
    assert.equal(closing[0].thread_ts, '1.1');
    assert.equal(s.db.getReplyStream(requestId).state, 'done');
    assert.equal(s.db.getPingRequest(requestId).status, 'delivered');
    // Again, much later: nothing more.
    s.clock.t += 5 * 86400000;
    await s.relay.expireStale();
    await s.relay.closeStaleStreams();
    assert.equal(s.posted.length, 2);
    const late = await piece(s, requestId, 1, true, 'too late');
    assert.notEqual(late.kind, 'reply');
    assert.equal(s.posted.length, 2);
  } finally { s.close(); }
});

test('a live stream is untouched: a new piece resets the clock and the final piece is not followed by a closing one', async () => {
  const s = setup();
  try {
    const { requestId } = await s.relay.publishEscalation({ event, context: { threadTs: '1.1' } });
    await piece(s, requestId, 0, false, 'one');
    s.clock.t += 14 * MIN;
    await piece(s, requestId, 1, false, 'two');
    s.clock.t += 14 * MIN;
    await s.relay.expireStale();
    assert.equal(s.posted.length, 2);
    assert.equal(s.db.getReplyStream(requestId).state, 'ready');
    await piece(s, requestId, 2, true, 'three');
    const count = s.posted.length;
    s.clock.t += 2 * 86400000;
    await s.relay.expireStale();
    assert.equal(s.posted.length, count);
  } finally { s.close(); }
});

test('a stream inside the threshold is untouched, and the threshold follows config', async () => {
  const s = setup();
  try {
    const { requestId } = await s.relay.publishEscalation({ event, context: { threadTs: '1.1' } });
    await piece(s, requestId, 0, false, 'one');
    s.clock.t += 15 * MIN; // exactly at the threshold is still inside it
    await s.relay.closeStaleStreams();
    assert.equal(s.posted.length, 1);
    assert.equal(s.db.getReplyStream(requestId).state, 'ready');
    s.config.streamIdleMs = 5 * MIN;
    await s.relay.closeStaleStreams();
    assert.equal(s.posted.length, 2);
  } finally { s.close(); }
});

test('the closing piece says where it got to, names what the partial answer does not cover, and is not an apology', async () => {
  const s = setup();
  try {
    const { requestId } = await s.relay.publishEscalation({ event, context: { threadTs: '1.1' } });
    await piece(s, requestId, 0, false, 'vendor a: cheapest');
    await piece(s, requestId, 1, false, 'vendor b: fastest');
    s.clock.t += 20 * MIN;
    await s.relay.closeStaleStreams();
    const text = s.posted.at(-1).text;
    assert.match(text, /^that is where it got to\./);
    assert.match(text, /partial answer, 2 pieces/);
    assert.match(text, /does not cover the rest of what you asked \(compare the three vendors on price and uptime\)/);
    assert.doesNotMatch(text, /sorry|apolog|unfortunately|unable|could not|can't|cannot|limit|timed out|ran out/i);
  } finally { s.close(); }
});

test('a stream with no piece posted closes with plain words and no partial-answer claim', async () => {
  const s = setup();
  try {
    const { requestId } = await s.relay.publishEscalation({ event, context: { threadTs: '1.1' } });
    // A sequence-0 piece whose outcome was never confirmed leaves the stream claimed.
    s.db.claimReplySequence(requestId, 0, 'x', s.clock.t);
    s.clock.t += 16 * MIN;
    await s.relay.closeStaleStreams();
    assert.equal(s.updated.length, 1);
    assert.match(s.updated[0].text, /^that is where it got to\. no answer came through/);
    assert.doesNotMatch(s.updated[0].text, /partial/);
    assert.equal(s.db.getReplyStream(requestId).state, 'done');
  } finally { s.close(); }
});

test('the still-running heartbeat stops at the cap even when its edit keeps failing', async () => {
  const s = setup({ updateFails: true });
  try {
    await s.relay.publishEscalation({ event, context: { threadTs: '1.1' } });
    for (let i = 0; i < 12; i += 1) { s.clock.t += 300001; await s.relay.expireStale(); }
    assert.equal(s.updated.length, 4);
  } finally { s.close(); }
});

test('the closing line quotes the question with mentions stripped, and cuts at 160 after stripping', async () => {
  const s = setup();
  try {
    const q = '<@U123ABC> <!channel> <!here> <!everyone> <#C0123|general> <#C0456> ' + 'x'.repeat(150) + ' <@W999>';
    const { requestId } = await s.relay.publishEscalation({ event: { ...event, text: q }, context: { threadTs: '1.1' } });
    await piece(s, requestId, 0, false, 'one');
    s.clock.t += 16 * MIN;
    await s.relay.closeStaleStreams();
    const text = s.posted.at(-1).text;
    assert.doesNotMatch(text, /<[@!#]|U123ABC|W999|channel>|@here|@everyone/);
    assert.match(text, /\(x{150}\)/);
    const long = '<@U123ABC> <!channel> ' + 'y'.repeat(200);
    const second = await s.relay.publishEscalation({ event: { ...event, ts: '2.2', text: long }, context: { threadTs: '2.2' } });
    await piece(s, second.requestId, 0, false, 'one');
    s.clock.t += 16 * MIN;
    await s.relay.closeStaleStreams();
    assert.match(s.posted.at(-1).text, new RegExp('\\(y{157}\\.\\.\\.\\)'));
  } finally { s.close(); }
});

test('a closing piece claimed but never confirmed is committed final without posting once the claim is older than twice the idle threshold', async () => {
  const s = setup();
  try {
    const { requestId } = await s.relay.publishEscalation({ event, context: { threadTs: '1.1' } });
    await piece(s, requestId, 0, false, 'one');
    s.clock.t += 16 * MIN;
    // The closing post goes out but its confirmation is lost: the commit fails and the claim stays.
    const realCommit = s.db.commitReplySequence;
    s.db.commitReplySequence = () => { throw new Error('lost'); };
    await s.relay.closeStaleStreams();
    s.db.commitReplySequence = realCommit;
    assert.equal(s.posted.length, 2);
    assert.equal(s.db.getReplyStream(requestId).state, 'posting');
    // Still inside twice the threshold: left alone.
    s.clock.t += 29 * MIN;
    await s.relay.closeStaleStreams();
    assert.equal(s.db.getReplyStream(requestId).state, 'posting');
    // Past it: committed final, nothing posted.
    s.clock.t += 2 * MIN;
    await s.relay.closeStaleStreams();
    assert.equal(s.posted.length, 2);
    assert.equal(s.db.getReplyStream(requestId).state, 'done');
    assert.equal(s.db.getPingRequest(requestId).status, 'delivered');
    await s.relay.closeStaleStreams();
    assert.equal(s.posted.length, 2);
  } finally { s.close(); }
});
