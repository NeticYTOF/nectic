import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { authorize, createRelayCore } from '../src/relay-core.js';

const TOKEN = 'integration-token';

function json(res, status, body) {
  const payload = body === null ? '' : JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(payload);
}

async function startServer() {
  const core = createRelayCore({ now: () => Date.now() });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (!authorize(req.headers.authorization, TOKEN)) return json(res, 401, { ok: false, error: 'unauthorized' });
    if (req.method === 'POST' && url.pathname === '/publish') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const result = core.publish(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      return json(res, result.ok ? 200 : 400, result);
    }
    if (req.method === 'GET' && url.pathname === '/wait') {
      const timeout = Number(url.searchParams.get('timeout_ms') || 500);
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        const result = core.pop('requests');
        if (result.ok) return json(res, 200, result);
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      res.writeHead(204);
      return res.end();
    }
    if (req.method === 'POST' && url.pathname === '/reply') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const result = core.reply(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      return json(res, result.ok ? 200 : 400, result);
    }
    return json(res, 404, { ok: false, error: 'not_found' });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, core, url: 'http://127.0.0.1:' + server.address().port };
}

test('two overlapping real waits with one publish deliver exactly once', async () => {
  const { server, url } = await startServer();
  const headers = { authorization: 'Bearer ' + TOKEN, 'content-type': 'application/json' };
  try {
    const waits = [
      fetch(url + '/wait?topic=requests&timeout_ms=500', { headers }),
      fetch(url + '/wait?topic=requests&timeout_ms=500', { headers })
    ];
    await new Promise((resolve) => setTimeout(resolve, 20));
    const published = await fetch(url + '/publish', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        request_id: 'req-integration', channel: 'C1', thread_ts: '1.1',
        requester: 'U1', text: 'verbatim', ack_ts: 'ack-1'
      })
    });
    assert.equal(published.status, 200);

    const responses = await Promise.all(waits);
    const statuses = responses.map((response) => response.status).sort();
    assert.deepEqual(statuses, [200, 204]);
    const bodies = await Promise.all(responses.map((response) => response.status === 200 ? response.json() : null));
    assert.equal(bodies.filter(Boolean).length, 1);
    assert.equal(bodies.find(Boolean).item.text, 'verbatim');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
