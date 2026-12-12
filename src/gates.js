const NAME_RE = /(^|[^\p{L}\p{N}_])nectic([^\p{L}\p{N}_]|$)/iu;

export function isOwner(userId, ownerUserId) {
  return typeof userId === 'string' && userId.length > 0 && userId === ownerUserId;
}

export function isAddressedToNectic(text, botUserId) {
  const raw = typeof text === 'string' ? text : '';
  if (botUserId && raw.includes('<@' + botUserId)) return true;
  return NAME_RE.test(raw);
}
