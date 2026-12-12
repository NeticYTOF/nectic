const BLOCKED_EXACT = new Set([
  'token', 'apptoken', 'apikey', 'secret', 'password', 'pass',
  'authorization', 'text', 'body', 'message', 'question', 'content'
]);

function isBlocked(key) {
  const lower = key.toLowerCase();
  if (BLOCKED_EXACT.has(lower)) return true;
  return ['token', 'secret', 'password', 'body', 'text', 'question'].some((term) => lower.includes(term));
}

export function log(event, fields = {}) {
  const safe = {};
  for (const [key, value] of Object.entries(fields)) {
    if (isBlocked(key)) continue;
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      safe[key] = value;
    }
  }
  process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), event, ...safe }) + '\n');
}
