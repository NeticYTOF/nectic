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
  round_trip_ms INTEGER,
  publish_ms INTEGER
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
    mailSeen: db.prepare('INSERT OR IGNORE INTO mail_seen (message_id, received_at) VALUES (?, ?)')
  };

  return {
    close: () => db.close(),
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
    getPingRequest: (requestId) => stmts.pingGet.get(requestId),
    markPingDelivered: (requestId, latencyMs) => stmts.pingDone.run(latencyMs, requestId),
    markPingPublished: (requestId, latencyMs) => stmts.pingPublished.run(latencyMs, requestId),
    markMailSeen: (messageId) => stmts.mailSeen.run(messageId, Date.now()).changes > 0
  };
}
