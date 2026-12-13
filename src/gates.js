const NAME_RE = /(^|[^\p{L}\p{N}_])nectic([^\p{L}\p{N}_]|$)/iu;

export function isOwner(userId, ownerUserId) {
  return typeof userId === 'string' && userId.length > 0 && userId === ownerUserId;
}

// A hand-off is an owner-only, explicit request: the message must start with the configured
// prefix (after an optional leading mention of the bot). Empty prefix means the feature is off.
export function isHandoffRequest(event, config) {
  const prefix = config?.handoffPrefix;
  if (!prefix || !isOwner(event?.user, config.ownerUserId)) return false;
  let text = typeof event.text === 'string' ? event.text.trimStart() : '';
  if (config.botUserId && text.startsWith('<@' + config.botUserId + '>')) text = text.slice(config.botUserId.length + 3).trimStart();
  return text.toLowerCase().startsWith(prefix.toLowerCase());
}

export function isAddressedToNectic(text, botUserId) {
  const raw = typeof text === 'string' ? text : '';
  if (botUserId && raw.includes('<@' + botUserId)) return true;
  return NAME_RE.test(raw);
}
