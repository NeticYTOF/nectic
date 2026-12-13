import 'dotenv/config';


const REQUIRED_SLACK = [
  'SLACK_BOT_TOKEN',
  'SLACK_APP_TOKEN',
  'SLACK_BOT_USER_ID',
  'OWNER_SLACK_USER_ID'
];
const REQUIRED_CORE = ['NTFY_TOPIC', 'RELAY_SHARED_SECRET'];

function isPlaceholder(value) {
  return typeof value !== 'string' || value.length === 0 || value.startsWith('<');
}

function verifiedScopes(value) {
  return typeof value === 'string' && value.trim()
    ? Object.freeze(value.split(',').map((part) => part.trim()).filter(Boolean))
    : null;
}

export function loadConfig(env = process.env, { requireSlack = true } = {}) {
  const required = requireSlack ? [...REQUIRED_CORE, ...REQUIRED_SLACK] : REQUIRED_CORE;
  const missing = required.filter((key) => isPlaceholder(env[key]));
  if (missing.length) throw new Error('Missing or placeholder config keys: ' + missing.join(', '));
  // Anything other than these three values used to fall through to ntfy silently,
  // which is how a typo published Slack text to a public topic. Refuse it instead.
  const transport = (env.PING_TRANSPORT ?? '').trim();
  if (transport !== '' && transport !== 'worker' && transport !== 'ntfy' && transport !== 'local') {
    throw new Error('PING_TRANSPORT must be "worker", "ntfy", "local" or unset, got "' + transport + '"');
  }
  if (transport === 'local') {
    // "local" was never a transport: it fell through to ntfy. Keep existing
    // deployments starting, but say so, because the value reads like a setting.
    console.warn('[nectic] PING_TRANSPORT=local is deprecated and selects ntfy; set PING_TRANSPORT=ntfy');
  }
  if (transport === 'worker' && (isPlaceholder(env.WORKER_URL) || isPlaceholder(env.WORKER_TOKEN))) {
    throw new Error('PING_TRANSPORT=worker requires WORKER_URL and WORKER_TOKEN');
  }

  return Object.freeze({
    slackBotToken: env.SLACK_BOT_TOKEN,
    slackAppToken: env.SLACK_APP_TOKEN,
    userToken: env.SLACK_USER_TOKEN || '',
    botOauthScopes: verifiedScopes(env.SLACK_BOT_OAUTH_SCOPES),
    userOauthScopes: verifiedScopes(env.SLACK_USER_OAUTH_SCOPES),
    botUserId: env.SLACK_BOT_USER_ID,
    ownerUserId: env.OWNER_SLACK_USER_ID,
    workspace: env.SLACK_WORKSPACE || '',
    welcome: Object.freeze({
      enabled: env.SLACK_WELCOME_ENABLED === 'true',
      teamId: env.SLACK_WELCOME_TEAM_ID || '',
      channelId: env.SLACK_WELCOME_CHANNEL_ID || '',
      fileId: env.SLACK_WELCOME_FILE_ID || '',
      text: env.SLACK_WELCOME_TEXT || '',
      rsvpUrl: env.SLACK_WELCOME_RSVP_URL || ''
    }),
    ntfyTopic: env.NTFY_TOPIC,
    ntfyUrl: env.NTFY_URL || 'https://ntfy.sh',
    relaySharedSecret: env.RELAY_SHARED_SECRET,
    relayExpectedFrom: env.RELAY_EXPECTED_FROM || '',
    emailRelayEnabled: env.EMAIL_RELAY_ENABLED === 'true',
    mail: Object.freeze({
      smtpHost: env.SMTP_HOST || '',
      smtpPort: Number(env.SMTP_PORT || 587),
      smtpUser: env.SMTP_USER || '',
      smtpPass: env.SMTP_PASS || '',
      imapHost: env.IMAP_HOST || '',
      imapPort: Number(env.IMAP_PORT || 993),
      from: env.MAIL_FROM || '',
      expectedFrom: env.MAIL_EXPECTED_FROM || '',
      sharedSecret: env.MAIL_SHARED_SECRET || ''
    }),
    limits: Object.freeze({
      perUser: Number(env.USER_CALLS_PER_MINUTE || 10),
      perChannel: Number(env.CHANNEL_CALLS_PER_MINUTE || 20),
      perPublish: Number(env.PUBLISH_CALLS_PER_MINUTE || 20)
    }),
    lazyReplyHistory: env.LAZY_REPLY_HISTORY === 'true',
    replyTimingEnabled: env.REPLY_TIMING_ENABLED === 'true',
    // 0 keeps one request per message. 5000-10000 merges a burst in one thread into one request.
    coalesceMs: Number(env.COALESCE_MS || 0),
    threadPollMs: Number(env.THREAD_POLL_MS || 30000),
    pingTransport: transport === 'worker' ? 'worker' : 'ntfy',
    workerUrl: (env.WORKER_URL || '').replace(/\/+$/, ''),
    workerToken: env.WORKER_TOKEN || '',
    // WORKER_REPLY_LOOP=off switches the worker reply loop off without editing code.
    workerReplyLoopEnabled: env.WORKER_REPLY_LOOP !== 'off',
    // Hand-off is off while HANDOFF_PREFIX is empty. When set, an owner message starting with it
    // is routed through the normal escalation as a hand-off: a "started" line now, the result later.
    handoffPrefix: (env.HANDOFF_PREFIX || '').trim(),
    handoffStartedText: env.HANDOFF_STARTED_TEXT || 'starting on this now. i will post the result here when it is done.',
    // How often a long-open request's bubble is refreshed to say it is still running. Closes nothing.
    noticeIntervalMs: Number(env.STILL_RUNNING_INTERVAL_MS || env.HANDOFF_TIMEOUT_MS || 1800000),
    // Cap on the still-running lines: at most this many (the last one is the final "still here" line),
    // and no more once the request is this old. The request itself stays open either way.
    maxNotices: Number(env.STILL_RUNNING_MAX_NOTICES || 4),
    noticeWindowMs: Number(env.STILL_RUNNING_WINDOW_MS || 10800000),
    // A reply stream that opened but never sent its final piece, and whose last piece is older than
    // this, gets one closing piece marked final. Closes no request on a timer; default 15 minutes.
    streamIdleMs: Number(env.STREAM_IDLE_CLOSE_MS || 900000),
    streamClosedText: env.STREAM_CLOSED_TEXT || 'that is where it got to.',
    finalNoticeText: env.STILL_RUNNING_FINAL_TEXT || 'still here. i will stop posting updates, but if the work lands the result will show up in this thread.',
    stillRunningText: env.STILL_RUNNING_TEXT || 'still working on this. the answer will land here when it is done.',
    handoffStillRunningText: env.HANDOFF_STILL_RUNNING_TEXT || 'still working on this. the result will land here when it is done.',
    handoffNotStartedText: env.HANDOFF_NOT_STARTED_TEXT || 'i could not start this one, so nothing was handed off. ping me again.',
    handoffExpiredText: env.HANDOFF_EXPIRED_TEXT || 'this one was started but no result came back, so nothing more to post. ping me again if you still need it.',
    ackText: env.ACK_TEXT || 'on it - thinking it through...'
  });
}
