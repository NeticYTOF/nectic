import { timingSafeEqual } from 'node:crypto';
import { isOwner } from './gates.js';

export function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function authenticateOwner({ secret, actorUserId }, config) {
  if (!sameSecret(secret, config.relaySharedSecret)) {
    return { ok: false, error: { code: 'unauthorized', message: 'Invalid owner credential' } };
  }
  if (!isOwner(actorUserId, config.ownerUserId)) {
    return { ok: false, error: { code: 'forbidden', message: 'Owner-only action' } };
  }
  return { ok: true, actorUserId };
}
