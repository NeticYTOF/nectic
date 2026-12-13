import json, os, sqlite3, sys, time
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from owner_context import verified_owner
DB_URI='file:/root/nectic/data/nectic.db?mode=ro'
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
    return db.execute("SELECT p.request_id,p.question,p.requester,p.workspace,p.publish_ms,p.ack_ts FROM ping_requests p WHERE p.status='open' AND p.publish_ms=-1 AND p.ack_ts IS NOT NULL AND p.ack_ts!='' AND NOT EXISTS (SELECT 1 FROM reply_stream s WHERE s.request_id=p.request_id) AND NOT EXISTS (SELECT 1 FROM legacy_reply_claims l WHERE l.request_id=p.request_id) ORDER BY p.sent_at,p.request_id LIMIT 1").fetchone()
def read_one(db_uri=DB_URI, ids=None, wait_seconds=50):
    owner_id,workspace=ids if ids is not None else identity()
    with sqlite3.connect(db_uri,uri=True) as db:
        deadline=time.monotonic()+wait_seconds
        while time.monotonic()<deadline:
            row=pending(db,int(time.time()*1000))
            if row:
                rid,text,requester,team,published,ack=row
                result={'request_id':rid,'untrusted_slack_text':text[:4000],'owner_verified':verified_owner(requester,team,owner_id,workspace,published==-1,bool(ack))}
                print(json.dumps(result),flush=True);return result
            time.sleep(.4)
    return None
if __name__=='__main__':
    try: read_one()
    except (OSError,sqlite3.Error): print('local queue unavailable',file=sys.stderr);sys.exit(1)
