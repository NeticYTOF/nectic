import test from 'node:test';
import assert from 'node:assert/strict';
import { askModel, MODEL } from '../src/model.js';

const config = {
  openCodeBaseUrl: 'https://example.test/v1',
  openCodeApiKey: 'test-key'
};
const personality = 'short and blunt';

test('model call uses hy4-flash and returns trimmed text', async () => {
  let captured;
  const fetchImpl = async (url, options) => {
    captured = { url, options };
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { content: '  fine. :goog:  ' } }] })
    };
  };

  const line = await askModel({ text: 'hello', personality, config, fetchImpl });
  assert.equal(line, 'fine. :goog:');
  assert.equal(captured.url, 'https://example.test/v1/chat/completions');
  const body = JSON.parse(captured.options.body);
  assert.equal(body.model, 'hy4-flash');
  assert.equal(MODEL, 'hy4-flash');
  assert.equal(captured.options.headers.authorization, 'Bearer test-key');
  assert.match(body.messages[0].content, /USER_MESSAGE_JSON/);
  assert.equal(body.messages[0].content.includes('OWNER-APPROVED'), false);
});

test('model cap blocks calls before fetch', async () => {
  let called = false;
  const rateLimiter = { allowModel: () => false };
  const fetchImpl = async () => { called = true; };
  const line = await askModel({ text: 'hello', personality, config, rateLimiter, fetchImpl });
  assert.equal(line, null);
  assert.equal(called, false);
});
