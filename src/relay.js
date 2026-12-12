import { randomUUID } from 'node:crypto';
import { isOwner } from './gates.js';
import { sameSecret } from './auth.js';
import { buildPingPayload, publishPing } from './ntfy.js';
import { log } from './log.js';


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

      // The worker carries the acknowledgement ts so the reply edits that message in
      // place, and the thinking line is on screen before the ping leaves the box.
      let ackTs = '';
      if (config.pingTransport === 'worker') {
        try {
          const ack = await client.chat.postMessage({
            channel: event.channel,
            thread_ts: threadTs,
            text: config.ackText || 'on it - thinking it through...'
          });
          ackTs = (ack && ack.ts) || '';
          if (ackTs) db.markAckPosted(requestId, ackTs);
          log('ack_posted', { request_id: requestId, ms: now() - sentAt, ack_ts: ackTs });
        } catch {
          log('ack_failed', { request_id: requestId });
        }
        payload.ack_ts = ackTs;
      }

      const { latencyMs } = await publish({ payload, config, now });
      db.markPingPublished(requestId, latencyMs);
      log('ping_published', { request_id: requestId, ms: latencyMs });

      // One visible message per request: post a short acknowledgement now and edit it
      // in place when the reply arrives, so the thread never gets a second bubble.
      if (config.pingTransport === 'worker') {
        return { kind: 'escalation', requestId, publishMs: latencyMs, ackTs };
      }
      try {
        const ack = await client.chat.postMessage({
          channel: event.channel,
          thread_ts: threadTs,
          text: config.ackText || 'on it - thinking it through...'
        });
        ackTs = (ack && ack.ts) || '';
        if (ackTs) db.markAckPosted(requestId, ackTs);
        log('ack_posted', { request_id: requestId, ms: now() - sentAt, ack_ts: ackTs });
      } catch {
        log('ack_failed', { request_id: requestId });
      }
      return { kind: 'escalation', requestId, publishMs: latencyMs, ackTs };
    },

    async expireStale() {
      const cutoff = now() - (config.ackTimeoutMs || 300000);
      for (const row of db.getStaleOpenPings(cutoff)) {
        try {
          await client.chat.update({
            channel: row.channel_id,
            ts: row.ack_ts,
            text: config.ackExpiredText || 'no answer came back for this one, so nothing to post.'
          });
          db.markPingExpired(row.request_id);
          log('ack_expired', { request_id: row.request_id });
        } catch {
          log('ack_expire_failed', { request_id: row.request_id });
        }
      }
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
        messageTs: request.ack_ts || request.message_ts
      }))) {
        log('reply_dropped', { request_id: requestId, reason: 'stale' });
        return { kind: 'dropped', reason: 'stale' };
      }

      if (typeof text !== 'string' || text.length === 0) {
        log('reply_dropped', { request_id: requestId, reason: 'empty' });
        return { kind: 'dropped', reason: 'empty' };
      }

      const edited = Boolean(request.ack_ts);
      if (edited) {
        await client.chat.update({
          channel: request.channel_id,
          ts: request.ack_ts,
          text
        });
      } else {
        await client.chat.postMessage({
          channel: request.channel_id,
          thread_ts: request.thread_ts,
          text
        });
      }

      const latencyMs = now() - request.sent_at;
      db.markPingDelivered(requestId, latencyMs);
      log('reply_posted', { request_id: requestId, ms: latencyMs, mode: edited ? 'edit' : 'new' });
      return { kind: 'reply', requestId, latencyMs, edited };
    }
  };
}
