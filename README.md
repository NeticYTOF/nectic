# Nectic

Standalone Slack bot for Netic. Socket Mode, no public URL. Nectic is a **pure relay**: no AI, no model, no provider, no model API key, and no generated, rewritten, or summarized replies.

## Flow

1. An addressed message (`app_mention` or `message.im`) is routed to the owner's receiver.
2. Nectic posts JSON to `https://ntfy.sh/<secret-topic>` with `request_id`, `channel_id`, `thread_ts`, `requester`, and the exact message text. Nothing else is published.
3. The receiver returns a reply to the local authenticated ingress with the matching request id.
4. Nectic posts that reply **verbatim** into the stored thread using `thread_ts`.

Messages not addressed to Nectic are ignored. Replies with a wrong secret, wrong sender, unknown/duplicate request id, or a thread that has moved on are dropped without posting.

Actions beyond relay (lore, files, tools) are owner-only and guarded by `assertOwner`. No such actions are enabled in this build.

## Gates

- **Gate 1, routing:** addressed messages are escalated; unaddressed messages are ignored.
- **Gate 2, action:** only `OWNER_SLACK_USER_ID` may trigger non-relay actions, checked in code before execution.

## Setup

1. `npm install`
2. Copy `.env.example` to `.env`; fill Slack tokens, bot/owner user ids, the random `NTFY_TOPIC`, and `RELAY_SHARED_SECRET`. Never commit `.env`.
3. Slack app: Socket Mode on, subscribe only to `app_mention` and `message.im`. Do not subscribe to `message.channels`.
4. `npm start`

The receiver posts to `POST http://127.0.0.1:<REPLY_HTTP_PORT>/reply` with header `x-nectic-secret` and JSON `{ "request_id", "text", "from", "message_id" }`. This is a local ingress; Nectic does not implement the receiving side.

## Files

- `New Text Document.md` — voice reference supplied by the owner's receiving side. Never read by the bot at runtime.
- `docs/lore-rules.md` — boundaries for any future corpus. No crawler or corpus is implemented.
- `src/relay.js` — ping publish and verbatim reply delivery.
- `src/handler.js` — routing and rate limits.
- `src/reply-http.js` — local authenticated reply ingress.
- `src/email-relay.js` — disabled-by-default email capability (`EMAIL_RELAY_ENABLED=false`).

## Verification

- `npm test`
- `npm run audit`

Logs contain event names, ids, counts, and timings only. No shell, `eval`, or template strings built from message text. No profile picture or description is ever set.
