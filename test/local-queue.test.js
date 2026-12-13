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
  const out = spawnSync(py, ['-I', '-c', SCRIPT, 'src/local-queue.py', 'file:' + file.replace(/\\/g, '/') + '?mode=ro'], { encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  return JSON.parse(out.stdout.trim().split('\n').pop());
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
      db.markPingPublished(id, -1);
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
