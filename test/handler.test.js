import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { handleEvent } from '../src/handler.js';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'nectic-handler-'));
  const db = openDb(join(dir, 'nectic.db'));
  const escalations = [];
  const actions = [];
  const deps = {
    config: { botUserId: 'U_BOT', ownerUserId: 'U_OWNER', workspace: 'W1' },
    db,
    rateLimiter: { allow: () => true },
    relay: { publishEscalation: async ({ event, context }) => {
      escalations.push({ event, context });
      return { kind: 'escalation', requestId: 'req' + escalations.length };
    } },
    ownerAction: async () => actions.push('action')
  };
  return { deps, db, escalations, actions, close: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

const mention = { user: 'U_OWNER', channel: 'C1', ts: '1.1', text: '<@U_BOT> ship it?' };

test('owner mention routes a ping and stores the thread', async () => {
  const s = setup();
  try {
    const result = await handleEvent({ event: mention, deps: s.deps });
    assert.equal(result.kind, 'escalation');
    assert.equal(s.escalations[0].event.text, '<@U_BOT> ship it?');
    assert.equal(s.escalations[0].context.threadTs, '1.1');
    assert.equal(s.db.isThreadTracked('C1', '1.1'), true);
    assert.equal(s.actions.length, 0);
  } finally { s.close(); }
});

test('unaddressed non-owner message is ignored', async () => {
  const s = setup();
  try {
    const result = await handleEvent({
      event: { user: 'U_OTHER', channel: 'C1', ts: '1.2', text: 'just chatting' },
      deps: s.deps
    });
    assert.equal(result.kind, 'ignored');
    assert.equal(s.escalations.length, 0);
    assert.equal(s.actions.length, 0);
  } finally { s.close(); }
});

test('addressed non-owner message escalates but triggers no other action', async () => {
  const s = setup();
  try {
    const result = await handleEvent({
      event: { user: 'U_OTHER', channel: 'C1', ts: '1.3', text: 'Nectic, what about deploys?' },
      deps: s.deps
    });
    assert.equal(result.kind, 'escalation');
    assert.equal(s.escalations.length, 1);
    assert.equal(s.actions.length, 0);
  } finally { s.close(); }
});

test('owner message in a tracked thread routes to the same thread', async () => {
  const s = setup();
  try {
    await handleEvent({ event: mention, deps: s.deps });
    await handleEvent({
      event: { user: 'U_OWNER', channel: 'C1', ts: '1.4', thread_ts: '1.1', text: 'follow-up' },
      deps: s.deps
    });
    assert.equal(s.escalations[1].context.threadTs, '1.1');
    assert.equal(s.escalations[1].event.text, 'follow-up');
  } finally { s.close(); }
});

test('bare word nectic, no mention, starts a request', async () => {
  const s = setup();
  try {
    const result = await handleEvent({
      event: { user: 'U_OTHER', channel: 'C1', ts: '9.9', text: 'hey NECTIC what do you think' },
      deps: s.deps
    });
    assert.equal(result.kind, 'escalation');
    assert.equal(s.escalations.length, 1);
  } finally { s.close(); }
});

test('mention plus the word nectic is one request, not two', async () => {
  const s = setup();
  try {
    const ev = { user: 'U_OWNER', channel: 'C1', ts: '8.8', text: '<@U_BOT> nectic can you' };
    assert.equal((await handleEvent({ event: ev, deps: s.deps })).kind, 'escalation');
    assert.equal((await handleEvent({ event: ev, deps: s.deps })).kind, 'duplicate');
    assert.equal(s.escalations.length, 1);
  } finally { s.close(); }
});
