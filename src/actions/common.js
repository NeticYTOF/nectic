import { authenticateOwner } from '../auth.js';
import { log } from '../log.js';
import { verifyActionScope } from './scopes.js';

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
  if (raw === 'unauthorized' || raw === 'forbidden') return failure(raw, 'Owner authentication failed');
  if (raw === 'upload_transfer_failed' || raw === 'invalid_upload_ticket') return failure(raw, 'Slack did not accept the file upload; it was not shared');
  if (raw === 'missing_scope') return failure('missing_scope', 'Slack reports a missing OAuth scope; verify the installed token grants');
  if (raw === 'not_allowed_token_type') return failure('unsupported_token', 'Slack does not allow this token type for the action');
  if (raw === 'not_in_channel' || raw === 'channel_not_found') return failure('channel_unavailable', 'The bot cannot access that Slack conversation');
  if (raw === 'method_deprecated' || raw === 'deprecated_endpoint' || raw === 'unknown_method' || raw === 'missing_method') return failure('unsupported_action', 'Slack does not support this action for this client');
  return failure('slack_api_error', 'Slack API call failed');
}

export async function invoke({ spec, args, auth, config, client, userClient, fetchImpl }) {
  const owner = authenticateOwner(auth, config);
  if (!owner.ok) return owner;

  const validated = validateSpec(spec, args);
  if (!validated.ok) return validated;

  if (spec.userToken && (!config.userToken || !userClient)) {
    return failure('user_token_required', 'Slack user token is not configured');
  }

  if (spec.unsupported) return failure('unsupported_action', spec.unsupported);
  const callClient = spec.userToken ? userClient : client;
  const checkOwner = () => authenticateOwner(auth, config);
  const scopeRejection = await verifyActionScope({
    spec, args: validated.args, scopes: spec.userToken ? config.userOauthScopes : config.botOauthScopes,
    client: callClient
  });
  if (scopeRejection) return scopeRejection;
  const recheck = checkOwner();
  if (!recheck.ok) return recheck;

  const callArgs = spec.build ? spec.build(validated.args) : validated.args;
  try {
    let response;
    if (spec.execute) {
      response = await spec.execute({ args: callArgs, client: callClient, checkOwner, fetchImpl });
    } else {
      const target = spec.path.slice(0, -1).reduce((node, key) => node?.[key], callClient);
      const method = target?.[spec.path.at(-1)];
      if (typeof method !== 'function') return slackFailure('missing_method');
      response = await method.call(target, callArgs);
    }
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
