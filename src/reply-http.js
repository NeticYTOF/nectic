import { createServer } from 'node:http';
import { sameSecret } from './auth.js';
import { replyTiming, setTimingRequest, traceIngress } from './reply-timing.js';
import { log } from './log.js';

const MAX_BODY_BYTES = 1_000_000;

async function readBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) throw new Error('body too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function actionStatus(result) {
  if (result.ok) return 200;
  const code = result.error && result.error.code;
  if (code === 'unauthorized') return 401;
  if (code === 'forbidden' || code === 'missing_scope') return 403;
  if (code === 'scopes_unverified') return 503;
  if (code === 'request_unavailable') return 409;
  if (code === 'rate_limited') return 429;
  if (code === 'slack_api_error') return 502;
  return 400;
}

export function createReplyHandler({ relay, actionDispatcher, isAckPresent, db, config, timingEmit }) {
  const handle = async (req, res) => {
    if (req.method === 'GET' && req.url === '/actions' && actionDispatcher) {
      // Read from the dispatcher so a prompt never has to carry a hand-typed copy of the list.
      const ok = sameSecret(req.headers['x-nectic-secret'], config?.relaySharedSecret);
      res.writeHead(ok ? 200 : 401);
      res.end(JSON.stringify(ok ? { ok: true, actions: actionDispatcher.actions() } : { ok: false, error: { code: 'unauthorized' } }));
      return;
    }
    if (req.method !== 'POST' || (req.url !== '/reply' && req.url !== '/action')) {
      res.writeHead(404);
      res.end();
      return;
    }

    const isAction = req.url === '/action';
    try {
      if (isAction && !actionDispatcher) {
        res.writeHead(404);
        res.end();
        return;
      }
      const body = await readBody(req);
      if (!isAction) {
        setTimingRequest(body.request_id);
        replyTiming('body_ready');
      }

      if (!isAction) {
        const result = await relay.postReply({
          requestId: body.request_id,
          text: body.text,
          parts: Array.isArray(body.parts) ? body.parts : undefined,
          sequence: body.sequence,
          final: body.final,
          relocate: body.relocate,
          secret: req.headers['x-nectic-secret'],
          from: body.from,
          messageId: body.message_id,
          isAckPresent
        });
        const status = result.kind === 'reply' || result.kind === 'duplicate' || result.kind === 'late' ? 200
          : result.kind === 'conflict' ? 409
            : result.reason === 'slack_rate_limited' ? 429
              : result.kind === 'forbidden' ? 403
              : result.kind === 'unavailable' ? 503 : 202;
        replyTiming('relay_done', { status });
        res.writeHead(status);
        // A conflict or duplicate is useless to a worker that cannot tell which sequence to send next.
        const next = (result.kind === 'conflict' || result.kind === 'duplicate') && typeof body.request_id === 'string'
          ? db?.getReplyStream?.(body.request_id)?.next_sequence ?? 0 : undefined;
        res.end(JSON.stringify({ kind: result.kind, reason: result.reason || '',
          ...(next !== undefined ? { next_sequence: next } : {}) }));
        return;
      }

      const secret = req.headers['x-nectic-secret'];
      let result;
      if (!sameSecret(secret, config?.relaySharedSecret)) {
        result = { ok: false, error: { code: 'unauthorized', message: 'Invalid owner credential' } };
      } else {
        const source = typeof body.request_id === 'string' ? db?.getPingRequest(body.request_id) : null;
        if (!source || source.status !== 'open') {
          result = { ok: false, error: { code: 'request_unavailable', message: 'Action requires the open originating Slack request' } };
        } else {
          result = await actionDispatcher.dispatch({ secret, actorUserId: source.requester, action: body.action, args: body.args });
        }
      }
      res.writeHead(actionStatus(result));
      res.end(JSON.stringify(result.ok
        ? { ok: true, data: result.result }
        : { ok: false, error: result.error }));
    } catch {
      if (!isAction) replyTiming('handler_error');
      log(isAction ? 'action_http_bad_request' : 'reply_http_bad_request', {});
      res.writeHead(400);
      res.end(JSON.stringify({ ok: false, error: { code: 'bad_request', message: 'Malformed request' } }));
    }
  };
  return (req, res) => {
    if (!config?.replyTimingEnabled || req.method !== 'POST' || req.url !== '/reply') return handle(req, res);
    return traceIngress(async () => {
      replyTiming('ingress');
      try { return await handle(req, res); } finally { replyTiming('handler_exit'); }
    }, timingEmit);
  };
}

export function createReplyServer(options) {
  return createServer(createReplyHandler(options)).listen(options.port, '127.0.0.1');
}
