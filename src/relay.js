import { createHash, randomUUID } from 'node:crypto';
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
  sequenceClient = client,
  rateLimiter,
  publish = publishPing,
  now = () => Date.now()
}) {
  const inFlight = new Set();
  const conflict = (reason) => ({ kind: 'conflict', reason });

  async function postSequence({ request, text, sequence, final, partsIn, isAckPresent }) {
    if (!Number.isSafeInteger(sequence) || sequence < 0 || typeof final !== 'boolean' ||
        typeof text !== 'string' || text.length === 0 || partsIn !== undefined) {
      return conflict('invalid_sequence');
    }
    const id = request.request_id;
    const state = db.getReplyStream(id);
    const next = state?.next_sequence ?? 0;
    const fingerprint = createHash('sha256').update(JSON.stringify([text, final])).digest('hex');
    if (sequence < next) return { kind: 'duplicate', reason: 'already_posted' };
    if (request.status !== 'open' || state?.state === 'done') return conflict('request_closed');
    if (sequence !== next) return conflict('out_of_order');
    if (state?.state === 'posting') return conflict(
      state.pending_fingerprint === fingerprint ? 'delivery_unverified' : 'sequence_reserved'
    );
    if (isAckPresent && !(await isAckPresent({
      channelId: request.channel_id, threadTs: request.thread_ts, messageTs: request.ack_ts || request.message_ts
    }))) return conflict('stale');
    if (!db.claimReplySequence(id, sequence, fingerprint, now())) return conflict('sequence_reserved');

    try {
      const response = sequence === 0 && request.ack_ts
        ? await sequenceClient.chat.update({ channel: request.channel_id, ts: request.ack_ts, text })
        : await sequenceClient.chat.postMessage({ channel: request.channel_id, thread_ts: request.thread_ts, text });
      if (response?.ok === false) throw new Error('Slack response not accepted');
      db.commitReplySequence(id, sequence, final, now());
    } catch {
      // A crash or lost response after the Slack write is ambiguous. Keep the claim so a replay cannot post again.
      log('reply_sequence_unverified', { request_id: id, sequence });
      return conflict('delivery_unverified');
    }
    log('reply_sequence_posted', { request_id: id, sequence, final });
    return { kind: 'reply', requestId: id, sequence, final };
  }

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

      // The ack goes out before the ping leaves the box, on every transport: a
      // responder that answers in under a second must still find the ack message to
      // edit in place, otherwise the thread gets a second bubble.
      let ackTs = '';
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
      if (config.pingTransport === 'worker') payload.ack_ts = ackTs;

      const { latencyMs } = await publish({ payload, config, now });
      db.markPingPublished(requestId, latencyMs);
      log('ping_published', { request_id: requestId, ms: latencyMs });

      return { kind: 'escalation', requestId, publishMs: latencyMs, ackTs };
    },

    async expireStale() {
      const cutoff = now() - (config.ackTimeoutMs || 300000);
      for (const row of db.getStaleOpenPings(cutoff)) {
        if (inFlight.has(row.request_id) || db.getReplyStream?.(row.request_id) ||
            db.getPingRequest(row.request_id)?.status !== 'open') continue;
        inFlight.add(row.request_id);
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
        } finally {
          inFlight.delete(row.request_id);
        }
      }
    },

    async postReply({ requestId, text, parts: partsIn, sequence, final, secret, from, messageId, isAckPresent }) {
      if (!sameSecret(secret, config.relaySharedSecret)) {
        log('reply_dropped', { request_id: requestId || '', reason: 'auth' });
        return { kind: 'dropped', reason: 'auth' };
      }
      if (config.relayExpectedFrom && from !== config.relayExpectedFrom) {
        log('reply_dropped', { request_id: requestId || '', reason: 'from' });
        return { kind: 'dropped', reason: 'from' };
      }

      if (inFlight.has(requestId)) return conflict('reply_in_progress');
      inFlight.add(requestId);
      try {
        const request = typeof requestId === 'string' ? db.getPingRequest(requestId) : null;
        if (request && (sequence !== undefined || final !== undefined)) {
          return await postSequence({ request, text, sequence, final, partsIn, isAckPresent });
        }
        if (!request || request.status !== 'open') {
          log('reply_dropped', { request_id: requestId || '', reason: 'request' });
          return { kind: 'dropped', reason: 'request' };
        }
        if (db.getReplyStream?.(requestId)) return conflict('sequence_required');

        if (messageId && !db.markMailSeen(messageId)) {
          log('reply_dropped', { request_id: requestId, reason: 'duplicate' });
          return { kind: 'dropped', reason: 'duplicate' };
        }

        if (isAckPresent && !(await isAckPresent({
          channelId: request.channel_id,
          threadTs: request.thread_ts,
          messageTs: request.ack_ts || request.message_ts
        }))) {
          log('reply_dropped', { request_id: requestId, reason: 'stale' });
          return { kind: 'dropped', reason: 'stale' };
        }

        // A reply may arrive as parts. Part one edits the ack in place; every later
        // part posts as its own message in the same thread, in order, unmodified and
        // never concatenated.
        const parts = Array.isArray(partsIn) && partsIn.length > 0
          ? partsIn.filter((part) => typeof part === 'string' && part.length > 0)
          : (typeof text === 'string' && text.length > 0 ? [text] : []);

        if (parts.length === 0) {
          log('reply_dropped', { request_id: requestId, reason: 'empty' });
          return { kind: 'dropped', reason: 'empty' };
        }

        const edited = Boolean(request.ack_ts);
        let posted = 0;
        for (const [index, part] of parts.entries()) {
          if (index === 0 && edited) {
            await client.chat.update({
              channel: request.channel_id,
              ts: request.ack_ts,
              text: part
            });
          } else {
            await client.chat.postMessage({
              channel: request.channel_id,
              thread_ts: request.thread_ts,
              text: part
            });
          }
          posted += 1;
        }

        const latencyMs = now() - request.sent_at;
        db.markPingDelivered(requestId, latencyMs);
        log('reply_posted', {
          request_id: requestId,
          ms: latencyMs,
          mode: edited ? 'edit' : 'new',
          parts: posted
        });
        return { kind: 'reply', requestId, latencyMs, edited, parts: posted };
      } finally {
        inFlight.delete(requestId);
      }
    }
  };
}
