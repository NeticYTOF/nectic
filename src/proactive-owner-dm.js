import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';

const INTERVAL_MS = 15 * 60 * 1000;
const fail = (reason) => ({ ok: false, reason });

export function ownsPrivateConfig(path, { uid = process.getuid?.(), stat = lstatSync } = {}) {
  if (!Number.isInteger(uid)) return false;
  try {
    const file = stat(path);
    return file.isFile() && file.uid === uid && (file.mode & 0o077) === 0;
  } catch {
    return false;
  }
}

export async function sendOwnerNotice({ config, client, ledger, text, operatorAuthorized, now = Date.now }) {
  if (operatorAuthorized !== true) return fail('operator_required');
  if (typeof text !== 'string' || !text.trim() || text.length > 1500) return fail('invalid_notice');
  const owner = config.ownerUserId;
  if (typeof owner !== 'string' || !/^[UW][A-Z0-9]+$/.test(owner) || owner === config.botUserId) {
    return fail('owner_unverified');
  }
  if (!Array.isArray(config.botOauthScopes)) return fail('scopes_unverified');
  if (!config.botOauthScopes.includes('im:write')) return fail('missing_im_write');
  if (!config.botOauthScopes.includes('chat:write')) return fail('missing_chat_write');
  const digest = createHash('sha256').update(text).digest('hex');
  const claim = ledger.claim(digest, now(), INTERVAL_MS);
  if (claim !== 'reserved') return fail(claim);
  let opened;
  try {
    opened = await client.conversations.open({ users: owner });
  } catch (error) {
    ledger.release(digest);
    return fail(error?.data?.error === 'missing_scope' ? 'missing_im_write' : 'dm_open_failed');
  }
  const channel = opened?.channel?.id;
  if (opened?.ok !== true || typeof channel !== 'string' || !/^D[A-Z0-9]+$/.test(channel)) {
    ledger.release(digest);
    return fail(opened?.error === 'missing_scope' ? 'missing_im_write' : 'dm_open_failed');
  }
  try {
    const posted = await client.chat.postMessage({ channel, text, mrkdwn: false, unfurl_links: false, unfurl_media: false });
    if (posted?.error === 'missing_scope') {
      ledger.release(digest);
      return fail('missing_chat_write');
    }
    if (posted?.ok !== true || typeof posted.ts !== 'string' || !/^\d+\.\d+$/.test(posted.ts)) {
      return fail('delivery_unverified');
    }
    ledger.confirm(digest, posted.ts);
    return { ok: true, ts: posted.ts };
  } catch (error) {
    if (error?.data?.error === 'missing_scope') {
      ledger.release(digest);
      return fail('missing_chat_write');
    }
    return fail('delivery_unverified');
  }
}
