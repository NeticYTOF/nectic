import test from 'node:test';
import assert from 'node:assert/strict';
import { createActionDispatcher } from '../../src/actions.js';

export const owner = { secret: 's3cr3t', actorUserId: 'U_OWNER' };
export const config = {
  ownerUserId: 'U_OWNER',
  relaySharedSecret: 's3cr3t',
  userToken: 'xoxp-test'
};

export function makeClient(paths, overrides = {}) {
  const calls = [];
  const client = {};
  for (const path of paths) {
    let node = client;
    for (const part of path.slice(0, -1)) node = node[part] ||= {};
    const key = path[path.length - 1];
    node[key] = overrides[path.join('.')] || (async (args) => {
      calls.push({ path: path.join('.'), args });
      return { ok: true };
    });
  }
  return { client, calls };
}

export function dispatcherFor(client) {
  return createActionDispatcher({ config, client, userClient: client });
}

export function registerCase(item) {
  const expected = item.expected || item.args;

  test(item.action + ' passes exact validated arguments for the owner', async () => {
    const { client, calls } = makeClient([item.path]);
    const before = structuredClone(item.args);
    Object.freeze(item.args);
    const result = await dispatcherFor(client).dispatch({ ...owner, action: item.action, args: item.args });
    assert.equal(result.ok, true, JSON.stringify(result.error));
    assert.deepEqual(item.args, before);
    assert.deepEqual(calls, [{ path: item.path.join('.'), args: expected }]);
  });

  test(item.action + ' rejects non-owner and bad secret before any Slack call', async () => {
    const { client, calls } = makeClient([item.path]);
    const dispatcher = dispatcherFor(client);
    const nonOwner = await dispatcher.dispatch({ ...owner, actorUserId: 'U_OTHER', action: item.action, args: item.args });
    assert.equal(nonOwner.error.code, 'forbidden');
    const badSecret = await dispatcher.dispatch({ ...owner, secret: 'wrong', action: item.action, args: item.args });
    assert.equal(badSecret.error.code, 'unauthorized');
    assert.equal(calls.length, 0);
  });
}
