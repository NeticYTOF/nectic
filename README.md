# Nectic

Deterministic Slack relay for Netic. Socket Mode, no public URL. Nectic has **no AI**: no model, provider, model key, prompt, or generated/rewritten/summarized replies. `New Text Document.md` stays in the repo as the owner's voice reference only; runtime code never reads it.

## Setup

1. `npm install`
2. Copy `.env.example` to `.env` and fill:
   - Slack: `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN`, `SLACK_BOT_USER_ID`, `OWNER_SLACK_USER_ID`, optional `SLACK_WORKSPACE`
   - Relay: random `NTFY_TOPIC`, `RELAY_SHARED_SECRET`, optional `RELAY_EXPECTED_FROM`
   - Limits: `USER_CALLS_PER_MINUTE`, `CHANNEL_CALLS_PER_MINUTE`, `PUBLISH_CALLS_PER_MINUTE`, `THREAD_POLL_MS`, `REPLY_HTTP_PORT`
3. Slack app: enable Socket Mode. Subscribe only to `app_mention` and `message.im`; never `message.channels`.
4. Grant least-privilege bot scopes for only the actions you enable:
   - `conversations:history` — read channel history
   - `search:read` — search messages
   - `chat:write` — post/reply in thread
   - `reactions:write` — add reaction
   - `files:write` — upload file
   - `channels:manage` (or `groups:write`) — set channel topic
   - `users:read` — look up user
   - `channels:read` (plus group/im scopes if needed) — list channels
   - `pins:write` — pin message
5. `npm start`

## Relay flow

- Addressed `app_mention` / `message.im` messages are escalated. Unaddressed messages are ignored.
- Nectic POSTs to `https://ntfy.sh/<secret-topic>` with `request_id`, `channel_id`, `thread_ts`, `requester`, and the exact message text. Nothing else is sent.
- The owner's receiver posts to `POST http://127.0.0.1:<REPLY_HTTP_PORT>/reply` with header `x-nectic-secret` and JSON `{ "request_id", "text", "from", "message_id" }`.
- The reply is posted verbatim to the stored thread via `thread_ts`. Wrong secret/sender, unknown or delivered request id, duplicate `message_id`, and stale threads are dropped.

## Owner-only actions

Actions are available only through the local authenticated endpoint; Slack message text is never interpreted as a command.

`POST http://127.0.0.1:<REPLY_HTTP_PORT>/action`

Headers: `x-nectic-secret: <RELAY_SHARED_SECRET>`

Body: `{ "actor_user_id": "<OWNER_SLACK_USER_ID>", "action": "<name>", "args": { ... } }`

The dispatcher checks the secret and `actor_user_id` before validation and again before every Slack API call. Unknown keys, wrong types, missing required fields, unknown actions, and non-owner actors are rejected.

| Action | Required args | Optional args |
| --- | --- | --- |
| `read_channel_history` | `channel` | `limit`, `oldest`, `latest`, `cursor` |
| `search_messages` | `query` | `channel_ids`, `count`, `page`, `sort`, `sort_dir` |
| `post_message` | `channel`, `text` | — |
| `reply_in_thread` | `channel`, `thread_ts`, `text` | — |
| `add_reaction` | `channel`, `timestamp`, `name` | — |
| `upload_file` | `content`, `filename` | `channel_id`, `title`, `initial_comment` |
| `set_channel_topic` | `channel`, `topic` | — |
| `lookup_user` | `user` | `include_locale` |
| `list_channels` | — | `types`, `limit`, `cursor`, `exclude_archived` |
| `pin_message` | `channel`, `timestamp` | — |

Success: `200 { "ok": true, "data": <Slack response> }`. Errors: `401` invalid secret, `403` non-owner, `400` unknown action or invalid arguments, `429` Slack rate limit, `502` other Slack API error. Error bodies contain only a `code` and generic `message`; never credentials or message text.

## Checks

- `npm test` — 44 tests covering gates, relay lifecycle, every action, argument validation, and the HTTP endpoint.
- `npm run audit` — dependency audit.
- `npm run check:5m` — runs test + audit immediately, then every five minutes. The service `nectic-build-check-5m` is currently running.

No shell, `eval`, or template string built from message text. Logs contain event names, ids, counts, and timings only. No profile picture or description is ever set. Email relay remains behind `EMAIL_RELAY_ENABLED=false`.
