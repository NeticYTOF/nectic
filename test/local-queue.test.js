import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../src/db.js';

const py = ['python', 'python3'].find((name) => spawnSync(name, ['-c', '1']).status === 0);
const SCRIPT = `
import runpy, sys, json
m = runpy.run_path(sys.argv[1], run_name='local_queue')
r = m['read_one'](db_uri=sys.argv[2], ids=('U_OWNER', 'W1'), wait_seconds=0.6)
print(json.dumps(r and r['request_id']))
`;

function poll(file) {
  const out = spawnSync(py, ['-I', '-c', SCRIPT, 'src/local-queue.py', 'file:' + file.replace(/\\/g, '/') + '?mode=rw'], { encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  return JSON.parse(out.stdout.trim().split('\n').pop());
}
function pollFull(file) {
  const out = spawnSync(py, ['-I', '-c', SCRIPT.replace("print(json.dumps(r and r['request_id']))", 'print(json.dumps(r))'), 'src/local-queue.py', 'file:' + file.replace(/\\/g, '/') + '?mode=rw'], { encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  return JSON.parse(out.stdout.trim().split('\n').pop());
}
function withDb(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'nectic-queue-'));
  const file = join(dir, 'nectic.db');
  const db = openDb(file);
  const open = (id, { ack = true, sentAt = Date.now(), handoff = false, publishMs = 42 } = {}) => {
    db.createPingRequest({ requestId: id, channelId: 'C1', threadTs: '1.1', messageTs: '1.1', requester: 'U_OWNER', workspace: 'W1', question: 'q', sentAt });
    if (ack) db.markAckPosted(id, 'ack-' + id);
    if (handoff) db.markHandedOff(id, sentAt);
    if (publishMs !== null) db.markPingPublished(id, publishMs);
  };
  try { return fn({ db, file, open }); } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
}

test('the queue poll never returns a request that already has an answer or one in flight', { skip: !py && 'python not available' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'nectic-queue-'));
  const file = join(dir, 'nectic.db');
  const db = openDb(file);
  try {
    const now = Date.now();
    const open = (id) => {
      db.createPingRequest({ requestId: id, channelId: 'C1', threadTs: '1.1', messageTs: '1.1', requester: 'U_OWNER', workspace: 'W1', question: 'q', sentAt: now });
      db.markAckPosted(id, 'ack-' + id);
      db.markPingPublished(id, 42);
    };
    // Ordered by request id, so any answered row would be picked ahead of z-fresh.
    for (const id of ['a-final', 'b-partial', 'c-legacy', 'z-fresh']) open(id);
    db.claimReplySequence('a-final', 0, 'f', now);
    db.commitReplySequence('a-final', 0, true, now);
    db.claimReplySequence('b-partial', 0, 'f', now);
    db.commitReplySequence('b-partial', 0, false, now);
    db.claimLegacyReply('c-legacy');
    // The final piece closes the request in the same transaction; force the bad state the poll must survive.
    const raw = new DatabaseSync(file);
    raw.exec("UPDATE ping_requests SET status = 'open' WHERE request_id = 'a-final'");
    raw.close();
    assert.equal(poll(file), 'z-fresh');
    db.markPingDelivered('z-fresh', 1);
    assert.equal(poll(file), null);
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('claim on read: a request that is handed out is not handed out again, so a stuck one cannot starve newer ones', { skip: !py && 'python not available' }, () => {
  withDb(({ db, file, open }) => {
    open('old-stuck', { sentAt: 1000 });
    open('newer', { sentAt: 2000 });
    assert.equal(poll(file), 'old-stuck');
    // The stuck request never gets answered; the next read still moves on.
    assert.equal(poll(file), 'newer');
    assert.equal(poll(file), null);
    // The claim must not be the legacy claim: that would make postReply refuse the answer.
    assert.equal(db.hasLegacyReplyClaim('old-stuck'), false);
  });
});

test('a claim from a reader that died is retaken after the lease; a live one is not', { skip: !py && 'python not available' }, () => {
  withDb(({ db, file, open }) => {
    open('r1');
    assert.equal(poll(file), 'r1');
    assert.equal(poll(file), null);
    const raw = new DatabaseSync(file);
    raw.exec('UPDATE reader_claims SET claimed_at = claimed_at - 700000');
    raw.close();
    assert.equal(poll(file), 'r1');
  });
});

test('a failed hand-out releases the claim', { skip: !py && 'python not available' }, () => {
  withDb(({ file, open }) => {
    open('r1');
    const script = `
import runpy, sys
m = runpy.run_path(sys.argv[1], run_name='local_queue')
def boom(*a): raise RuntimeError('boom')
m['read_one'].__globals__['verified_owner'] = boom
try: m['read_one'](db_uri=sys.argv[2], ids=('U_OWNER', 'W1'), wait_seconds=0.6)
except RuntimeError: print('failed')
`;
    const out = spawnSync(py, ['-I', '-c', script, 'src/local-queue.py', 'file:' + file.replace(/\\/g, '/') + '?mode=rw'], { encoding: 'utf8' });
    assert.match(out.stdout, /failed/, out.stderr);
    assert.equal(poll(file), 'r1');
  });
});

test('answer-first: a hand-off with no ack_ts is served, and is owner-verified', { skip: !py && 'python not available' }, () => {
  withDb(({ file, open }) => {
    open('plain-no-ack', { ack: false, sentAt: 1000 });
    open('answer-first', { ack: false, handoff: true, sentAt: 2000 });
    const got = pollFull(file);
    assert.equal(got.request_id, 'answer-first');
    assert.equal(got.owner_verified, true);
    assert.equal(poll(file), null);
  });
});

test('a row with a real publish latency is served and marked published; one with no real latency is not served', { skip: !py && 'python not available' }, () => {
  withDb(({ file, open }) => {
    open('never-published', { publishMs: null, sentAt: 1000 });
    open('old-sentinel', { publishMs: -1, sentAt: 1500 });
    open('zero-latency', { publishMs: 0, sentAt: 2000 });
    open('real-latency', { publishMs: 731, sentAt: 3000 });
    const first = pollFull(file);
    assert.equal(first.request_id, 'zero-latency');
    assert.equal(first.owner_verified, true);
    const second = pollFull(file);
    assert.equal(second.request_id, 'real-latency');
    assert.equal(second.owner_verified, true);
    assert.equal(poll(file), null);
  });
});
