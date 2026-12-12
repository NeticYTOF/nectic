import { authenticateOwner } from './auth.js';
import { log } from './log.js';

const STRING = 'string';
const INT = 'int';
const BOOL = 'boolean';

const ACTIONS = Object.freeze({
  read_channel_history: {
    path: ['conversations', 'history'],
    required: { channel: STRING },
    optional: { limit: INT, oldest: STRING, latest: STRING, cursor: STRING }
  },
  search_messages: {
    path: ['search', 'messages'],
    required: { query: STRING },
    optional: { channel_ids: STRING, count: INT, page: INT, sort: STRING, sort_dir: STRING }
  },
  post_message: {
    path: ['chat', 'postMessage'],
    required: { channel: STRING, text: STRING },
    optional: {}
  },
  reply_in_thread: {
    path: ['chat', 'postMessage'],
    required: { channel: STRING, thread_ts: STRING, text: STRING },
    optional: {}
  },
  add_reaction: {
    path: ['reactions', 'add'],
    required: { channel: STRING, timestamp: STRING, name: STRING },
    optional: {}
  },
  upload_file: {
    path: ['files', 'uploadV2'],
    required: { content: STRING, filename: STRING },
    optional: { channel_id: STRING, title: STRING, initial_comment: STRING }
  },
  set_channel_topic: {
    path: ['conversations', 'setTopic'],
    required: { channel: STRING, topic: STRING },
    optional: {}
  },
  lookup_user: {
    path: ['users', 'info'],
    required: { user: STRING },
    optional: { include_locale: BOOL }
  },
  list_channels: {
    path: ['conversations', 'list'],
    required: {},
    optional: { types: STRING, limit: INT, cursor: STRING, exclude_archived: BOOL }
  },
  pin_message: {
    path: ['pins', 'add'],
    required: { channel: STRING, timestamp: STRING },
    optional: {}
  }
});

export function actionNames() {
  return Object.keys(ACTIONS);
}

function typeMatches(type, value) {
  if (type === STRING) return typeof value === 'string';
  if (type === INT) return Number.isInteger(value);
  if (type === BOOL) return typeof value === 'boolean';
  return false;
}

export function validateActionRequest({ action, args }) {
  if (typeof action !== 'string' || !Object.prototype.hasOwnProperty.call(ACTIONS, action)) {
    return { ok: false, error: { code: 'unknown_action', message: 'Unknown action' } };
  }
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    return { ok: false, error: { code: 'invalid_arguments', message: 'Arguments must be an object' } };
  }

  const spec = ACTIONS[action];
  const allowed = new Set([...Object.keys(spec.required), ...Object.keys(spec.optional)]);
  for (const key of Object.keys(args)) {
    if (!allowed.has(key)) {
      return { ok: false, error: { code: 'invalid_arguments', message: 'Unknown argument: ' + key } };
    }
  }
  for (const [key, type] of Object.entries(spec.required)) {
    if (!Object.prototype.hasOwnProperty.call(args, key) || !typeMatches(type, args[key])) {
      return { ok: false, error: { code: 'invalid_arguments', message: 'Invalid or missing argument: ' + key } };
    }
  }
  for (const [key, type] of Object.entries(spec.optional)) {
    if (Object.prototype.hasOwnProperty.call(args, key) && !typeMatches(type, args[key])) {
      return { ok: false, error: { code: 'invalid_arguments', message: 'Invalid argument: ' + key } };
    }
  }

  const normalized = {};
  for (const key of Object.keys(args)) normalized[key] = args[key];
  return { ok: true, path: spec.path, args: normalized };
}

function slackFailure(raw) {
  if (raw === 'ratelimited' || raw === 'slack_webapi_rate_limited_error') {
    return { ok: false, error: { code: 'rate_limited', message: 'Slack rate limit reached' } };
  }
  return { ok: false, error: { code: 'slack_api_error', message: 'Slack API call failed' } };
}

async function authorizedCall({ secret, actorUserId, config, client, path, args }) {
  const auth = authenticateOwner({ secret, actorUserId }, config);
  if (!auth.ok) return auth;

  const target = path.slice(0, -1).reduce((node, key) => (node ? node[key] : undefined), client);
  const method = target ? target[path[path.length - 1]] : undefined;
  if (typeof method !== 'function') return slackFailure('missing_method');

  try {
    const response = await method.call(target, args);
    if (response && response.ok === false) return slackFailure(response.error);
    return { ok: true, result: response };
  } catch (error) {
    return slackFailure(error?.data?.error || error?.code);
  }
}

export function createActionDispatcher({ config, client }) {
  return {
    async dispatch({ secret, actorUserId, action, args }) {
      const auth = authenticateOwner({ secret, actorUserId }, config);
      if (!auth.ok) return auth;

      const validated = validateActionRequest({ action, args });
      if (!validated.ok) return validated;

      const result = await authorizedCall({
        secret,
        actorUserId,
        config,
        client,
        path: validated.path,
        args: validated.args
      });
      log('action_result', { action, ok: result.ok, code: result.error ? result.error.code : '' });
      return result;
    }
  };
}
