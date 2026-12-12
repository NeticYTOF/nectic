# Nectic relay worker

Public middle for the acknowledgement-then-edit relay. Deterministic transport only: no AI, no model calls, no text rewriting. All routes require `Authorization: Bearer <RELAY_TOKEN>`; a wrong token gets `401 {"ok":false,"error":"unauthorized"}`.

## Routes

- `POST /publish` — body `{request_id, channel, thread_ts, requester, text, ack_ts}`. All fields strings; `request_id` 8..128 chars, `text` ≤ 8000. Idempotent on `request_id`. `200 {ok:true,id,queued_at}`, bad body `400`.
- `GET /wait?topic=requests&timeout_ms=90000` — `topic` defaults to `requests`; `timeout_ms` clamped to 1..90000. Returns `200 {ok:true,item}` when an item is popped, or `204` with no body on timeout. Pop is atomic and leases the item for `LEASE_MS` (default 600000). A dropped connection requeues the item when the lease expires.
- `POST /reply` — body `{request_id,text}`. `200 {ok:true}`, `404 unknown_request`, `409 already_replied`, `400` bad body. Cancels the lease and queues `{request_id,text,received_at}` on topic `bot`.
- `GET /health` — `200 {ok:true,now}`.

## Env

- `RELAY_TOKEN` — Worker secret. Shared bearer token; never commit it.
- `LEASE_MS` — optional var, default `600000`.
- `RELAY` — Durable Object binding; one instance per topic (`requests`, `bot`).

The Worker stores state in the Durable Object and sets a storage alarm for lease sweeps. Internal `POST /internal/push` is only used by the `requests` object to hand a reply to the `bot` object; it also requires the bearer token.

## Deploy (no login step here)

Run from `worker/`:

```sh
npx wrangler deploy
printf '%s' "$RELAY_TOKEN" | npx wrangler secret put RELAY_TOKEN
```

Do not commit credentials. Do not run `wrangler login` for this workflow.

## Pure curl one-shot wait

No Node needed. This performs one `/wait`, prints the item JSON when one arrives, and prints nothing on a 204 timeout:

```sh
curl -sS --max-time 95 -H "Authorization: Bearer $RELAY_TOKEN" \
  "https://nectic-relay.<account>.workers.dev/wait?topic=requests&timeout_ms=90000"
```

Replace `<account>.workers.dev` with the Worker origin printed by `npx wrangler deploy`.

For a continuously listening consumer, see `consumer/relay.mjs` in the repo root.
