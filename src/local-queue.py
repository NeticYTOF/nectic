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
    return db.execute("SELECT request_id,question,requester,workspace,publish_ms,ack_ts FROM ping_requests WHERE status='open' AND publish_ms=-1 AND ack_ts IS NOT NULL AND ack_ts!='' AND sent_at>=? ORDER BY sent_at,request_id LIMIT 1",(now-300000,)).fetchone()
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
