export function createOwnerNoticeLedger(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS proactive_owner_dm (
    digest TEXT PRIMARY KEY, sent_at INTEGER NOT NULL, state TEXT NOT NULL, slack_ts TEXT
  )`);
  const find = db.prepare('SELECT state FROM proactive_owner_dm WHERE digest = ?');
  const last = db.prepare('SELECT MAX(sent_at) AS sent_at FROM proactive_owner_dm');
  const insert = db.prepare("INSERT INTO proactive_owner_dm (digest, sent_at, state) VALUES (?, ?, 'posting')");
  const remove = db.prepare("DELETE FROM proactive_owner_dm WHERE digest = ? AND state = 'posting'");
  const confirm = db.prepare("UPDATE proactive_owner_dm SET state = 'sent', slack_ts = ? WHERE digest = ? AND state = 'posting'");
  return {
    claim(digest, now, interval) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const previous = find.get(digest)?.state;
        const lastTime = last.get().sent_at;
        const state = previous === 'sent' ? 'duplicate' : previous ? 'delivery_unverified'
          : lastTime !== null && now - lastTime < interval ? 'rate_limited' : 'reserved';
        if (state === 'reserved') insert.run(digest, now);
        db.exec('COMMIT');
        return state;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    release(digest) { remove.run(digest); },
    confirm(digest, ts) { confirm.run(ts, digest); }
  };
}
