import test from 'node:test';
import assert from 'node:assert/strict';
import { isAddressedToNectic, isOwner } from '../src/gates.js';

test('addressed detection requires a real mention or name', () => {
  assert.equal(isAddressedToNectic('<@U1> hi', 'U1'), true);
  assert.equal(isAddressedToNectic('<@U1|nectic> hi', 'U1'), true);
  assert.equal(isAddressedToNectic('hey Nectic, go', 'U1'), true);
  assert.equal(isAddressedToNectic('synectic thing', 'U1'), false);
  assert.equal(isAddressedToNectic('hello there', 'U1'), false);
  assert.equal(isAddressedToNectic('', 'U1'), false);
});

test('owner check is strict before any non-relay action', () => {
  assert.equal(isOwner('U_OWNER', 'U_OWNER'), true);
  assert.equal(isOwner('u_owner', 'U_OWNER'), false);
  assert.equal(isOwner(undefined, 'U_OWNER'), false);
  assert.equal(isOwner('U_OTHER', 'U_OWNER'), false);
});
