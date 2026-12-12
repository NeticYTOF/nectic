import { authenticateOwner } from '../auth.js';
import { log } from '../log.js';

export const T = Object.freeze({
  STRING: 'string',
  INT: 'int',
  BOOL: 'boolean',
  ARRAY: 'array',
  STRING_ARRAY: 'string_array',
  OBJECT: 'object'
});

export function define(name, path, required = {}, optional = {}, options = {}) {
  return { name, path, required, optional, userToken: false, ...options };
}

export function resource(name, specs) {
  return Object.freeze({ name, specs: Object.freeze(specs) });
}

function matches(type, value) {
  if (type === T.STRING) return typeof value === 'string';
  if (type === T.INT) return Number.isInteger(value);
  if (type === T.BOOL) return typeof value === 'boolean';
  if (type === T.ARRAY) return Array.isArray(value);
  if (type === T.STRING_ARRAY) return Array.isArray(value) && value.every((item) => typeof item === 'string');
  if (type === T.OBJECT) return value !== null && typeof value === 'object' && !Array.isArray(value);
  return false;
}

function failure(code, message) {
  return { ok: false, error: { code, message } };
}

export function validateSpec(spec, args) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    return failure('invalid_arguments', 'Arguments must be an object');
  }

  const allowed = new Set([...Object.keys(spec.required), ...Object.keys(spec.optional)]);
  for (const key of Object.keys(args)) {
    if (!allowed.has(key)) return failure('invalid_arguments', 'Unknown argument: ' + key);
  }
  for (const [key, type] of Object.entries(spec.required)) {
    if (!Object.prototype.hasOwnProperty.call(args, key) || !matches(type, args[key])) {
      return failure('invalid_arguments', 'Invalid or missing argument: ' + key);
    }
  }
  for (const [key, type] of Object.entries(spec.optional)) {
    if (Object.prototype.hasOwnProperty.call(args, key) && !matches(type, args[key])) {
      return failure('invalid_arguments', 'Invalid argument: ' + key);
    }
  }
  for (const [key, values] of Object.entries(spec.enum || {})) {
    if (Object.prototype.hasOwnProperty.call(args, key) && !values.includes(args[key])) {
      return failure('invalid_arguments', 'Invalid value for argument: ' + key);
    }
  }
  if (spec.custom) {
    const problem = spec.custom(args);
    if (problem) return failure('invalid_arguments', problem);
  }

  const normalized = {};
  for (const key of Object.keys(args)) normalized[key] = args[key];
  return { ok: true, args: normalized };
}

export function slackFailure(raw) {
  if (raw === 'ratelimited' || raw === 'slack_webapi_rate_limited_error') {
    return failure('rate_limited', 'Slack rate limit reached');
  }
  if (raw === 'canvas_not_found' || raw === 'access_denied' || raw === 'no_permission') {
    return failure('permission_not_found', 'Canvas or resource unavailable to this token');
  }
  return failure('slack_api_error', 'Slack API call failed');
}

export async function invoke({ spec, args, auth, config, client, userClient }) {
  const owner = authenticateOwner(auth, config);
  if (!owner.ok) return owner;

  const validated = validateSpec(spec, args);
  if (!validated.ok) return validated;

  if (spec.userToken && (!config.userToken || !userClient)) {
    return failure('user_token_required', 'Slack user token is not configured');
  }

  const recheck = authenticateOwner(auth, config);
  if (!recheck.ok) return recheck;

  const callClient = spec.userToken ? userClient : client;
  const target = spec.path.slice(0, -1).reduce((node, key) => (node ? node[key] : undefined), callClient);
  const method = target ? target[spec.path[spec.path.length - 1]] : undefined;
  if (typeof method !== 'function') return slackFailure('missing_method');

  const callArgs = spec.build ? spec.build(validated.args) : validated.args;
  try {
    const response = await method.call(target, callArgs);
    if (response && response.ok === false) return slackFailure(response.error);
    return { ok: true, result: response };
  } catch (error) {
    return slackFailure(error?.data?.error || error?.code);
  }
}

export function recordResult(spec, result) {
  log('action_result', {
    action: spec.name,
    ok: result.ok,
    code: result.error ? result.error.code : ''
  });
  return result;
}
