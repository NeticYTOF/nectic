import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';

test('threads, processed events, ping requests and mail dedupe persist', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nectic-db-'));
  const db = openDb(join(dir, 'nectic.db'));
  try {
    assert.equal(db.isThreadTracked('C1', '1.1'), false);
    db.trackThread('C1', '1.1', '1.1');
    assert.equal(db.isThreadTracked('C1', '1.1'), true);
    db.updateThreadLastSeen('2.2', 'C1', '1.1');
    assert.equal(db.getThreads()[0].last_seen_ts, '2.2');

    assert.equal(db.isProcessed('C1', '1.1'), false);
    db.markProcessed('C1', '1.1');
    db.markProcessed('C1', '1.1');
    assert.equal(db.isProcessed('C1', '1.1'), true);

    db.createPingRequest({
      requestId: 'req1', channelId: 'C1', threadTs: '1.1', requester: 'U1',
      workspace: 'W1', question: 'ship it?', sentAt: 100
    });
    assert.equal(db.getPingRequest('req1').status, 'open');
    db.markPingDelivered('req1', 287);
    assert.equal(db.getPingRequest('req1').round_trip_ms, 287);

    assert.equal(db.markMailSeen('mid1'), true);
    assert.equal(db.markMailSeen('mid1'), false);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
