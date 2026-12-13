import { createHash, randomUUID } from 'node:crypto';
import { isOwner } from './gates.js';
import { sameSecret } from './auth.js';
import { buildPingPayload, publishPing } from './ntfy.js';
import { replyTiming, timedAsync, timedSync } from './reply-timing.js';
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
  const rateLimited = (error) => error?.code === 'slack_webapi_rate_limited_error' ||
    error?.data?.error === 'ratelimited';
  // Plain words, no apology and no talk of limits. With pieces already posted it says what they leave out.
  function closingText(request, pieces) {
    const lead = config.streamClosedText || 'that is where it got to.';
    // Slack mention syntax is removed first so quoting the question cannot ping anyone again; the cut is on the stripped text.
    const asked = String(request.question || '').replace(/<[@!#][^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    const shortAsked = asked.length > 160 ? asked.slice(0, 157) + '...' : asked;
    const about = shortAsked ? ' (' + shortAsked + ')' : '';
    if (pieces > 0) {
      return lead + ' what is above is a partial answer, ' + pieces + (pieces === 1 ? ' piece' : ' pieces') +
        '. it does not cover the rest of what you asked' + about + ', so treat anything not stated above as not answered.';
    }
    return lead + ' no answer came through for this one' + about + '.';
  }
  const conflict = (reason) => ({ kind: 'conflict', reason });

  async function existingAck({ request, isAckPresent }) {
    if (!isAckPresent) return true;
    if (config.lazyReplyHistory && isOwner(request.requester, config.ownerUserId) && /^D[A-Z0-9]+$/.test(request.channel_id)) {
      // Owner's existing one-to-one DM needs no thread read. Writes stay bound to stored channel/ts.
      replyTiming('slack_thread_history_skipped');
      return true;
    }
    try {
      return await timedAsync('slack_thread_history', () => isAckPresent({
        channelId: request.channel_id, threadTs: request.thread_ts, messageTs: request.ack_ts || request.message_ts
      }));
    } catch (error) {
      return { kind: 'unavailable', reason: rateLimited(error) ? 'slack_rate_limited' : 'slack_history_unavailable' };
    }
  }

  async function postSequence({ request, text, sequence, final, partsIn, isAckPresent, relocate }) {
    if (!Number.isSafeInteger(sequence) || sequence < 0 || typeof final !== 'boolean' ||
        typeof text !== 'string' || text.length === 0 || partsIn !== undefined) {
      return conflict('invalid_sequence');
    }
    const id = request.request_id;
    const state = timedSync('db_stream_lookup', () => db.getReplyStream(id));
    const next = state?.next_sequence ?? 0;
    let destination = timedSync('db_relocation_lookup', () => db.getReplyRelocation?.(id));
    if (relocate !== undefined && relocate !== 'owner_dm') return conflict('invalid_relocation');
    if ((relocate !== undefined || destination) && !isOwner(request.requester, config.ownerUserId)) {
      return { kind: 'forbidden', reason: 'relocation_owner_only' };
    }
    if (relocate !== undefined && !destination && sequence !== 0) return conflict('relocation_requires_first_piece');
    if (relocate !== undefined && !destination && state) return conflict('relocation_requires_first_piece');
    if (destination && !relocate && sequence === 0) return conflict('relocation_required');
    const useDm = Boolean(relocate || destination);
    const fingerprint = createHash('sha256').update(JSON.stringify([text, final, useDm])).digest('hex');
    if (sequence < next) return { kind: 'duplicate', reason: 'already_posted' };
    if (request.status !== 'open' || state?.state === 'done') return conflict('request_closed');
    if (sequence !== next) return conflict('out_of_order');
    if (state?.state === 'posting') return conflict(
      state.pending_fingerprint === fingerprint ? 'delivery_unverified' : 'sequence_reserved'
    );
    if (useDm) {
      if (!destination) {
        timedSync('db_relocation_start', () => db.startReplyRelocation(id));
        destination = timedSync('db_relocation_lookup', () => db.getReplyRelocation(id));
      }
      const granted = config.botOauthScopes;
      if (!Array.isArray(granted)) return { kind: 'unavailable', reason: 'relocation_scopes_unverified' };
      if (!granted.includes('im:write')) return { kind: 'unavailable', reason: 'relocation_missing_im_write' };
      if (!granted.includes('chat:write')) return { kind: 'unavailable', reason: 'relocation_missing_chat_write' };
      if (!destination.dm_channel) {
        let opened;
        try {
          opened = await timedAsync('slack_dm_open', () => sequenceClient.conversations.open({ users: config.ownerUserId }));
        } catch (error) {
          return { kind: 'unavailable', reason: error?.data?.error === 'missing_scope'
            ? 'relocation_missing_im_write' : 'relocation_dm_open_failed' };
        }
        if (opened?.ok === false && opened.error === 'missing_scope') {
          return { kind: 'unavailable', reason: 'relocation_missing_im_write' };
        }
        const channel = opened?.channel?.id;
        if (!opened?.ok || typeof channel !== 'string' || !/^D[A-Z0-9]+$/.test(channel)) {
          return { kind: 'unavailable', reason: 'relocation_dm_open_failed' };
        }
        timedSync('db_relocation_store', () => db.setReplyRelocationChannel(id, channel));
        destination = timedSync('db_relocation_lookup', () => db.getReplyRelocation(id));
      }
      if (sequence > 0 && !destination.root_ts) return conflict('relocation_root_unverified');
    } else {
      const present = await existingAck({ request, isAckPresent });
      if (typeof present === 'object') return present;
      if (!present) return conflict('stale');
    }
    if (!timedSync('db_sequence_claim', () => db.claimReplySequence(id, sequence, fingerprint, now()))) return conflict('sequence_reserved');

    let relocationRoot;
    try {
      let response;
      if (useDm) {
        response = await timedAsync('slack_write_post', () => sequenceClient.chat.postMessage({ channel: destination.dm_channel, text,
          ...(destination.root_ts ? { thread_ts: destination.root_ts } : {}) }));
        if (response?.ok === false && response.error === 'missing_scope') {
          db.releaseReplySequence(id, sequence, fingerprint, now());
          return { kind: 'unavailable', reason: 'relocation_missing_chat_write' };
        }
        if (sequence === 0) {
          if (response?.ok !== true || typeof response.ts !== 'string' || !/^\d+\.\d+$/.test(response.ts)) {
            throw new Error('Slack did not confirm the relocated root');
          }
          relocationRoot = response.ts;
        }
      } else {
        // A handed-off request's ack message holds the started line; the result is its own message.
        response = sequence === 0 && request.ack_ts && !request.handed_off_at
          ? await timedAsync('slack_write_update', () => sequenceClient.chat.update({ channel: request.channel_id, ts: request.ack_ts, text }))
          : await timedAsync('slack_write_post', () => sequenceClient.chat.postMessage({ channel: request.channel_id, thread_ts: request.thread_ts, text }));
      }
      if (response?.ok === false) throw new Error('Slack response not accepted');
      timedSync('db_sequence_commit', () => db.commitReplySequence(id, sequence, final, now(), relocationRoot));
    } catch (error) {
      if (rateLimited(error)) {
        db.releaseReplySequence(id, sequence, fingerprint, now());
        return { kind: 'unavailable', reason: 'slack_rate_limited' };
      }
      if (useDm && error?.data?.error === 'missing_scope') {
        db.releaseReplySequence(id, sequence, fingerprint, now());
        return { kind: 'unavailable', reason: 'relocation_missing_chat_write' };
      }
      // A crash or lost response after the Slack write is ambiguous. Keep the claim so a replay cannot post again.
      log('reply_sequence_unverified', { request_id: id, sequence });
      return conflict('delivery_unverified');
    }
    if (relocationRoot && request.ack_ts) {
      try {
        await timedAsync('slack_relocation_ack_update', () => sequenceClient.chat.update({ channel: request.channel_id, ts: request.ack_ts, text: 'continued in dm.' }));
      } catch {
        log('relocation_ack_update_failed', { request_id: id });
      }
    }
    log('reply_sequence_posted', { request_id: id, sequence, final });
    return { kind: 'reply', requestId: id, sequence, final };
  }

  // An answer that outlived its request still has to reach him. Only an expired request qualifies
  // (one closed by an older build's timer, or by a failed start): a delivered one already got its
  // answer, and posting again would double it. Returns null when
  // there is nowhere to post or the post fails, so the caller falls through to the old refusal.
  async function postLate({ request, text, partsIn, final }) {
    if (!request.channel_id) return null;
    const pieces = Array.isArray(partsIn) && partsIn.length > 0 ? partsIn : [text];
    const valid = pieces.filter((piece) => typeof piece === 'string' && piece.length > 0);
    if (valid.length === 0) return null;
    let posted = 0;
    try {
      for (const piece of valid) {
        const result = await timedAsync('slack_write_post', () => sequenceClient.chat.postMessage({
          channel: request.channel_id, thread_ts: request.thread_ts, text: piece
        }));
        if (result?.ok === false) throw new Error('Slack write not accepted');
        posted += 1;
      }
    } catch {
      log('reply_late_failed', { request_id: request.request_id, parts_confirmed: posted });
      return null;
    }
    // Close it so a replay is dropped instead of posting twice. A non-final stream piece leaves it open.
    if (final !== false) db.markPingDelivered(request.request_id, now() - request.sent_at);
    log('reply_late', { request_id: request.request_id, handoff: Boolean(request.handed_off_at), parts: posted });
    return { kind: 'late', requestId: request.request_id, parts: posted };
  }

  return {
    async publishEscalation({ event, context }) {
      if (!rateLimiter.allowPublish()) return { kind: 'rate_limited' };

      const requestId = randomUUID();
      const handoff = context.handoff === true;
      const threadTs = context.threadTs;
      const sentAt = now();

      // The interim line goes first, before anything is read, stored, handed off or published: the
      // caller's own short line when it supplied one, the configured default text otherwise. It is
      // the heartbeat for the whole request and it is never edited into the answer.
      const interimLine = typeof context.interimLine === 'string' ? context.interimLine.trim() : '';
      const defaultLine = handoff
        ? config.handoffStartedText || 'starting on this now. i will post the result here when it is done.'
        : config.ackText || 'on it - thinking it through...';
      let ackTs = '';
      let interimTs = '';
      const postOpening = async (text) => {
        try {
          const posted = await sequenceClient.chat.postMessage({ channel: event.channel, thread_ts: threadTs, text });
          return (posted && posted.ts) || '';
        } catch { return ''; }
      };
      if (interimLine) interimTs = await postOpening(interimLine);
      ackTs = interimTs;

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
      if (interimLine && !interimTs) log('interim_failed', { request_id: requestId });
      if (interimTs) {
        db.markAckPosted(requestId, interimTs);
        log('interim_posted', { request_id: requestId, ms: now() - sentAt, ack_ts: interimTs, handoff });
      }

      const payload = buildPingPayload({
        requestId,
        channelId: event.channel,
        threadTs,
        requester: event.user,
        text: event.text,
        handoff
      });

      // The ack goes out before the ping leaves the box, on every transport: a
      // responder that answers in under a second must still find the ack message to
      // edit in place, otherwise the thread gets a second bubble.
      // A hand-off posts its opening line in this same slot, and it is not optional: if nothing
      // can be confirmed in the thread, the work is not handed off, so an ack can never
      // sit silently while the main agent works.
      // A hand-off that arrives with a real first answer posts it after the interim line: answer
      // first, then hand off. The answer is a finished message, so it is not recorded as the ack
      // slot (nothing may later edit it into a still-running line); the result posts as its own message.
      const firstAnswer = handoff && typeof context.firstAnswer === 'string' ? context.firstAnswer.trim() : '';
      let answeredFirst = false;
      if (firstAnswer) {
        const answerTs = await postOpening(firstAnswer);
        if (answerTs) {
          ackTs = ackTs || answerTs;
          answeredFirst = true;
          log('handoff_first_answer_posted', { request_id: requestId, ms: now() - sentAt });
        } else {
          log('handoff_first_answer_failed', { request_id: requestId });
        }
      }
      // Nothing is in the thread yet (no interim line supplied, or it and the answer both failed):
      // the default text is the fallback.
      if (!ackTs) {
        ackTs = await postOpening(defaultLine);
        if (ackTs) db.markAckPosted(requestId, ackTs);
        log(ackTs ? 'ack_posted' : 'ack_failed', { request_id: requestId, ms: now() - sentAt, ack_ts: ackTs, handoff });
      }
      if (handoff) {
        if (!ackTs) {
          db.markPingExpired(requestId);
          log('handoff_not_started', { request_id: requestId });
          // He is waiting on this. Best effort: say so rather than leave the thread silent.
          try {
            await sequenceClient.chat.postMessage({ channel: event.channel, thread_ts: threadTs,
              text: config.handoffNotStartedText || 'i could not start this one, so nothing was handed off. ping me again.' });
          } catch { log('handoff_not_started_notice_failed', { request_id: requestId }); }
          return { kind: 'unavailable', reason: 'handoff_started_line_failed' };
        }
        db.markHandedOff(requestId, now());
        payload.handoff = true;
      }
      if (config.pingTransport === 'worker') payload.ack_ts = answeredFirst ? '' : ackTs;

      let latencyMs;
      try {
        ({ latencyMs } = await publish({ payload, config, now }));
      } catch (error) {
        if (!handoff) throw error;
        // The opening line is already in the thread. If the work never left, say so instead of leaving it up.
        // A real first answer stays as it is; the correction goes out as a new message.
        db.markPingExpired(requestId);
        const expiredText = config.handoffExpiredText || 'this one could not be started, so nothing more to post.';
        try {
          if (answeredFirst) await sequenceClient.chat.postMessage({ channel: event.channel, thread_ts: threadTs, text: expiredText });
          else await sequenceClient.chat.update({ channel: event.channel, ts: ackTs, text: expiredText });
        } catch { log('handoff_unwind_failed', { request_id: requestId }); }
        log('handoff_publish_failed', { request_id: requestId });
        return { kind: 'unavailable', reason: 'handoff_publish_failed' };
      }
      db.markPingPublished(requestId, latencyMs);
      log('ping_published', { request_id: requestId, ms: latencyMs });

      return { kind: 'escalation', requestId, publishMs: latencyMs, ackTs, ...(handoff ? { handoff: true } : {}), ...(answeredFirst ? { answeredFirst: true } : {}) };
    },

    // Despite the name, this closes nothing. A request stays open until a real answer arrives. A
    // request that has been open a long time gets its bubble refreshed to say the work is still
    // running, once per interval (last_notice_at moves forward, so the next sweep skips it).
    async expireStale() {
      await this.closeStaleStreams();
      const interval = config.noticeIntervalMs || 1800000;
      const maxNotices = config.maxNotices || 4;
      const windowMs = config.noticeWindowMs || 10800000;
      for (const row of db.getQuietOpenPings(now() - interval)) {
        if (inFlight.has(row.request_id) || db.getReplyStream?.(row.request_id) ||
            db.getPingRequest(row.request_id)?.status !== 'open') continue;
        inFlight.add(row.request_id);
        // The last allowed notice, or the first one after the window, is the closing line; after it
        // the bot goes quiet. The request stays open and a real answer still lands.
        const final = (row.notice_count || 0) + 1 >= maxNotices || now() - row.sent_at >= windowMs;
        try {
          try {
            await sequenceClient.chat.update({ channel: row.channel_id, ts: row.ack_ts,
              text: final ? config.finalNoticeText || 'still here. i will stop posting updates, but if the work lands the result will show up in this thread.'
                : row.handed_off_at
                ? config.handoffStillRunningText || 'still working on this. the result will land here when it is done.'
                : config.stillRunningText || 'still working on this. the answer will land here when it is done.' });
          } catch (error) {
            // Same text as the previous refresh is not a failure.
            if (error?.data?.error !== 'message_not_changed') throw error;
          }
          db.markNoticePosted(row.request_id, now(), final);
          log('still_running_notice', { request_id: row.request_id, handoff: Boolean(row.handed_off_at), final });
        } catch {
          // A failed edit (say the bubble was deleted) still counts as an attempt: the cap bounds
          // attempts, so a heartbeat that cannot land stops with the others instead of retrying forever.
          db.markNoticePosted(row.request_id, now(), final);
          log('still_running_notice_failed', { request_id: row.request_id, final });
        } finally {
          inFlight.delete(row.request_id);
        }
      }
    },

    // One pass over reply streams that opened but never sent a final piece. Each one whose last piece
    // is older than config.streamIdleMs gets a single closing piece marked final. The closing piece
    // goes through the same claim and commit as any piece, so it is posted once and a late real piece
    // is refused as closed. Nothing is deleted and no request is closed except by that final piece.
    async closeStaleStreams() {
      const idleMs = config.streamIdleMs || 900000;
      const cutoff = now() - idleMs;
      for (const stream of db.getStaleReplyStreams(cutoff)) {
        const id = stream.request_id;
        if (inFlight.has(id)) continue;
        const fingerprint = createHash('sha256').update(JSON.stringify(['stream-close', id])).digest('hex');
        // Our own closing piece was claimed and its outcome never confirmed: it may be in the thread, so do not post another.
        if (stream.state === 'posting' && stream.pending_fingerprint === fingerprint) {
          // A claim this old will never be confirmed. A duplicate closing line is a smaller harm than a request that can never close.
          if (now() - stream.updated_at <= 2 * idleMs) continue;
          const stuck = db.getPingRequest(id);
          if (!stuck || stuck.status !== 'open') continue;
          inFlight.add(id);
          try {
            db.commitReplySequence(id, stream.next_sequence, true, now(), undefined);
            log('stream_close_committed_unconfirmed', { request_id: id, sequence: stream.next_sequence });
          } catch { log('stream_close_unverified', { request_id: id, sequence: stream.next_sequence }); } finally { inFlight.delete(id); }
          continue;
        }
        const request = db.getPingRequest(id);
        if (!request || request.status !== 'open') continue;
        const destination = db.getReplyRelocation?.(id);
        if (destination && !destination.dm_channel) continue;
        const sequence = stream.next_sequence;
        inFlight.add(id);
        try {
          if (!db.claimStaleReplyStream(id, sequence, fingerprint, now(), cutoff)) continue;
          const text = closingText(request, sequence);
          try {
            if (destination) {
              await sequenceClient.chat.postMessage({ channel: destination.dm_channel, text,
                ...(destination.root_ts ? { thread_ts: destination.root_ts } : {}) });
            } else if (sequence === 0 && request.ack_ts && !request.handed_off_at) {
              await sequenceClient.chat.update({ channel: request.channel_id, ts: request.ack_ts, text });
            } else {
              await sequenceClient.chat.postMessage({ channel: request.channel_id, thread_ts: request.thread_ts, text });
            }
          } catch (error) {
            if (rateLimited(error) || error?.data?.error === 'missing_scope') {
              db.releaseReplySequence(id, sequence, fingerprint, now());
            } else {
              log('stream_close_unverified', { request_id: id, sequence });
            }
            continue;
          }
          try {
            db.commitReplySequence(id, sequence, true, now(), undefined);
          } catch { log('stream_close_unverified', { request_id: id, sequence }); continue; }
          log('stream_closed', { request_id: id, sequence, pieces: sequence });
        } finally {
          inFlight.delete(id);
        }
      }
    },

    async postReply({ requestId, text, parts: partsIn, sequence, final, relocate, secret, from, messageId, isAckPresent }) {
      if (!sameSecret(secret, config.relaySharedSecret)) {
        log('reply_dropped', { request_id: requestId || '', reason: 'auth' });
        return { kind: 'dropped', reason: 'auth' };
      }
      if (config.relayExpectedFrom && from !== config.relayExpectedFrom) {
        log('reply_dropped', { request_id: requestId || '', reason: 'from' });
        return { kind: 'dropped', reason: 'from' };
      }

      const busy = inFlight.has(requestId);
      replyTiming('inflight_check', { blocked: busy });
      if (busy) return conflict('reply_in_progress');
      inFlight.add(requestId);
      try {
        const request = typeof requestId === 'string' ? timedSync('db_request_lookup', () => db.getPingRequest(requestId)) : null;
        if (request?.status === 'open' && timedSync('db_legacy_claim_lookup', () => db.hasLegacyReplyClaim?.(requestId))) {
          return conflict('delivery_unverified');
        }
        if (request?.status === 'expired') {
          const late = await postLate({ request, text, partsIn, final });
          if (late) return late;
        }
        if (request && (sequence !== undefined || final !== undefined || relocate !== undefined)) {
          return await postSequence({ request, text, sequence, final, partsIn, isAckPresent, relocate });
        }
        if (!request || request.status !== 'open') {
          log('reply_dropped', { request_id: requestId || '', reason: 'request' });
          return { kind: 'dropped', reason: 'request' };
        }
        if (timedSync('db_legacy_state_lookup', () => db.getReplyStream?.(requestId) || db.getReplyRelocation?.(requestId))) return conflict('sequence_required');

        if (messageId && !timedSync('db_mail_seen', () => db.markMailSeen(messageId))) {
          log('reply_dropped', { request_id: requestId, reason: 'duplicate' });
          return { kind: 'dropped', reason: 'duplicate' };
        }

        const present = await existingAck({ request, isAckPresent });
        if (typeof present === 'object') return present;
        if (!present) {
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

        const edited = Boolean(request.ack_ts) && !request.handed_off_at;
        if (db.claimLegacyReply && !timedSync('db_legacy_claim', () => db.claimLegacyReply(requestId))) {
          return conflict('delivery_unverified');
        }
        let posted = 0;
        try {
          for (const [index, part] of parts.entries()) {
            const result = index === 0 && edited
              ? await timedAsync('slack_write_update', () => sequenceClient.chat.update({
                channel: request.channel_id, ts: request.ack_ts, text: part
              }))
              : await timedAsync('slack_write_post', () => sequenceClient.chat.postMessage({
                channel: request.channel_id, thread_ts: request.thread_ts, text: part
              }));
            if (result?.ok === false) throw Object.assign(new Error('Slack write not accepted'), { data: result });
            posted += 1;
          }
        } catch (error) {
          if (posted === 0 && rateLimited(error)) {
            timedSync('db_legacy_release', () => db.releaseLegacyReply?.(requestId));
            return { kind: 'unavailable', reason: 'slack_rate_limited' };
          }
          log('reply_legacy_unverified', { request_id: requestId, parts_confirmed: posted });
          return conflict('delivery_unverified');
        }

        const latencyMs = now() - request.sent_at;
        timedSync('db_legacy_commit', () => db.markPingDelivered(requestId, latencyMs));
        timedSync('db_legacy_release', () => db.releaseLegacyReply?.(requestId));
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
