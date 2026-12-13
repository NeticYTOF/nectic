export function buildPingPayload({ requestId, channelId, threadTs, requester, text, handoff = false }) {
  return {
    request_id: requestId,
    channel_id: channelId,
    thread_ts: threadTs,
    requester: requester,
    text: typeof text === 'string' ? text : '',
    ...(handoff ? { handoff: true } : {})
  };
}

export async function publishPing({ payload, config, fetchImpl = fetch, now = () => Date.now() }) {
  const started = now();
  const url = config.ntfyUrl.replace(/\/+$/, '') + '/' + encodeURIComponent(config.ntfyTopic);
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!response.ok) throw new Error('ntfy publish failed with status ' + response.status);
  return { latencyMs: now() - started };
}
