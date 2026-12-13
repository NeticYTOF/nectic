import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const srcDir = join(process.cwd(), 'src');
const actionDir = join(srcDir, 'actions');
const rootFiles = readdirSync(srcDir).filter((name) => name.endsWith('.js'));
const actionFiles = readdirSync(actionDir).filter((name) => name.endsWith('.js'));
const allPaths = [...rootFiles.map((name) => join(srcDir, name)), ...actionFiles.map((name) => join(actionDir, name))];
const source = allPaths.map((path) => readFileSync(path, 'utf8')).join('\n');

test('no model file, provider, API key or generation code', () => {
  assert.equal(existsSync(join(srcDir, 'model.js')), false);
  for (const banned of [
    'opencode', 'hy4-flash', 'OPENCODE_API_KEY', 'askModel', 'generate',
    'summarize', 'child_process', 'eval(', 'new Function'
  ]) {
    assert.equal(source.toLowerCase().includes(banned.toLowerCase()), false, 'found banned code: ' + banned);
  }
});

test('no profile mutation or lore crawler outside the action surface', () => {
  const nonActions = rootFiles
    .filter((name) => name !== 'actions.js')
    .map((name) => readFileSync(join(srcDir, name), 'utf8'))
    .join('\n');
  for (const banned of ['users.profile', 'profile.set', 'chat.setPhoto', 'conversations.list']) {
    assert.equal(nonActions.includes(banned), false, 'found banned call: ' + banned);
  }
  for (const banned of ['client.users.profile', 'chat.setPhoto']) {
    assert.equal(source.includes(banned), false, 'found banned call: ' + banned);
  }
});
