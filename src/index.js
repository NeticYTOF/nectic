import { App } from '@slack/bolt';
import { WebClient } from '@slack/web-api';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { RateLimiter } from './rate-limit.js';
import { createRelay } from './relay.js';
import { selectPublish } from './ping-transport.js';
import { createAckPresence } from './thread.js';
import { startWorkerReplyLoop } from './worker-reply.js';
import { shouldStartWorkerReplyLoop } from './worker-gate.js';
import { createCoalescer } from './coalesce.js';
import { handleEvent } from './handler.js';
import { createReplyServer } from './reply-http.js';
import { createActionDispatcher } from './actions.js';
import { createChannelWelcome, welcomeStatus } from './channel-welcome.js';
import { traceSlackFetch } from './reply-timing.js';
import { log } from './log.js';

const config = loadConfig();
const db = openDb();
const rateLimiter = new RateLimiter({
  perUser: config.limits.perUser,
  perChannel: config.limits.perChannel,
  perPublish: config.limits.perPublish
});

const app = new App({
  token: config.slackBotToken,
  appToken: config.slackAppToken,
  socketMode: true,
  ...(config.replyTimingEnabled ? { clientOptions: { fetch: traceSlackFetch() } } : {})
});

const boundedSlackClient = () => new WebClient(config.slackBotToken, {
  retryConfig: { retries: 0 }, rejectRateLimitedCalls: true, timeout: 15000,
  ...(config.replyTimingEnabled ? { fetch: traceSlackFetch() } : {})
});
const isAckPresent = createAckPresence({ client: boundedSlackClient(), targeted: config.lazyReplyHistory });
const replyClient = boundedSlackClient();
const relay = createRelay({ db, config, client: app.client, sequenceClient: replyClient, rateLimiter, publish: selectPublish(config) });
if (shouldStartWorkerReplyLoop(config)) {
  startWorkerReplyLoop({ config, relay, isAckPresent });
} else {
  log('worker_reply_loop_disabled', { reason: config.workerReplyLoopEnabled === false ? 'env' : 'unconfigured' });
}

const userClient = config.userToken ? new WebClient(config.userToken) : undefined;
const actionDispatcher = createActionDispatcher({ config, client: app.client, userClient });

const coalescer = config.coalesceMs > 0
  ? createCoalescer({ windowMs: config.coalesceMs, publish: (args) => relay.publishEscalation(args) })
  : null;
const deps = { config, db, rateLimiter, relay, coalescer };

async function onEvent({ event }) {
  const result = await handleEvent({ event, deps });
  if (result.kind !== 'escalation' && result.kind !== 'coalesced') log('event_skipped', { kind: result.kind, reason: result.reason || '' });
}

app.event('app_mention', onEvent);
// Bolt rejects 'message.im' as an event name; 'message' delivers the same DM events
// (Slack only sends message.im here), so filter on channel_type instead.
app.event('message', async ({ event }) => {
  if (event.channel_type !== 'im') return;
  await onEvent({ event });
});

const welcomePlan = welcomeStatus(config);
if (welcomePlan.kind === 'ready') {
  const welcome = createChannelWelcome({ db, config, client: new WebClient(config.slackBotToken, {
    retryConfig: { retries: 0 }, rejectRateLimitedCalls: true, timeout: 12000
  }) });
  app.event('member_joined_channel', async (eventData) => {
    try {
      const result = await welcome(eventData);
      if (result.kind === 'accepted' || result.kind === 'unavailable') log('channel_welcome', result);
    } catch {
      log('channel_welcome_error', {});
    }
  });
} else if (welcomePlan.kind === 'unavailable') {
  log('channel_welcome', welcomePlan);
}

// Known gap: one conversations.replies call per tracked thread, no backoff. See docs/known-gaps.md.
async function pollTrackedThreads() {
  for (const row of db.getThreads()) {
    if (!row.last_seen_ts) continue;
    try {
      const response = await app.client.conversations.replies({
        channel: row.channel_id,
        ts: row.thread_ts,
        limit: 200
      });
      const messages = response.messages || [];
      const last = messages[messages.length - 1];
      if (last && last.ts !== row.last_seen_ts) {
        db.updateThreadLastSeen(last.ts, row.channel_id, row.thread_ts);
        await onEvent({ event: last });
      }
    } catch {
      log('thread_poll_error', { channel_id: row.channel_id });
    }
  }
}

const pollTimer = setInterval(pollTrackedThreads, config.threadPollMs);
pollTimer.unref();

const ackTimer = setInterval(() => {
  relay.expireStale().catch(() => log('ack_expire_error', {}));
}, 30000);
ackTimer.unref();

const replyServer = createReplyServer({
  relay,
  actionDispatcher,
  db,
  config,
  isAckPresent,
  port: Number(process.env.REPLY_HTTP_PORT || 8787)
});

if (config.emailRelayEnabled) {
  const emailRelay = createEmailRelay({ config, relay, isAckPresent });
  await emailRelay.start();
}

await app.start();
log('nectic_started', { events: 'app_mention,message.im', transport: config.pingTransport });

function shutdown() {
  clearInterval(pollTimer);
  clearInterval(ackTimer);
  replyServer.close();
  db.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
