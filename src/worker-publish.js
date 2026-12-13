export function buildWorkerPayload(payload) {
  return {
    request_id: payload.request_id,
    channel: payload.channel_id,
    thread_ts: payload.thread_ts,
    requester: payload.requester,
    text: payload.text,
    ack_ts: payload.ack_ts || '',
    ...(payload.handoff ? { handoff: true } : {})
  };
}

export async function publishWorkerPing({ payload, config, fetchImpl = fetch, now = () => Date.now() }) {
  const started = now();
  if (!config.workerUrl || !config.workerToken) {
    throw new Error('worker publish needs WORKER_URL and WORKER_TOKEN');
  }
  const response = await fetchImpl(config.workerUrl + '/publish', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + config.workerToken
    },
    body: JSON.stringify(buildWorkerPayload(payload))
  });
  if (!response.ok) throw new Error('worker publish failed with status ' + response.status);
  return { latencyMs: now() - started };
}
