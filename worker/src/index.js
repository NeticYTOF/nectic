import { authorize, createRelayCore, createState } from './relay-core.js';

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

function statusFor(error) {
  if (error === 'unknown_request') return 404;
  if (error === 'already_replied') return 409;
  if (error === 'unauthorized') return 401;
  return 400;
}

async function readJson(request) {
  try {
    const text = await request.text();
    if (text.length > 1_000_000) return null;
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export class Relay {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.core = null;
    this.waiters = new Set();
  }

  async ensure() {
    if (this.core) return;
    const stored = await this.state.storage.get('relay');
    this.core = createRelayCore({
      state: createState(stored),
      now: () => Date.now(),
      leaseMs: Number(this.env.LEASE_MS || 600000),
      persist: (snapshot) => { this.pendingPersist = this.state.storage.put('relay', snapshot); }
    });
    await this.scheduleAlarm();
  }

  async scheduleAlarm() {
    const next = this.core.nextLeaseExpiry();
    const at = next ? Math.min(next, Date.now() + 60000) : Date.now() + 60000;
    await this.state.storage.setAlarm(at);
  }

  async alarm() {
    await this.ensure();
    this.core.sweepLeases();
    await this.flush();
    await this.deliver('requests');
    await this.deliver('bot');
    await this.scheduleAlarm();
  }

  async deliver(topic) {
    if (!this.waiters.size) return;
    for (;;) {
      // Pick the waiter first. Popping before knowing there is a matching waiter
      // leases the item and drops it, which is how requests were disappearing.
      const waiter = [...this.waiters].find((candidate) => candidate.topic === topic);
      if (!waiter) return;
      const popped = this.core.pop(topic);
      if (!popped.ok) return;
      await this.flush();
      this.waiters.delete(waiter);
      clearTimeout(waiter.timer);
      waiter.resolve(json(200, popped));
    }
  }
  addWaiter(topic, timeoutMs, resolve) {
    const waiter = { resolve, timer: null, topic };
    waiter.timer = setTimeout(() => {
      this.waiters.delete(waiter);
      resolve(new Response(null, { status: 204 }));
    }, timeoutMs);
    this.waiters.add(waiter);
    return waiter;
  }

  async flush() {
    if (!this.pendingPersist) return;
    const pending = this.pendingPersist;
    this.pendingPersist = null;
    await pending;
  }

  async fetch(request, env) {
    await this.ensure();
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/internal/push') {
      if (!authorize(request.headers.get('Authorization'), this.env.RELAY_TOKEN)) {
        return json(401, { ok: false, error: 'unauthorized' });
      }
      const body = await readJson(request);
      const result = this.core.push('bot', body && body.item);
      await this.flush();
      await this.deliver('bot');
      return json(result.ok ? 200 : 400, result.ok ? { ok: true } : result);
    }

    if (path === '/publish') {
      const body = await readJson(request);
      const result = this.core.publish(body);
      await this.flush();
      await this.deliver('requests');
      return json(result.ok ? 200 : 400, result);
    }

    if (path === '/reply') {
      const body = await readJson(request);
      const result = this.core.reply(body);
      await this.flush();
      if (!result.ok) return json(statusFor(result.error), result);

      if (this.pendingPersist) await this.pendingPersist;
      await this.deliver('bot');
      return json(200, { ok: true });
    }

    if (path === '/purge') {
      // Real requests are UUIDs from randomUUID. Anything else is test traffic.
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const removed = this.core.purge((item) => !uuid.test(item.request_id));
      await this.flush();
      return json(200, { ok: true, removed });
    }
    if (path === '/debug') {
      const snapshot = this.core.snapshot();
      return json(200, { items: snapshot.items.length, queues: snapshot.queues, waiters: this.waiters.size });
    }

    if (path === '/wait') {
      const topic = url.searchParams.get('topic') || 'requests';
      const raw = Number(url.searchParams.get('timeout_ms'));
      const timeoutMs = Math.min(90000, Math.max(1, Number.isFinite(raw) && raw > 0 ? raw : 90000));
      const first = this.core.pop(topic);
      await this.flush();
      if (first.ok) return json(200, first);
      return new Promise((resolve) => {
        const waiter = this.addWaiter(topic, timeoutMs, resolve);
        const signal = request.signal;
        if (signal) signal.addEventListener('abort', () => this.waiters.delete(waiter), { once: true });
      });
    }

    return json(404, { ok: false, error: 'not_found' });
  }
}

export default {
  async fetch(request, env) {
    if (!authorize(request.headers.get('Authorization'), env.RELAY_TOKEN)) {
      return json(401, { ok: false, error: 'unauthorized' });
    }
    const url = new URL(request.url);
    if (url.pathname === '/health') return json(200, { ok: true, now: Date.now() });
    if (!['/publish', '/wait', '/reply', '/debug', '/purge'].includes(url.pathname)) {
      return json(404, { ok: false, error: 'not_found' });
    }
    return env.RELAY.get(env.RELAY.idFromName('relay')).fetch(request);
  }
};
