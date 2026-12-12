import test from 'node:test';
import assert from 'node:assert/strict';
import { createActionDispatcher, actionNames } from '../src/actions.js';
import { config, makeClient, owner, registerCase } from './helpers/actions.js';

registerCase({ action: 'search_messages', path: ['search', 'messages'], args: { query: 'hello' } });

test('search is absent from the action list without a user token', () => {
  assert.equal(actionNames({ userToken: false }).includes('search_messages'), false);
  assert.equal(actionNames({ userToken: true }).includes('search_messages'), true);
});

test('search is refused before any call when only the bot token exists', async () => {
  const { client, calls } = makeClient([['search', 'messages']]);
  const dispatcher = createActionDispatcher({
    config: { ...config, userToken: '' },
    client,
    userClient: undefined
  });
  const result = await dispatcher.dispatch({ ...owner, action: 'search_messages', args: { query: 'hello' } });
  assert.equal(result.error.code, 'user_token_required');
  assert.equal(calls.length, 0);
});
