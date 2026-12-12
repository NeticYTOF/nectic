import test from 'node:test';
import assert from 'node:assert/strict';
import { createActionDispatcher, validateActionRequest, actionNames } from '../src/actions.js';

const config = { ownerUserId: 'U_OWNER', relaySharedSecret: 's3cr3t' };
const owner = { secret: 's3cr3t', actorUserId: 'U_OWNER' };

const cases = [
  { action: 'read_channel_history', args: { channel: 'C1', limit: 5 }, path: 'conversations.history' },
  { action: 'search_messages', args: { query: 'hello', count: 10 }, path: 'search.messages' },
  { action: 'post_message', args: { channel: 'C1', text: 'hi' }, path: 'chat.postMessage' },
  { action: 'reply_in_thread', args: { channel: 'C1', thread_ts: '1.1', text: 'hi' }, path: 'chat.postMessage' },
  { action: 'add_reaction', args: { channel: 'C1', timestamp: '1.1', name: 'goog' }, path: 'reactions.add' },
  { action: 'upload_file', args: { content: 'data', filename: 'a.txt', channel_id: 'C1' }, path: 'files.uploadV2' },
  { action: 'set_channel_topic', args: { channel: 'C1', topic: 'new topic' }, path: 'conversations.setTopic' },
  { action: 'lookup_user', args: { user: 'U2' }, path: 'users.info' },
  { action: 'list_channels', args: { types: 'public_channel', limit: 2 }, path: 'conversations.list' },
  { action: 'pin_message', args: { channel: 'C1', timestamp: '1.1' }, path: 'pins.add' }
];

function makeClient(overrides = {}) {
  const calls = [];
  const record = (path) => async (args) => {
    calls.push({ path, args });
    if (overrides[path]) return overrides[path](args);
    return { ok: true };
  };
  return {
    calls,
    client: {
      conversations: {
        history: record('conversations.history'),
        setTopic: record('conversations.setTopic'),
        list: record('conversations.list')
      },
      search: { messages: record('search.messages') },
      chat: { postMessage: record('chat.postMessage') },
      reactions: { add: record('reactions.add') },
      files: { uploadV2: record('files.uploadV2') },
      users: { info: record('users.info') },
      pins: { add: record('pins.add') }
    }
  };
}

test('all ten actions are exposed', () => {
  assert.deepEqual(actionNames().sort(), cases.map((item) => item.action).sort());
});

for (const item of cases) {
  test(item.action + ' passes exact validated arguments for the owner', async () => {
    const { client, calls } = makeClient();
    const dispatcher = createActionDispatcher({ config, client });
    const before = structuredClone(item.args);
    Object.freeze(item.args);
    const result = await dispatcher.dispatch({ ...owner, action: item.action, args: item.args });
    assert.equal(result.ok, true);
    assert.deepEqual(item.args, before);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].path, item.path);
    assert.deepEqual(calls[0].args, before);
  });

  test(item.action + ' rejects non-owner and bad secret before any Slack call', async () => {
    const { client, calls } = makeClient();
    const dispatcher = createActionDispatcher({ config, client });
    const nonOwner = await dispatcher.dispatch({ ...owner, actorUserId: 'U_OTHER', action: item.action, args: item.args });
    assert.equal(nonOwner.ok, false);
    assert.equal(nonOwner.error.code, 'forbidden');
    const badSecret = await dispatcher.dispatch({ ...owner, secret: 'wrong', action: item.action, args: item.args });
    assert.equal(badSecret.ok, false);
    assert.equal(badSecret.error.code, 'unauthorized');
    assert.equal(calls.length, 0);
  });
}

test('unknown actions and malformed arguments are rejected', async () => {
  const { client, calls } = makeClient();
  const dispatcher = createActionDispatcher({ config, client });
  assert.equal((await dispatcher.dispatch({ ...owner, action: 'delete_everything', args: {} })).error.code, 'unknown_action');
  assert.equal((await dispatcher.dispatch({ ...owner, action: 'post_message', args: { channel: 'C1' } })).error.code, 'invalid_arguments');
  assert.equal((await dispatcher.dispatch({ ...owner, action: 'post_message', args: { channel: 1, text: 'hi' } })).error.code, 'invalid_arguments');
  assert.equal((await dispatcher.dispatch({ ...owner, action: 'post_message', args: { channel: 'C1', text: 'hi', extra: true } })).error.code, 'invalid_arguments');
  assert.equal((await dispatcher.dispatch({ ...owner, action: 'post_message', args: [] })).error.code, 'invalid_arguments');
  assert.equal(validateActionRequest({ action: 'pin_message', args: { channel: 'C1', timestamp: '1.1' } }).ok, true);
  assert.equal(calls.length, 0);
});

test('Slack API errors and rate limits are handled without leaking the secret', async () => {
  const limited = makeClient({ 'chat.postMessage': async () => ({ ok: false, error: 'ratelimited' }) });
  const limitedResult = await createActionDispatcher({ config, client: limited.client }).dispatch({
    ...owner, action: 'post_message', args: { channel: 'C1', text: 'hi' }
  });
  assert.equal(limitedResult.error.code, 'rate_limited');

  const thrown = makeClient({ 'chat.postMessage': async () => { throw new Error('token ' + config.relaySharedSecret); } });
  const thrownResult = await createActionDispatcher({ config, client: thrown.client }).dispatch({
    ...owner, action: 'post_message', args: { channel: 'C1', text: 'hi' }
  });
  assert.equal(thrownResult.error.code, 'slack_api_error');
  assert.equal(JSON.stringify(thrownResult).includes(config.relaySharedSecret), false);
});
