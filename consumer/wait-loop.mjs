const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createWaitLoop({
  url,
  token,
  topic = 'requests',
  holdMs = 90000,
  overlapMs = 20000,
  onItem = async () => {},
  fetchImpl = fetch,
  log = () => {},
  now = () => Date.now(),
  random = Math.random
} = {}) {
  const openAt = Math.max(1, holdMs - overlapMs);
  const timers = new Set();
  let inFlight = 0;
  let stopped = false;
  let backoff = 1000;

  function clearTimers() {
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  }

  function schedule(delayMs) {
    if (stopped) return;
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (!stopped) void cycle();
    }, delayMs);
    timers.add(timer);
  }

  async function oneWait() {
    const started = now();
    const target = url.replace(/\/+$/, '') + '/wait?topic=' + encodeURIComponent(topic) + '&timeout_ms=' + holdMs;
    let response;
    try {
      response = await fetchImpl(target, { headers: { authorization: 'Bearer ' + token } });
    } catch (error) {
      return fail('network', error);
    }
    if (response.status === 204) {
      backoff = 1000;
      log('wait_empty', { ms: now() - started });
      return { kind: 'empty' };
    }
    if (response.status !== 200) {
      return fail('status', new Error('wait failed with status ' + response.status));
    }
    backoff = 1000;
    const body = await response.json();
    const item = body && body.item;
    if (!item) return { kind: 'empty' };
    await onItem(item);
    return { kind: 'item', item };
  }

  async function fail(reason, error) {
    const delay = backoff;
    backoff = Math.min(backoff * 2, 30000);
    const jitter = Math.floor(random() * 250);
    log('wait_error', { reason, message: String((error && error.message) || error), retry_in_ms: delay + jitter });
    return { kind: 'error', retryInMs: delay + jitter };
  }

  async function cycle() {
    inFlight += 1;
    // Open the replacement before this wait can expire, so a wait is always live.
    schedule(openAt);
    const result = await oneWait();
    inFlight -= 1;
    if (result.kind === 'error') schedule(result.retryInMs);
    if (result.kind !== 'error' && inFlight === 0) schedule(0);
    return result;
  }

  return {
    start() {
      void cycle();
      return this;
    },
    stop() {
      stopped = true;
      clearTimers();
    },
    get inFlight() {
      return inFlight;
    },
    get stopped() {
      return stopped;
    }
  };
}

export async function waitOnce({ url, token, topic = 'requests', holdMs = 90000, fetchImpl = fetch }) {
  const target = url.replace(/\/+$/, '') + '/wait?topic=' + encodeURIComponent(topic) + '&timeout_ms=' + holdMs;
  const response = await fetchImpl(target, { headers: { authorization: 'Bearer ' + token } });
  if (response.status === 204) return { kind: 'empty' };
  if (response.status !== 200) throw new Error('wait failed with status ' + response.status);
  const body = await response.json();
  if (!body || !body.item) return { kind: 'empty' };
  return { kind: 'item', item: body.item };
}

export async function postReply({ url, token, requestId, text, fetchImpl = fetch }) {
  const response = await fetchImpl(url.replace(/\/+$/, '') + '/reply', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
    body: JSON.stringify({ request_id: requestId, text })
  });
  const raw = await response.text();
  let body = null;
  try {
    body = raw ? JSON.parse(raw) : null;
  } catch {
    body = null;
  }
  return { status: response.status, ok: response.ok, body };
}

export { sleep };
