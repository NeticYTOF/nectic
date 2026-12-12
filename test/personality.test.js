import test from 'node:test';
import assert from 'node:assert/strict';
import * as personality from '../src/personality.js';

test('personality module exports exactly one string', () => {
  assert.deepEqual(Object.keys(personality), ['PERSONALITY']);
  assert.equal(typeof personality.PERSONALITY, 'string');
});

test('kept behavioural rules and tone', () => {
  const p = personality.PERSONALITY;
  assert.match(p, /compact\/concise/);
  assert.match(p, /slack formatting/);
  assert.match(p, /proud/);
  assert.match(p, /:uuh:/);
  assert.match(p, /:minion-tuff:/);
  assert.match(p, /hy4-flash/);
  assert.match(p, /@Nectic/);
});

test('removed legacy commands, brands, admins, hosting and dead templates', () => {
  const p = personality.PERSONALITY;
  for (const banned of [
    'LackBot', 'lackbot', 'baguette', 'B2B', 'b2b', 'Back To Basics',
    'Ricky', 'kman', 'Cris', 'U0AE3R4FR3R', '/lackbot-', 'Gemini',
    'Monday_left_baggy_broken', 'baguette_lore', 'ONLY USE THE NEXT CHAT LINES',
    'admins', 'Orgs'
  ]) {
    assert.equal(p.includes(banned), false, 'unexpected legacy text: ' + banned);
  }
});
