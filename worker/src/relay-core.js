const STRING_FIELDS = ['request_id', 'channel', 'thread_ts', 'requester', 'text', 'ack_ts'];

export function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  let diff = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

export function authorize(header, token) {
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  return constantTimeEqual(header.slice(7), token);
}

export function createState(snapshot) {
  if (!snapshot) return { items: new Map(), queues: new Map() };
  return {
    items: new Map(snapshot.items || []),
    queues: new Map((snapshot.queues || []).map(([topic, ids]) => [topic, [...ids]]))
  };
}

export function createRelayCore({
  state = createState(),
  now = () => Date.now(),
  leaseMs = 600000,
  persist = () => {}
} = {}) {
  function snapshot() {
    return {
      items: [...state.items.entries()].map(([id, item]) => [id, { ...item }]),
      queues: [...state.queues.entries()].map(([topic, ids]) => [topic, [...ids]])
    };
  }

  function save() {
    persist(snapshot());
  }

  function queueFor(topic) {
    if (!state.queues.has(topic)) state.queues.set(topic, []);
    return state.queues.get(topic);
  }

  function enqueue(topic, id) {
    const queue = queueFor(topic);
    if (!queue.includes(id)) queue.push(id);
  }

  function sweepLeases() {
    const current = now();
    let changed = false;
    for (const item of state.items.values()) {
      if (item.leased && !item.replied && item.lease_until <= current) {
        item.leased = false;
        item.lease_until = 0;
        enqueue(item.topic, item.request_id);
        changed = true;
      }
    }
    if (changed) save();
  }

  function publish(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return { ok: false, error: 'bad_request' };
    }
    for (const field of STRING_FIELDS) {
      if (typeof input[field] !== 'string') return { ok: false, error: 'bad_request' };
    }
    if (input.request_id.length < 8 || input.request_id.length > 128 || input.text.length > 8000) {
      return { ok: false, error: 'bad_request' };
    }

    const existing = state.items.get(input.request_id);
    if (existing) return { ok: true, id: input.request_id, queued_at: existing.queued_at };

    const queuedAt = now();
    const item = {
      request_id: input.request_id,
      channel: input.channel,
      thread_ts: input.thread_ts,
      requester: input.requester,
      text: input.text,
      ack_ts: input.ack_ts,
      topic: 'requests',
      queued_at: queuedAt,
      leased: false,
      lease_until: 0,
      replied: false
    };
    state.items.set(item.request_id, item);
    enqueue('requests', item.request_id);
    save();
    return { ok: true, id: item.request_id, queued_at: queuedAt };
  }

  function pop(topic = 'requests') {
    sweepLeases();
    const queue = queueFor(topic);
    const current = now();
    const deferred = [];
    let picked = null;
    while (queue.length) {
      const key = queue.shift();
      const item = state.items.get(key);
      if (!item || item.replied) continue;
      if (item.leased && item.lease_until > current) {
        // Still out with someone else. Do not block the queue behind it: hold it
        // back and put it at the tail so everything else can move.
        deferred.push(key);
        continue;
      }
      picked = item;
      break;
    }
    for (const key of deferred) queue.push(key);
    if (deferred.length) save();
    if (!picked) return { ok: false, error: 'empty' };

    picked.leased = true;
    picked.lease_until = current + leaseMs;
    save();
    const { request_id, channel, thread_ts, requester, text, ack_ts, received_at } = picked;
    const result = channel === undefined
      ? { request_id, text, received_at }
      : { request_id, channel, thread_ts, requester, text, ack_ts };
    return { ok: true, item: result };
  }

  function purge(shouldDrop) {
    let removed = 0;
    for (const [key, item] of [...state.items.entries()]) {
      if (shouldDrop(item)) {
        state.items.delete(key);
        removed += 1;
      }
    }
    for (const [topic, ids] of [...state.queues.entries()]) {
      state.queues.set(topic, ids.filter((id) => state.items.has(id)));
    }
    if (removed) save();
    return removed;
  }
  function reply(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        typeof input.request_id !== 'string' || typeof input.text !== 'string' ||
        input.text.length > 8000) {
      return { ok: false, error: 'bad_request' };
    }
    const item = state.items.get(input.request_id);
    if (!item) return { ok: false, error: 'unknown_request' };
    if (item.replied) return { ok: false, error: 'already_replied' };
    item.replied = true;
    item.leased = false;
    item.lease_until = 0;
    const receivedAt = now();
    const botItem = { request_id: input.request_id, text: input.text, received_at: receivedAt };
    const key = 'reply:' + input.request_id;
    state.items.set(key, { ...botItem, topic: 'bot' });
    enqueue('bot', key);
    save();
    return { ok: true, bot_item: botItem };
  }

  function push(topic, body) {
    if (!body || typeof body !== 'object' || typeof body.request_id !== 'string' || typeof body.text !== 'string') {
      return { ok: false, error: 'bad_request' };
    }
    const key = topic + ':' + body.request_id + ':' + (body.received_at || now());
    state.items.set(key, { ...body, topic });
    enqueue(topic, key);
    save();
    return { ok: true, bot_item: { request_id: input.request_id, text: input.text, received_at: receivedAt } };
  }

  function nextLeaseExpiry() {
    const times = [];
    for (const item of state.items.values()) {
      if (item.leased && !item.replied && item.lease_until > 0) times.push(item.lease_until);
    }
    return times.length ? Math.min(...times) : null;
  }

  return { publish, pop, reply, push, sweepLeases, purge, snapshot, nextLeaseExpiry };
}
