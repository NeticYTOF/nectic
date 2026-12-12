import test from 'node:test';
import assert from 'node:assert/strict';
import { RESOURCES, actionNames, createActionDispatcher } from '../src/actions.js';
import { config, makeClient, owner } from './helpers/actions.js';

const specs = RESOURCES.flatMap((group) => group.specs);

test('action registry has the deliberate surface', () => {
  assert.equal(actionNames({ userToken: true }).length, 62);
  assert.equal(actionNames({ userToken: false }).length, 61);
});

for (const spec of specs) {
  test(spec.name + ' rejects malformed arguments before any Slack call', async () => {
    const { client, calls } = makeClient([spec.path]);
    const badArgs = Object.keys(spec.required).length ? {} : { unexpected: true };
    const result = await createActionDispatcher({ config, client, userClient: client }).dispatch({
      ...owner, action: spec.name, args: badArgs
    });
    assert.equal(result.error.code, 'invalid_arguments');
    assert.equal(calls.length, 0);
  });
}

test('unknown actions are rejected after owner authentication', async () => {
  const { client } = makeClient([]);
  const dispatcher = createActionDispatcher({ config, client, userClient: client });
  const result = await dispatcher.dispatch({ ...owner, action: 'admin_users', args: {} });
  assert.equal(result.error.code, 'unknown_action');
  const unauth = await dispatcher.dispatch({ ...owner, secret: 'wrong', action: 'admin_users', args: {} });
  assert.equal(unauth.error.code, 'unauthorized');
});

test('rate limits, canvas permission results and thrown errors are sanitized', async () => {
  const limited = makeClient([['chat', 'postMessage']], {
    'chat.postMessage': async () => ({ ok: false, error: 'ratelimited' })
  });
  const limitedResult = await createActionDispatcher({ config, client: limited.client }).dispatch({
    ...owner, action: 'chat_post_message', args: { channel: 'C1', text: 'hi' }
  });
  assert.equal(limitedResult.error.code, 'rate_limited');

  const canvas = makeClient([['canvases', 'sections', 'lookup']], {
    'canvases.sections.lookup': async () => ({ ok: false, error: 'canvas_not_found' })
  });
  const canvasResult = await createActionDispatcher({ config, client: canvas.client }).dispatch({
    ...owner, action: 'canvases_sections_lookup', args: { canvas_id: 'F1', criteria: {} }
  });
  assert.equal(canvasResult.error.code, 'permission_not_found');

  const thrown = makeClient([['chat', 'postMessage']], {
    'chat.postMessage': async () => { throw new Error('token ' + config.relaySharedSecret); }
  });
  const thrownResult = await createActionDispatcher({ config, client: thrown.client }).dispatch({
    ...owner, action: 'chat_post_message', args: { channel: 'C1', text: 'hi' }
  });
  assert.equal(thrownResult.error.code, 'slack_api_error');
  assert.equal(JSON.stringify(thrownResult).includes(config.relaySharedSecret), false);
});

test('canvas access changes require an explicit confirmation and one target list', async () => {
  const { client, calls } = makeClient([['canvases', 'access', 'set']]);
  const dispatcher = createActionDispatcher({ config, client });
  const base = { canvas_id: 'F1', access_level: 'write', confirm_owner_instruction: true };
  assert.equal((await dispatcher.dispatch({ ...owner, action: 'canvases_access_set', args: base })).error.code, 'invalid_arguments');
  assert.equal((await dispatcher.dispatch({
    ...owner, action: 'canvases_access_set',
    args: { ...base, channel_ids: ['C1'], user_ids: ['U1'] }
  })).error.code, 'invalid_arguments');
  assert.equal((await dispatcher.dispatch({
    ...owner, action: 'canvases_access_set',
    args: { ...base, channel_ids: ['C1'], confirm_owner_instruction: false }
  })).error.code, 'invalid_arguments');
  assert.equal((await dispatcher.dispatch({
    ...owner, action: 'canvases_access_set',
    args: { ...base, channel_ids: ['C1'], access_level: 'admin' }
  })).error.code, 'invalid_arguments');
  assert.equal(calls.length, 0);
});
