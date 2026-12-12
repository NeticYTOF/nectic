import 'dotenv/config';

export const MODEL = 'hy4-flash';

const REQUIRED_SLACK = [
  'SLACK_BOT_TOKEN',
  'SLACK_APP_TOKEN',
  'SLACK_BOT_USER_ID',
  'OWNER_SLACK_USER_ID'
];
const REQUIRED_CORE = ['OPENCODE_API_KEY', 'NTFY_TOPIC'];

function isPlaceholder(value) {
  return typeof value !== 'string' || value.length === 0 || value.startsWith('<');
}

export function loadConfig(env = process.env, { requireSlack = true } = {}) {
  const required = requireSlack ? [...REQUIRED_CORE, ...REQUIRED_SLACK] : REQUIRED_CORE;
  const missing = required.filter((key) => isPlaceholder(env[key]));
  if (missing.length) throw new Error('Missing or placeholder config keys: ' + missing.join(', '));

  return Object.freeze({
    openCodeApiKey: env.OPENCODE_API_KEY,
    openCodeBaseUrl: env.OPENCODE_BASE_URL || 'https://opencode.ai/zen/go/v1',
    model: MODEL,
    slackBotToken: env.SLACK_BOT_TOKEN,
    slackAppToken: env.SLACK_APP_TOKEN,
    botUserId: env.SLACK_BOT_USER_ID,
    ownerUserId: env.OWNER_SLACK_USER_ID,
    workspace: env.SLACK_WORKSPACE || '',
    ntfyTopic: env.NTFY_TOPIC,
    ntfyUrl: env.NTFY_URL || 'https://ntfy.sh',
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
      perModel: Number(env.MODEL_CALLS_PER_MINUTE || 20)
    }),
    threadPollMs: Number(env.THREAD_POLL_MS || 30000)
  });
}
