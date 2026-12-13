import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS threads (
  channel_id TEXT NOT NULL,
  thread_ts TEXT NOT NULL,
  last_seen_ts TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (channel_id, thread_ts)
);
CREATE TABLE IF NOT EXISTS processed (
  channel_id TEXT NOT NULL,
  ts TEXT NOT NULL,
  PRIMARY KEY (channel_id, ts)
);
CREATE TABLE IF NOT EXISTS ping_requests (
  request_id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  thread_ts TEXT NOT NULL,
  message_ts TEXT NOT NULL DEFAULT '',
  requester TEXT NOT NULL,
  workspace TEXT NOT NULL,
  question TEXT NOT NULL,
  sent_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  ack_ts TEXT,
  round_trip_ms INTEGER,
  publish_ms INTEGER
);
CREATE TABLE IF NOT EXISTS reply_stream (
  request_id TEXT PRIMARY KEY,
  next_sequence INTEGER NOT NULL,
  state TEXT NOT NULL,
  pending_fingerprint TEXT,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS legacy_reply_claims (request_id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS reply_relocation (
  request_id TEXT PRIMARY KEY,
  dm_channel TEXT,
  root_ts TEXT
);
CREATE TABLE IF NOT EXISTS channel_welcome (
  team_id TEXT NOT NULL, channel_id TEXT NOT NULL, user_id TEXT NOT NULL,
  claimed_at INTEGER NOT NULL, state TEXT NOT NULL, message_ts TEXT,
  PRIMARY KEY (team_id, channel_id, user_id)
);
CREATE TABLE IF NOT EXISTS mail_seen (
  message_id TEXT PRIMARY KEY,
  received_at INTEGER NOT NULL
);
`;

export function openDb(file = 'data/nectic.db') {
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  const columns = db.prepare('PRAGMA table_info(ping_requests)').all().map((row) => row.name);
  if (!columns.includes('message_ts')) db.exec('ALTER TABLE ping_requests ADD COLUMN message_ts TEXT');
  if (!columns.includes('publish_ms')) db.exec('ALTER TABLE ping_requests ADD COLUMN publish_ms INTEGER');
  if (!columns.includes('ack_ts')) db.exec('ALTER TABLE ping_requests ADD COLUMN ack_ts TEXT');
  if (!columns.includes('handed_off_at')) db.exec('ALTER TABLE ping_requests ADD COLUMN handed_off_at INTEGER');
  if (!columns.includes('last_notice_at')) db.exec('ALTER TABLE ping_requests ADD COLUMN last_notice_at INTEGER');
  if (!columns.includes('notice_count')) db.exec('ALTER TABLE ping_requests ADD COLUMN notice_count INTEGER NOT NULL DEFAULT 0');
  if (!columns.includes('notice_final')) db.exec('ALTER TABLE ping_requests ADD COLUMN notice_final INTEGER NOT NULL DEFAULT 0');

  const stmts = {
    processedGet: db.prepare('SELECT 1 FROM processed WHERE channel_id = ? AND ts = ?'),
    processedPut: db.prepare('INSERT OR IGNORE INTO processed (channel_id, ts) VALUES (?, ?)'),
    threadGet: db.prepare('SELECT 1 FROM threads WHERE channel_id = ? AND thread_ts = ?'),
    threadPut: db.prepare(`INSERT INTO threads (channel_id, thread_ts, last_seen_ts, created_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(channel_id, thread_ts) DO UPDATE SET last_seen_ts = excluded.last_seen_ts`),
    threadUpdate: db.prepare('UPDATE threads SET last_seen_ts = ? WHERE channel_id = ? AND thread_ts = ?'),
    threadsAll: db.prepare('SELECT channel_id, thread_ts, last_seen_ts FROM threads'),
    pingPut: db.prepare(`INSERT INTO ping_requests
      (request_id, channel_id, thread_ts, message_ts, requester, workspace, question, sent_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
    pingGet: db.prepare('SELECT * FROM ping_requests WHERE request_id = ?'),
    pingPublished: db.prepare('UPDATE ping_requests SET publish_ms = ? WHERE request_id = ?'),
    pingDone: db.prepare("UPDATE ping_requests SET status = 'delivered', round_trip_ms = ? WHERE request_id = ?"),
    pingAck: db.prepare('UPDATE ping_requests SET ack_ts = ? WHERE request_id = ?'),
    pingExpire: db.prepare("UPDATE ping_requests SET status = 'expired' WHERE request_id = ?"),
    // Open requests whose last sign of life (a still-running line, else the hand-off, else the send)
    // is older than the cutoff. Used only to refresh the bubble; nothing here closes a request.
    pingQuiet: db.prepare(`SELECT p.* FROM ping_requests p LEFT JOIN reply_stream s USING(request_id)
      WHERE p.status = 'open' AND p.ack_ts IS NOT NULL AND p.ack_ts != '' AND p.notice_final = 0
      AND COALESCE(p.last_notice_at, p.handed_off_at, p.sent_at) < ?
      AND s.request_id IS NULL AND NOT EXISTS
        (SELECT 1 FROM legacy_reply_claims l WHERE l.request_id = p.request_id)`),
    pingNotice: db.prepare('UPDATE ping_requests SET last_notice_at = ?, notice_count = notice_count + 1, notice_final = ? WHERE request_id = ?'),
    pingHandoff: db.prepare('UPDATE ping_requests SET handed_off_at = ? WHERE request_id = ?'),
    legacyClaim: db.prepare('INSERT OR IGNORE INTO legacy_reply_claims (request_id) VALUES (?)'),
    legacyHeld: db.prepare('SELECT 1 FROM legacy_reply_claims WHERE request_id = ?'),
    legacyRelease: db.prepare('DELETE FROM legacy_reply_claims WHERE request_id = ?'),
    relocationGet: db.prepare('SELECT * FROM reply_relocation WHERE request_id = ?'),
    relocationStart: db.prepare('INSERT OR IGNORE INTO reply_relocation (request_id) VALUES (?)'),
    relocationChannel: db.prepare('UPDATE reply_relocation SET dm_channel = ? WHERE request_id = ? AND dm_channel IS NULL'),
    relocationRoot: db.prepare('UPDATE reply_relocation SET root_ts = ? WHERE request_id = ? AND root_ts IS NULL'),
    streamGet: db.prepare('SELECT * FROM reply_stream WHERE request_id = ?'),
    streamStart: db.prepare(`INSERT OR IGNORE INTO reply_stream
      (request_id, next_sequence, state, pending_fingerprint, updated_at) VALUES (?, 0, 'posting', ?, ?)`),
    streamClaim: db.prepare(`UPDATE reply_stream SET state = 'posting', pending_fingerprint = ?, updated_at = ?
      WHERE request_id = ? AND next_sequence = ? AND state = 'ready'`),
    streamRelease: db.prepare(`UPDATE reply_stream SET state = 'ready', pending_fingerprint = NULL, updated_at = ?
      WHERE request_id = ? AND state = 'posting' AND next_sequence = ? AND pending_fingerprint = ?`),
    streamCommit: db.prepare(`UPDATE reply_stream SET state = ?, next_sequence = next_sequence + 1,
      pending_fingerprint = NULL, updated_at = ? WHERE request_id = ? AND state = 'posting' AND next_sequence = ?`),
    // Streams that never sent a final piece and have been quiet since the cutoff, on a still-open request.
    streamStale: db.prepare(`SELECT s.* FROM reply_stream s JOIN ping_requests p USING(request_id)
      WHERE s.state != 'done' AND p.status = 'open' AND s.updated_at < ? ORDER BY s.updated_at, s.request_id`),
    streamTakeover: db.prepare(`UPDATE reply_stream SET state = 'posting', pending_fingerprint = ?, updated_at = ?
      WHERE request_id = ? AND next_sequence = ? AND state IN ('ready', 'posting') AND updated_at < ?`),
    welcomeGet: db.prepare('SELECT state FROM channel_welcome WHERE team_id = ? AND channel_id = ? AND user_id = ?'),
    welcomeClaim: db.prepare(`INSERT OR IGNORE INTO channel_welcome (team_id, channel_id, user_id, claimed_at, state)
      VALUES (?, ?, ?, ?, 'posting')`),
    welcomeConfirm: db.prepare(`UPDATE channel_welcome SET message_ts = ?, state = 'accepted'
      WHERE team_id = ? AND channel_id = ? AND user_id = ? AND state = 'posting'`),
    welcomeRelease: db.prepare(`DELETE FROM channel_welcome WHERE team_id = ? AND channel_id = ?
      AND user_id = ? AND state = 'posting'`),
    mailSeen: db.prepare('INSERT OR IGNORE INTO mail_seen (message_id, received_at) VALUES (?, ?)')
  };

  return {
    close: () => db.close(),
    getChannelWelcome: (...key) => stmts.welcomeGet.get(...key),
    claimChannelWelcome: (...args) => stmts.welcomeClaim.run(...args).changes === 1,
    confirmChannelWelcome: (team, channel, user, ts) => stmts.welcomeConfirm.run(ts, team, channel, user),
    releaseChannelWelcome: (...key) => stmts.welcomeRelease.run(...key),
    isProcessed: (channelId, ts) => Boolean(stmts.processedGet.get(channelId, ts)),
    markProcessed: (channelId, ts) => stmts.processedPut.run(channelId, ts),
    isThreadTracked: (channelId, threadTs) => Boolean(stmts.threadGet.get(channelId, threadTs)),
    trackThread: (channelId, threadTs, lastSeenTs = threadTs) =>
      stmts.threadPut.run(channelId, threadTs, lastSeenTs, Date.now()),
    updateThreadLastSeen: (lastSeenTs, channelId, threadTs) =>
      stmts.threadUpdate.run(lastSeenTs, channelId, threadTs),
    getThreads: () => stmts.threadsAll.all(),
    createPingRequest: ({ requestId, channelId, threadTs, messageTs, requester, workspace, question, sentAt }) =>
      stmts.pingPut.run(requestId, channelId, threadTs, messageTs, requester, workspace, question, sentAt),
    getReplyRelocation: (id) => stmts.relocationGet.get(id),
    startReplyRelocation: (id) => stmts.relocationStart.run(id),
    setReplyRelocationChannel: (id, channel) => stmts.relocationChannel.run(channel, id),
    claimLegacyReply: (id) => stmts.legacyClaim.run(id).changes === 1,
    hasLegacyReplyClaim: (id) => Boolean(stmts.legacyHeld.get(id)),
    releaseLegacyReply: (id) => stmts.legacyRelease.run(id),
    getReplyStream: (requestId) => stmts.streamGet.get(requestId),
    claimReplySequence: (requestId, sequence, fingerprint, now) => {
      const found = stmts.streamGet.get(requestId);
      if (!found && sequence === 0) return stmts.streamStart.run(requestId, fingerprint, now).changes === 1;
      return stmts.streamClaim.run(fingerprint, now, requestId, sequence).changes === 1;
    },
    getStaleReplyStreams: (cutoffMs) => stmts.streamStale.all(cutoffMs),
    claimStaleReplyStream: (requestId, sequence, fingerprint, now, cutoffMs) =>
      stmts.streamTakeover.run(fingerprint, now, requestId, sequence, cutoffMs).changes === 1,
    releaseReplySequence: (id, seq, fingerprint, now) => stmts.streamRelease.run(now, id, seq, fingerprint),
    commitReplySequence: (requestId, sequence, final, now, relocationRoot) => {
      db.exec('BEGIN');
      try {
        if (stmts.streamCommit.run(final ? 'done' : 'ready', now, requestId, sequence).changes !== 1) {
          throw new Error('Reply sequence was not claimed');
        }
        if (relocationRoot && stmts.relocationRoot.run(relocationRoot, requestId).changes !== 1) {
          throw new Error('Relocated root was not recorded');
        }
        if (final) {
          const request = stmts.pingGet.get(requestId);
          stmts.pingDone.run(now - request.sent_at, requestId);
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    getPingRequest: (requestId) => stmts.pingGet.get(requestId),
    markPingDelivered: (requestId, latencyMs) => stmts.pingDone.run(latencyMs, requestId),
    markPingPublished: (requestId, latencyMs) => stmts.pingPublished.run(latencyMs, requestId),
    markAckPosted: (requestId, ackTs) => stmts.pingAck.run(ackTs, requestId),
    markHandedOff: (requestId, at) => stmts.pingHandoff.run(at, requestId),
    markNoticePosted: (requestId, at, final = false) => stmts.pingNotice.run(at, final ? 1 : 0, requestId),
    markPingExpired: (requestId) => stmts.pingExpire.run(requestId),
    getQuietOpenPings: (cutoffMs) => stmts.pingQuiet.all(cutoffMs),
    markMailSeen: (messageId) => stmts.mailSeen.run(messageId, Date.now()).changes > 0
  };
}
