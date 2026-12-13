const channelTypes = ['public_channel', 'private_channel', 'im', 'mpim'];
const read = [['channels:read'], ['groups:read'], ['im:read'], ['mpim:read']];
const history = [['channels:history'], ['groups:history'], ['im:history'], ['mpim:history']];
const topic = [
  ['channels:manage', 'channels:write.topic'], ['groups:write', 'groups:write.topic'],
  ['im:write', 'im:write.topic'], ['mpim:write', 'mpim:write.topic']
];
const manage = [['channels:manage', 'channels:write'], ['groups:write'], ['im:write'], ['mpim:write']];
const invites = [['channels:manage', 'channels:write.invites'], ['groups:write', 'groups:write.invites']];
const byChannel = new Map([
  ['conversations.history', history], ['conversations.replies', history], ['conversations.members', read],
  ['conversations.setTopic', topic], ['conversations.setPurpose', topic],
  ['conversations.leave', manage], ['conversations.rename', manage], ['conversations.archive', manage],
  ['conversations.invite', invites]
]);
const fixed = new Map([
  ['conversations.join', ['channels:join']],
  ['chat.postMessage', ['chat:write']], ['chat.update', ['chat:write']], ['chat.delete', ['chat:write']],
  ['chat.scheduleMessage', ['chat:write']], ['chat.deleteScheduledMessage', ['chat:write']],
  ['chat.scheduledMessages.list', []],
  ['reactions.add', ['reactions:write']], ['reactions.remove', ['reactions:write']], ['reactions.get', ['reactions:read']],
  ['files.upload', ['files:write']], ['files.list', ['files:read']], ['files.info', ['files:read']],
  ['files.delete', ['files:write']], ['files.comments.delete', ['files:write']],
  ['pins.add', ['pins:write']], ['pins.remove', ['pins:write']], ['pins.list', ['pins:read']],
  ['bookmarks.list', ['bookmarks:read']], ['bookmarks.add', ['bookmarks:write']], ['bookmarks.remove', ['bookmarks:write']],
  ['usergroups.list', ['usergroups:read']], ['usergroups.users.list', ['usergroups:read']],
  ['usergroups.create', ['usergroups:write']], ['usergroups.update', ['usergroups:write']],
  ['users.list', ['users:read']], ['users.info', ['users:read']], ['users.getPresence', ['users:read']],
  ['users.profile.get', ['users.profile:read']], ['users.profile.set', ['users.profile:write']],
  ['emoji.list', ['emoji:read']], ['team.info', ['team:read']],
  ['reminders.add', ['reminders:write']], ['reminders.delete', ['reminders:write']], ['reminders.list', ['reminders:read']],
  ['dnd.info', ['dnd:read']], ['dnd.setSnooze', ['dnd:write']],
  ['canvases.create', ['canvases:write']], ['canvases.edit', ['canvases:write']],
  ['canvases.delete', ['canvases:write']], ['canvases.access.set', ['canvases:write']],
  ['canvases.sections.lookup', ['canvases:read']], ['search.messages', ['search:read']]
]);

function fail(code, message) {
  return { ok: false, error: { code, message } };
}

function missing(scopes, alternatives) {
  return alternatives.length > 0 && !alternatives.some((scope) => scopes.has(scope));
}

function denied(alternatives, operation = '') {
  return fail('missing_scope', `Slack OAuth scope required${operation ? ' for ' + operation : ''}: ${alternatives.join(' or ')}`);
}

function channelIndex(channel) {
  if (channel?.is_im === true) return 2;
  if (channel?.is_mpim === true) return 3;
  if (channel?.is_private === true || channel?.is_group === true) return 1;
  if (channel?.is_channel === true && channel?.is_private === false) return 0;
  return -1;
}

export async function verifyActionScope({ spec, args, scopes, client }) {
  if (scopes === null) return fail('scopes_unverified', 'Slack OAuth scopes have not been verified for this token');
  // The production app always supplies a verified scope list or null. Standalone dispatcher callers may omit it.
  if (scopes === undefined) return null;
  const granted = new Set(scopes);
  const method = spec.path.join('.');
  if (fixed.has(method)) {
    const alternatives = fixed.get(method);
    return missing(granted, alternatives) ? denied(alternatives) : null;
  }
  if (method === 'conversations.list') {
    for (const type of (args.types ?? 'public_channel').split(',')) {
      const index = channelTypes.indexOf(type.trim());
      if (index < 0) return fail('invalid_arguments', 'Unknown Slack conversation type');
      if (missing(granted, read[index])) return denied(read[index], channelTypes[index]);
    }
    return null;
  }
  if (method === 'conversations.open') {
    const alternatives = args.users.split(',').map((user) => user.trim()).filter(Boolean).length === 1 ? ['im:write'] : ['mpim:write'];
    return missing(granted, alternatives) ? denied(alternatives) : null;
  }
  if (method === 'conversations.info') {
    const alternatives = read.flat();
    return missing(granted, alternatives) ? denied(alternatives) : null;
  }
  if (byChannel.has(method)) {
    const variants = byChannel.get(method);
    if (variants.every((scopes) => missing(granted, scopes))) return denied(variants.flat());
    // Some private channels have a C prefix. Use Slack's returned type, not the ID prefix or a caller claim.
    const lookupAlternatives = read.flat();
    if (missing(granted, lookupAlternatives)) return denied(lookupAlternatives, 'conversation lookup');
    let result;
    try {
      result = await client.conversations.info({ channel: args.channel });
    } catch (error) {
      const raw = error?.data?.error;
      if (raw === 'missing_scope') return denied(lookupAlternatives, 'conversation lookup');
      if (raw === 'ratelimited' || error?.code === 'slack_webapi_rate_limited_error') {
        return fail('rate_limited', 'Slack rate limit reached');
      }
    }
    const index = result?.ok === true ? channelIndex(result.channel) : -1;
    if (index < 0) return fail('conversation_unverified', 'Slack could not verify the conversation type or the bot cannot see that conversation');
    const alternatives = variants[index];
    if (!alternatives) return fail('unsupported_conversation', 'Slack does not support this action for that conversation type');
    return missing(granted, alternatives) ? denied(alternatives, channelTypes[index]) : null;
  }
  return fail('unsupported_action', 'Slack does not document this action for the current API');
}
