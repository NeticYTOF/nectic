import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = join(dirname(fileURLToPath(import.meta.url)), '..', 'relay.mjs');

function tokenFile() {
  const dir = mkdtempSync(join(tmpdir(), 'nectic-'));
  const file = join(dir, 'token');
  writeFileSync(file, 'test-token\n', { mode: 0o600 });
  return file;
}

function runCli(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => child.kill('SIGKILL'), 8000);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

async function withServer(handler, run) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    return await run('http://127.0.0.1:' + port);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('wait --once prints one item and exits 0', async () => {
  await withServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, item: { request_id: 'cli-1', text: 'hello' } }));
  }, async (url) => {
    const result = await runCli(['wait', '--once', '--url', url, '--token-file', tokenFile()]);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout.trim()), { request_id: 'cli-1', text: 'hello' });
  });
});

test('wait --once exits 3 on an empty timeout', async () => {
  await withServer((req, res) => {
    res.writeHead(204);
    res.end();
  }, async (url) => {
    const result = await runCli(['wait', '--once', '--url', url, '--token-file', tokenFile()]);
    assert.equal(result.code, 3, result.stderr);
  });
});

test('reply posts the answer and reports the worker response', async () => {
  let seen = null;
  await withServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      seen = { url: req.url, auth: req.headers.authorization, body: JSON.parse(body) };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
  }, async (url) => {
    const result = await runCli(['reply', '--url', url, '--token-file', tokenFile(), '--request-id', 'r9', '--text', 'done']);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(seen.url, '/reply');
    assert.equal(seen.auth, 'Bearer test-token');
    assert.deepEqual(seen.body, { request_id: 'r9', text: 'done' });
  });
});
