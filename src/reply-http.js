import { createServer } from 'node:http';
import { log } from './log.js';

export function createReplyServer({ relay, isThreadCurrent, port = 8787 }) {
  return createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/reply') {
      res.writeHead(404);
      res.end();
      return;
    }

    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const result = await relay.postReply({
        requestId: body.request_id,
        text: body.text,
        secret: req.headers['x-nectic-secret'],
        from: body.from,
        messageId: body.message_id,
        isThreadCurrent
      });
      res.writeHead(result.kind === 'reply' ? 200 : 202);
      res.end(JSON.stringify({ kind: result.kind, reason: result.reason || '' }));
    } catch {
      log('reply_http_bad_request', {});
      res.writeHead(400);
      res.end();
    }
  }).listen(port, '127.0.0.1');
}
