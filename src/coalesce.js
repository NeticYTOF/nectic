// Merges a burst of messages in one thread into a single escalation.
// Each message still passes the handler's own gates first; only the publish is deferred.
// The window restarts on every new message, so a fast typist is merged and a pause ends it.
export function createCoalescer({ windowMs, publish, setTimer = setTimeout, clearTimer = clearTimeout, maxWaitMs = windowMs * 4 }) {
  const pending = new Map();

  async function flush(key) {
    const group = pending.get(key);
    if (!group) return;
    pending.delete(key);
    clearTimer(group.timer);
    const first = group.events[0];
    const event = group.events.length === 1 ? first : {
      ...first,
      text: group.events.map((e) => (typeof e.text === 'string' ? e.text : '')).filter(Boolean).join('\n'),
      coalesced_ts: group.events.map((e) => e.ts)
    };
    try {
      group.resolve(await publish({ event, context: group.context }));
    } catch (error) {
      group.reject(error);
    }
  }

  return {
    add({ event, context }) {
      const key = event.channel + '\u0000' + context.threadTs;
      let group = pending.get(key);
      if (group) {
        clearTimer(group.timer);
        group.events.push(event);
      } else {
        group = { events: [event], context, startedAt: Date.now() };
        group.promise = new Promise((resolve, reject) => { group.resolve = resolve; group.reject = reject; });
        pending.set(key, group);
      }
      const remaining = Math.max(0, maxWaitMs - (Date.now() - group.startedAt));
      group.timer = setTimer(() => { flush(key); }, Math.min(windowMs, remaining));
      group.timer.unref?.();
      // Only the first message owns the request; later ones report as merged.
      return group.events.length === 1 ? group.promise : Promise.resolve({ kind: 'coalesced' });
    },
    flushAll: () => Promise.all([...pending.keys()].map(flush)),
    size: () => pending.size
  };
}
