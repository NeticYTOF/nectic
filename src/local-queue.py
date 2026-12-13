import json, os, sqlite3, sys, time
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from owner_context import verified_owner
DB_URI='file:/root/nectic/data/nectic.db?mode=rw'
# A handed-out request is leased to the reader this long; a reader that dies mid-hand-out frees it after.
CLAIM_LEASE_MS=600000
ENV_PATH=Path('/root/nectic/.env')
def identity(path=ENV_PATH):
    d={}
    try:
        for line in path.read_text().splitlines():
            if '=' in line and not line.lstrip().startswith('#'):
                k,v=line.split('=',1)
                if k.strip() in ('OWNER_SLACK_USER_ID','SLACK_WORKSPACE'): d[k.strip()]=v.strip().strip('\"').strip("'")
    except OSError: pass
    return os.environ.get('OWNER_SLACK_USER_ID') or d.get('OWNER_SLACK_USER_ID',''), os.environ.get('SLACK_WORKSPACE') or d.get('SLACK_WORKSPACE','')
def pending(db, now):
    # Never hand out a request that already has an answer or one in flight: any reply_stream row
    # (done, or a partial stream still being posted) and any legacy claim (posted, or unverified
    # after a lost response) mean a person may already have been answered. There is no age cutoff: requests no longer expire, so an old open one is still served.
    return db.execute("SELECT p.request_id,p.question,p.requester,p.workspace,p.publish_ms,p.ack_ts,p.handed_off_at FROM ping_requests p WHERE p.status='open' AND p.publish_ms IS NOT NULL AND p.publish_ms>=0 AND ((p.ack_ts IS NOT NULL AND p.ack_ts!='') OR p.handed_off_at IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM reply_stream s WHERE s.request_id=p.request_id) AND NOT EXISTS (SELECT 1 FROM legacy_reply_claims l WHERE l.request_id=p.request_id) AND NOT EXISTS (SELECT 1 FROM reader_claims c WHERE c.request_id=p.request_id AND c.claimed_at>?) ORDER BY p.sent_at,p.request_id LIMIT 1",(now-CLAIM_LEASE_MS,)).fetchone()
def claim(db, rid, now):
    # Claim on read, so a request that is stuck behind the reader cannot be handed out again and starve everything newer.
    # Deliberately NOT legacy_reply_claims: a held legacy claim makes postReply refuse the answer (delivery_unverified).
    # A stale claim (dead reader) is taken over; changes==1 means this reader won it.
    cur=db.execute("INSERT INTO reader_claims (request_id,claimed_at) VALUES (?,?) ON CONFLICT(request_id) DO UPDATE SET claimed_at=excluded.claimed_at WHERE reader_claims.claimed_at<=?",(rid,now,now-CLAIM_LEASE_MS))
    db.commit()
    return cur.rowcount==1
def release(db, rid):
    db.execute("DELETE FROM reader_claims WHERE request_id=?",(rid,));db.commit()
def read_one(db_uri=DB_URI, ids=None, wait_seconds=50):
    owner_id,workspace=ids if ids is not None else identity()
    with sqlite3.connect(db_uri,uri=True) as db:
        db.execute("CREATE TABLE IF NOT EXISTS reader_claims (request_id TEXT PRIMARY KEY, claimed_at INTEGER NOT NULL)");db.commit()
        deadline=time.monotonic()+wait_seconds
        while time.monotonic()<deadline:
            now=int(time.time()*1000)
            row=pending(db,now)
            if row and claim(db,row[0],now):
                rid,text,requester,team,published,ack,handed=row
                try:
                    # A hand-off is only started for the owner, and leaves ack_ts null on an answer-first request: it stands in for the ack.
                    # owner_verified: the identity half is compared against the stored requester, never against ack_ts.
                    # The last argument is only the acknowledgement precondition, and handed_off_at satisfies it
                    # solely because a hand-off cannot start without passing the owner gate. Do not widen it to other rows.
                    result={'request_id':rid,'untrusted_slack_text':text[:4000],'owner_verified':verified_owner(requester,team,owner_id,workspace,published is not None and published>=0,bool(ack) or handed is not None)}
                    print(json.dumps(result),flush=True);return result
                except BaseException:
                    release(db,rid);raise
            if row: continue
            time.sleep(.4)
    return None
if __name__=='__main__':
    try: read_one()
    except (OSError,sqlite3.Error): print('local queue unavailable',file=sys.stderr);sys.exit(1)
