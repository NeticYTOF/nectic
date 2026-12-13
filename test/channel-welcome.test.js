import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { openDb } from '../src/db.js';
import { WebClient } from '@slack/web-api';
import { createChannelWelcome, welcomeStatus } from '../src/channel-welcome.js';

const config = { botUserId: 'UBOT', botOauthScopes: ['channels:read', 'chat:write', 'files:read'], welcome: {
  enabled: true, teamId: 'TEXAMPLE', channelId: 'CWELCOME', fileId: 'FZINE', text: 'Welcome <!channel> :wave:\nRSVP NOW!!\nRead the zine :book:', rsvpUrl: 'https://example.test/signup'
} };
const request = { body: { team_id: 'TEXAMPLE' }, event: { type: 'member_joined_channel', channel: 'CWELCOME', user: 'UNEW' } };
const fixtureFile = { ok: true, file: { id: 'FZINE', mimetype: 'application/pdf', channels: ['CWELCOME'],
  permalink: 'https://fixture.slack.com/files/UOWNER/FZINE/example.pdf' } };

async function setup(t, options = {}) {
  const db = openDb(':memory:');
  t.after(() => db.close());
  const calls = [];
  const slack = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    calls.push([req.url, Object.fromEntries(new URLSearchParams(body))]);
    res.setHeader('content-type', 'application/json');
    if (req.url.endsWith('/files.info')) return res.end(JSON.stringify(options.file || fixtureFile));
    if (options.disconnect) return res.destroy();
    res.end(JSON.stringify(options.post || { ok: true, message_ts: '123.45' }));
  }).listen(0, '127.0.0.1');
  t.after(() => slack.close());
  await once(slack, 'listening');
  const client = new WebClient('fixture', { slackApiUrl: `http://127.0.0.1:${slack.address().port}/api/`, retryConfig: { retries: 0 } });
  return { db, calls, welcome: createChannelWelcome({ config, client, db }) };
}

test('startup identifies the exact missing grant; disabled stays dormant', () => {
  assert.deepEqual(welcomeStatus({}), { kind: 'disabled' });
  for (const scope of config.botOauthScopes) {
    assert.deepEqual(welcomeStatus({ ...config, botOauthScopes: config.botOauthScopes.filter(s => s !== scope) }),
      { kind: 'unavailable', reason: 'missing_scope', scope });
  }
});

test('loopback: one ephemeral only to the new user, existing file link, duplicate and rejoin ignored', async (t) => {
  const s = await setup(t);
  assert.equal((await s.welcome({ ...request, body: { team_id: 'TOTHER' } })).kind, 'ignored');
  assert.equal((await s.welcome({ ...request, event: { ...request.event, channel: 'COTHER' } })).kind, 'ignored');
  assert.equal((await s.welcome({ ...request, event: { ...request.event, user: 'UBOT' } })).kind, 'ignored');
  assert.deepEqual(s.calls, []);
  const result = await Promise.all([s.welcome(request), s.welcome(request)]);
  assert.equal(result.filter(item => item.kind === 'accepted').length, 1);
  assert.equal((await s.welcome({ ...request, body: { team_id: 'TEXAMPLE', event_id: 'new-rejoin' } })).kind, 'duplicate');
  const sends = s.calls.filter(([name]) => name !== '/api/files.info');
  assert.equal(sends.length, 1);
  assert.equal(sends[0][0], '/api/chat.postEphemeral');
  assert.equal(sends[0][1].channel, 'CWELCOME');
  assert.equal(sends[0][1].user, 'UNEW');
  const body = JSON.parse(sends[0][1].blocks)[0].text;
  assert.equal(body.verbatim, true);
  assert.equal(body.text, 'Welcome &lt;!channel&gt; :wave:\n<https://example.test/signup|RSVP NOW!!>\n' +
    '<https://fixture.slack.com/files/UOWNER/FZINE/example.pdf|Read the zine> :book:');
  assert.equal(sends[0][1].link_names, 'false');
  assert.equal(s.db.getChannelWelcome('TEXAMPLE', 'CWELCOME', 'UNEW').state, 'accepted');
  assert.equal((await s.welcome({ ...request, event: { ...request.event, user: 'UANOTHER' } })).kind, 'accepted');
});

test('loopback: unverified files do not post, and missing scope has an exact reason', async (t) => {
  const bad = await setup(t, { file: { ...fixtureFile, file: { ...fixtureFile.file, channels: ['COTHER'] } } });
  assert.equal((await bad.welcome(request)).reason, 'zine_file_not_verified_in_channel');
  assert.equal(bad.calls.length, 1);
  const fileScope = await setup(t, { file: { ok: false, error: 'missing_scope' } });
  assert.equal((await fileScope.welcome(request)).scope, 'files:read');
  const writeScope = await setup(t, { post: { ok: false, error: 'missing_scope' } });
  assert.equal((await writeScope.welcome(request)).scope, 'chat:write');
  assert.equal(writeScope.db.getChannelWelcome('TEXAMPLE', 'CWELCOME', 'UNEW'), undefined);
});

test('loopback: lost receipt fails closed with no duplicate on redelivery', async (t) => {
  const s = await setup(t, { disconnect: true });
  assert.equal((await s.welcome(request)).reason, 'ephemeral_delivery_unverified');
  assert.equal((await s.welcome(request)).kind, 'duplicate');
  assert.equal(s.calls.filter(([name]) => name === '/api/chat.postEphemeral').length, 1);
});
