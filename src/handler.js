import { isAddressedToNectic, isHandoffRequest } from './gates.js';

export async function handleEvent({ event, deps, firstAnswer, interimLine }) {
  // Known gap: a file-only message has empty text and event.files is not forwarded. See docs/known-gaps.md.
  const text = typeof event.text === 'string' ? event.text : '';
  const userId = typeof event.user === 'string' ? event.user : '';
  const channelId = typeof event.channel === 'string' ? event.channel : '';
  const threadTs = event.thread_ts || event.ts || '';

  if (!userId || !channelId || !threadTs) return { kind: 'ignored', reason: 'incomplete_event' };
  if (userId === deps.config.botUserId) return { kind: 'ignored', reason: 'self' };
  if (deps.db.isProcessed(channelId, event.ts)) return { kind: 'duplicate' };
  deps.db.markProcessed(channelId, event.ts);

  const inDm = event.channel_type === 'im';
  const addressed = inDm || isAddressedToNectic(text, deps.config.botUserId);
  const inTrackedThread = deps.db.isThreadTracked(channelId, threadTs);
  if (!addressed && !inTrackedThread) return { kind: 'ignored', reason: 'not_addressed' };

  if (!deps.rateLimiter.allow(userId, channelId)) {
    return { kind: 'rate_limited', channelId, threadTs };
  }

  deps.db.trackThread(channelId, threadTs, threadTs);

  const handoff = isHandoffRequest(event, deps.config);
  const args = { event, context: { threadTs, channelId, workspace: event.team_id || deps.config.workspace, ...(handoff ? { handoff: true } : {}),
    ...(typeof interimLine === 'string' && interimLine.trim() ? { interimLine } : {}),
    ...(handoff && typeof firstAnswer === 'string' && firstAnswer.trim() ? { firstAnswer } : {}) } };
  return deps.coalescer ? deps.coalescer.add(args) : deps.relay.publishEscalation(args);
}
