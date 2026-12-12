import { randomUUID, timingSafeEqual } from 'node:crypto';
import { isOwner } from './gates.js';
import { buildPingPayload, publishPing } from './ntfy.js';
import { log } from './log.js';

function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function assertOwner(userId, config) {
  if (!isOwner(userId, config.ownerUserId)) throw new Error('Gate 2: owner check failed');
}

export function createRelay({
  db,
  config,
  client,
  rateLimiter,
  publish = publishPing,
  now = () => Date.now()
}) {
  return {
    async publishEscalation({ event, context }) {
      if (!rateLimiter.allowPublish()) return { kind: 'rate_limited' };

      const requestId = randomUUID();
      const threadTs = context.threadTs;
      const sentAt = now();
      db.createPingRequest({
        requestId,
        channelId: event.channel,
        threadTs,
        messageTs: event.ts || threadTs,
        requester: event.user,
        workspace: event.team_id || config.workspace,
        question: typeof event.text === 'string' ? event.text : '',
        sentAt
      });

      const payload = buildPingPayload({
        requestId,
        channelId: event.channel,
        threadTs,
        requester: event.user,
        text: event.text
      });

      const { latencyMs } = await publish({ payload, config, now });
      db.markPingPublished(requestId, latencyMs);
      log('ping_published', { request_id: requestId, ms: latencyMs });
      return { kind: 'escalation', requestId, publishMs: latencyMs };
    },

    async postReply({ requestId, text, secret, from, messageId, isThreadCurrent }) {
      if (!sameSecret(secret, config.relaySharedSecret)) {
        log('reply_dropped', { request_id: requestId || '', reason: 'auth' });
        return { kind: 'dropped', reason: 'auth' };
      }
      if (config.relayExpectedFrom && from !== config.relayExpectedFrom) {
        log('reply_dropped', { request_id: requestId || '', reason: 'from' });
        return { kind: 'dropped', reason: 'from' };
      }

      const request = db.getPingRequest(requestId);
      if (!request || request.status !== 'open') {
        log('reply_dropped', { request_id: requestId || '', reason: 'request' });
        return { kind: 'dropped', reason: 'request' };
      }

      if (messageId && !db.markMailSeen(messageId)) {
        log('reply_dropped', { request_id: requestId, reason: 'duplicate' });
        return { kind: 'dropped', reason: 'duplicate' };
      }

      if (isThreadCurrent && !(await isThreadCurrent({
        channelId: request.channel_id,
        threadTs: request.thread_ts,
        messageTs: request.message_ts
      }))) {
        log('reply_dropped', { request_id: requestId, reason: 'stale' });
        return { kind: 'dropped', reason: 'stale' };
      }

      if (typeof text !== 'string' || text.length === 0) {
        log('reply_dropped', { request_id: requestId, reason: 'empty' });
        return { kind: 'dropped', reason: 'empty' };
      }

      await client.chat.postMessage({
        channel: request.channel_id,
        thread_ts: request.thread_ts,
        text
      });

      const latencyMs = now() - request.sent_at;
      db.markPingDelivered(requestId, latencyMs);
      log('reply_posted', { request_id: requestId, ms: latencyMs });
      return { kind: 'reply', requestId, latencyMs };
    }
  };
}
