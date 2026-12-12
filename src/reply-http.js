import { createServer } from 'node:http';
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
  if (code === 'forbidden') return 403;
  if (code === 'rate_limited') return 429;
  if (code === 'slack_api_error') return 502;
  return 400;
}

export function createReplyHandler({ relay, actionDispatcher, isAckPresent }) {
  return async (req, res) => {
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
        const result = await relay.postReply({
          requestId: body.request_id,
          text: body.text,
          parts: Array.isArray(body.parts) ? body.parts : undefined,
          secret: req.headers['x-nectic-secret'],
          from: body.from,
          messageId: body.message_id,
          isAckPresent
        });
        res.writeHead(result.kind === 'reply' ? 200 : 202);
        res.end(JSON.stringify({ kind: result.kind, reason: result.reason || '' }));
        return;
      }

      const result = await actionDispatcher.dispatch({
        secret: req.headers['x-nectic-secret'],
        actorUserId: body.actor_user_id,
        action: body.action,
        args: body.args
      });
      res.writeHead(actionStatus(result));
      res.end(JSON.stringify(result.ok
        ? { ok: true, data: result.result }
        : { ok: false, error: result.error }));
    } catch {
      log(isAction ? 'action_http_bad_request' : 'reply_http_bad_request', {});
      res.writeHead(400);
      res.end(JSON.stringify({ ok: false, error: { code: 'bad_request', message: 'Malformed request' } }));
    }
  };
}

export function createReplyServer(options) {
  return createServer(createReplyHandler(options)).listen(options.port, '127.0.0.1');
}
