# Nectic

Standalone Slack bot for Netic. Socket Mode, no public URL. Answers as Nectic, never as anyone else's assistant. Owner is `Netic`; the bot never prints his real name in a channel.

## Model

`opencode-go/hy4-flash`, confirmed from the session log (`model_change` and assistant `model` fields). Calls go to `https://opencode.ai/zen/go/v1/chat/completions` with `model: "hy4-flash"`. No model switching.

## Gates

- **Speech (Gate 1):** anyone addressed to Nectic gets a short in-character line. No lore, files, private context, or details about him.
- **Action (Gate 2):** only `OWNER_SLACK_USER_ID` can trigger orders, tools, lore, files, or escalation. Checked in code before any model call.

## Events

Only `app_mention` and `message.im`. No `message.channels` subscription. Tracked threads are polled with `conversations.replies`; replies go back in-thread via `thread_ts`.

## Escalation path

Owner-authorized escalations publish to `https://ntfy.sh/<secret-topic>` with JSON containing request id, channel id, `thread_ts`, requester, and a one-line question only. The topic comes from `.env` and is random. No message text, excerpts, or private content is published. The receiving side is owned by the user and is not implemented here. Email relay code is present but disabled and unused by default (`EMAIL_RELAY_ENABLED=false`).

## Setup

1. `npm install`
2. Copy `.env.example` to `.env`, fill all secrets. Never commit `.env`.
3. Slack app: enable Socket Mode, subscribe to bot events `app_mention` and `message.im` only, invite the bot to channels. Do not subscribe to `message.channels`.
4. `npm start`

## Verification

- `npm test`
- `npm run audit`

Logs contain event names, ids, counts, and timings only — never tokens or message bodies. No shell, no `eval`, no template strings built from message text. No profile picture or description is ever set by this code.
