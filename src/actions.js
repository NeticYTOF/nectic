import { authenticateOwner } from './auth.js';
import { invoke, recordResult, validateSpec } from './actions/common.js';
import { conversations } from './actions/conversations.js';
import { chat } from './actions/chat.js';
import { reactions } from './actions/reactions.js';
import { files } from './actions/files.js';
import { pins } from './actions/pins.js';
import { bookmarks } from './actions/bookmarks.js';
import { usergroups } from './actions/usergroups.js';
import { users } from './actions/users.js';
import { emoji } from './actions/emoji.js';
import { reminders } from './actions/reminders.js';
import { dnd } from './actions/dnd.js';
import { team } from './actions/team.js';
import { canvases } from './actions/canvases.js';
import { search } from './actions/search.js';

export const RESOURCES = Object.freeze([
  conversations, chat, reactions, files, pins, bookmarks, usergroups,
  users, emoji, reminders, dnd, team, canvases, search
]);

const SPECS = new Map(RESOURCES.flatMap((group) => group.specs.map((spec) => [spec.name, spec])));

export function actionNames({ userToken = false } = {}) {
  return [...SPECS.values()]
    .filter((spec) => !spec.unsupported && (!spec.userToken || userToken))
    .map((spec) => spec.name);
}

export function validateActionRequest({ action, args }) {
  const spec = SPECS.get(action);
  if (!spec) return { ok: false, error: { code: 'unknown_action', message: 'Unknown action' } };
  return validateSpec(spec, args);
}

export function createActionDispatcher({ config, client, userClient, fetchImpl = fetch }) {
  return {
    actions: () => actionNames({ userToken: Boolean(config.userToken) }),

    async dispatch({ secret, actorUserId, action, args }) {
      const owner = authenticateOwner({ secret, actorUserId }, config);
      if (!owner.ok) return owner;

      const spec = SPECS.get(action);
      if (!spec) return { ok: false, error: { code: 'unknown_action', message: 'Unknown action' } };
      if (spec.userToken && !config.userToken) {
        return { ok: false, error: { code: 'user_token_required', message: 'Slack user token is not configured' } };
      }

      const result = await invoke({
        spec,
        args,
        auth: { secret, actorUserId },
        config,
        client,
        userClient,
        fetchImpl
      });
      return recordResult(spec, result);
    }
  };
}
