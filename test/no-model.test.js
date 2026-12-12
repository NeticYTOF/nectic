import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const srcDir = join(process.cwd(), 'src');
const files = readdirSync(srcDir).filter((name) => name.endsWith('.js'));
const source = files.map((name) => readFileSync(join(srcDir, name), 'utf8')).join('\n');

test('no model file, provider, API key or generation code', () => {
  assert.equal(existsSync(join(srcDir, 'model.js')), false);
  for (const banned of [
    'opencode', 'hy4-flash', 'OPENCODE_API_KEY', 'askModel', 'generate',
    'summarize', 'child_process', 'eval(', 'new Function'
  ]) {
    assert.equal(source.toLowerCase().includes(banned.toLowerCase()), false, 'found banned code: ' + banned);
  }
});

test('no profile mutation and no crawler outside the action dispatcher', () => {
  const nonActions = files
    .filter((name) => name !== 'actions.js')
    .map((name) => readFileSync(join(srcDir, name), 'utf8'))
    .join('\n');
  for (const banned of ['users.profile', 'profile.set', 'chat.setPhoto', 'conversations.list']) {
    assert.equal(nonActions.includes(banned), false, 'found banned call: ' + banned);
  }
  const actions = readFileSync(join(srcDir, 'actions.js'), 'utf8');
  for (const banned of ['users.profile', 'profile.set', 'chat.setPhoto']) {
    assert.equal(actions.includes(banned), false, 'found banned call: ' + banned);
  }
});
