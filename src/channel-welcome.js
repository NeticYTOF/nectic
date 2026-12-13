const prefixId = (id, prefixes) => typeof id === 'string' && new RegExp(`^[${prefixes}][A-Z0-9]+$`).test(id);

function safeRsvp(raw) {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:' && !url.username && !url.password && !/[<>|]/.test(url.href)) return url.href;
  } catch {}
  return null;
}

const escapeSlack = (text) => text.replace(/[&<>]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char]);

function welcomeBody(plan, zineUrl) {
  let hasZineLink = false;
  const rsvp = safeRsvp(plan.rsvpUrl);
  const text = escapeSlack(plan.text).replace(/RSVP NOW!!|Read the zine/gi, (label) => {
    if (label.toLowerCase() === 'read the zine') {
      hasZineLink = true;
      return `<${zineUrl}|${label}>`;
    }
    return rsvp ? `<${rsvp}|${label}>` : label;
  });
  return hasZineLink ? text : `${text}\n\n<${zineUrl}|Read the zine>`;
}

export function welcomeStatus(config) {
  const plan = config.welcome;
  if (!plan?.enabled) return { kind: 'disabled' };
  if (!prefixId(plan.teamId, 'T') || !prefixId(plan.channelId, 'C') || !prefixId(plan.fileId, 'F') ||
      typeof plan.text !== 'string' || !plan.text.trim() || plan.text.length > 2500 ||
      (plan.rsvpUrl && !safeRsvp(plan.rsvpUrl))) {
    return { kind: 'unavailable', reason: 'welcome_config_invalid' };
  }
  if (!Array.isArray(config.botOauthScopes)) return { kind: 'unavailable', reason: 'scopes_unverified' };
  for (const scope of ['channels:read', 'chat:write', 'files:read']) {
    if (!config.botOauthScopes.includes(scope)) return { kind: 'unavailable', reason: 'missing_scope', scope };
  }
  return { kind: 'ready' };
}

function checkedFileLink(response, fileId, channelId) {
  const file = response?.file;
  if (response?.ok !== true || file?.id !== fileId || file.mimetype !== 'application/pdf') return null;
  if (!file.channels?.includes(channelId) && !file.groups?.includes(channelId) &&
      !Object.hasOwn(file.shares?.public ?? {}, channelId) && !Object.hasOwn(file.shares?.private ?? {}, channelId)) return null;
  try {
    const url = new URL(file.permalink);
    if (url.protocol !== 'https:' || !url.hostname.endsWith('.slack.com') || url.username || url.password ||
        !url.pathname.split('/').includes(fileId) || url.href.length > 1000 || /[<>|]/.test(url.href)) return null;
    return url.href;
  } catch {
    return null;
  }
}

const missingScope = (scope) => ({ kind: 'unavailable', reason: 'missing_scope', scope });
const errorCode = (error) => error?.data?.error;

export function createChannelWelcome({ config, client, db, now = Date.now }) {
  return async function welcome({ event, body }) {
    const status = welcomeStatus(config);
    if (status.kind !== 'ready') return status;
    const plan = config.welcome;
    if (body?.team_id !== plan.teamId || event?.type !== 'member_joined_channel' || event.channel !== plan.channelId ||
        !prefixId(event.user, 'UW') || event.user === config.botUserId) return { kind: 'ignored' };
    const key = [plan.teamId, plan.channelId, event.user];
    const previous = db.getChannelWelcome(...key);
    if (previous) return { kind: 'duplicate', reason: previous.state };

    let url;
    try {
      const response = await client.files.info({ file: plan.fileId });
      if (response?.error === 'missing_scope') return missingScope('files:read');
      url = checkedFileLink(response, plan.fileId, plan.channelId);
    } catch (error) {
      return errorCode(error) === 'missing_scope' ? missingScope('files:read')
        : { kind: 'unavailable', reason: 'zine_file_lookup_failed' };
    }
    if (!url) return { kind: 'unavailable', reason: 'zine_file_not_verified_in_channel' };
    if (!db.claimChannelWelcome(...key, now())) return { kind: 'duplicate', reason: 'claimed' };
    try {
      const body = welcomeBody(plan, url);
      // Set explicit manual links and suppress Slack's automatic mention/channel parsing.
      const blocks = body.length <= 3000 ? [{ type: 'section', text: { type: 'mrkdwn', text: body, verbatim: true } }] : [];
      const response = await client.chat.postEphemeral({
        channel: plan.channelId, user: event.user, text: body, link_names: false, parse: 'none',
        ...(blocks.length ? { blocks } : {})
      });
      if (response?.error === 'missing_scope') {
        db.releaseChannelWelcome(...key);
        return missingScope('chat:write');
      }
      if (response?.ok !== true || typeof response.message_ts !== 'string' || !/^\d+\.\d+$/.test(response.message_ts)) {
        return { kind: 'unavailable', reason: 'ephemeral_delivery_unverified' };
      }
      db.confirmChannelWelcome(...key, response.message_ts);
      return { kind: 'accepted' };
    } catch (error) {
      if (errorCode(error) === 'missing_scope') {
        db.releaseChannelWelcome(...key);
        return missingScope('chat:write');
      }
      if (['user_not_in_channel', 'channel_not_found', 'cannot_post_ephemeral', 'not_in_channel', 'user_not_found'].includes(errorCode(error))) {
        db.releaseChannelWelcome(...key);
        return { kind: 'unavailable', reason: errorCode(error) };
      }
      // Leave an ambiguous in-flight claim durable; another event must not post a duplicate.
      return { kind: 'unavailable', reason: 'ephemeral_delivery_unverified' };
    }
  };
}
