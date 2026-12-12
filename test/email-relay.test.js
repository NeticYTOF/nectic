import test from 'node:test';
import assert from 'node:assert/strict';
import { validateInboundMail, INSTINCT_ADDRESS } from '../src/email-relay.js';

const config = {
  relaySharedSecret: 'relay-secret',
  mail: { sharedSecret: 'mail-secret', expectedFrom: 'instinct@example.com' }
};

function headers(secret, from) {
  const map = new Map();
  if (secret) map.set('x-nectic-secret', secret);
  if (from) map.set('from', from);
  return map;
}

test('outbound address is fixed', () => {
  assert.equal(INSTINCT_ADDRESS, '1mktnl@mail.instinct.com');
});

test('inbound mail requires secret and expected From', () => {
  assert.equal(validateInboundMail({
    headers: headers('mail-secret', 'Instinct <instinct@example.com>'),
    config
  }), true);
  assert.equal(validateInboundMail({ headers: headers('wrong', 'instinct@example.com'), config }), false);
  assert.equal(validateInboundMail({ headers: headers('mail-secret', 'attacker@example.com'), config }), false);
  assert.equal(validateInboundMail({ headers: headers('', 'instinct@example.com'), config }), false);
});
