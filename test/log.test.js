import test from 'node:test';
import assert from 'node:assert/strict';
import { log } from '../src/log.js';

test('structured log drops token, secret and message-body fields', () => {
  const original = process.stdout.write;
  let output = '';
  process.stdout.write = (chunk) => { output += chunk; return true; };
  try {
    log('test_event', {
      request_id: 'req1',
      ms: 12,
      token: 'super-secret-token',
      text: 'private message body',
      secret_value: 'abc',
      question: 'a question'
    });
  } finally {
    process.stdout.write = original;
  }
  const parsed = JSON.parse(output.trim());
  assert.equal(parsed.event, 'test_event');
  assert.equal(parsed.request_id, 'req1');
  assert.equal(parsed.ms, 12);
  assert.equal(output.includes('super-secret-token'), false);
  assert.equal(output.includes('private message body'), false);
  assert.equal(output.includes('a question'), false);
});
