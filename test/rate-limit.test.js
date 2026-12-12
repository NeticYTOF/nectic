import test from 'node:test';
import assert from 'node:assert/strict';
import { RateLimiter } from '../src/rate-limit.js';

test('rate limiter enforces per user, per channel and publish caps', () => {
  let t = 1000;
  const limiter = new RateLimiter({ perUser: 2, perChannel: 1, perPublish: 2, windowMs: 60, now: () => t });

  assert.equal(limiter.allow('U1', 'C1'), true);
  assert.equal(limiter.allow('U1', 'C1'), false);
  assert.equal(limiter.allow('U2', 'C1'), false);
  assert.equal(limiter.allow('U2', 'C2'), true);

  assert.equal(limiter.allowPublish(), true);
  assert.equal(limiter.allowPublish(), true);
  assert.equal(limiter.allowPublish(), false);

  t += 61;
  assert.equal(limiter.allow('U1', 'C1'), true);
  assert.equal(limiter.allowPublish(), true);
});
