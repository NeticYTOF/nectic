import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { log } from './log.js';

const active = new AsyncLocalStorage();
const elapsed = (from) => Math.round((performance.now() - from) * 1000) / 1000;
const requestId = (id) => typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id) ? id : '';

export function traceIngress(fn, emit = log) {
  return active.run({ trace_id: randomUUID(), started: performance.now(), emit, step: '', attempt: 0 }, fn);
}

export function replyTiming(stage, fields = {}) {
  const context = active.getStore();
  if (context) context.emit('reply_ingress_timing', {
    trace_id: context.trace_id, request_id: context.request_id || '', stage,
    elapsed_ms: elapsed(context.started), ...fields
  });
}

export function setTimingRequest(id) {
  const context = active.getStore();
  if (context) context.request_id = requestId(id);
}

export function timedSync(step, fn) {
  if (!active.getStore()) return fn();
  const start = performance.now();
  replyTiming(`${step}_start`);
  try { return fn(); } finally { replyTiming(`${step}_end`, { duration_ms: elapsed(start) }); }
}

export async function timedAsync(step, fn) {
  const context = active.getStore();
  if (!context) return fn();
  return active.run({ ...context, step, attempt: 0 }, async () => {
    const start = performance.now();
    replyTiming(`${step}_start`);
    try { return await fn(); } finally { replyTiming(`${step}_end`, { duration_ms: elapsed(start) }); }
  });
}

export function traceSlackFetch(fetchImpl = globalThis.fetch) {
  return async (input, init) => {
    const context = active.getStore();
    if (!context?.step) return fetchImpl(input, init);
    const start = performance.now();
    const attempt = ++context.attempt;
    const fields = { slack_step: context.step, attempt };
    let status = 0;
    replyTiming('slack_http_start', fields);
    try {
      const result = await fetchImpl(input, init);
      status = result.status;
      return result;
    } finally {
      replyTiming('slack_http_headers', { ...fields, status, duration_ms: elapsed(start) });
    }
  };
}
