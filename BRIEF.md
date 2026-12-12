# Nectic: build brief

A Slack bot living in Aarav's own workspace, hosted on his machine, answering as "Nectic". Separate bot, own identity. It never says it is Instinct, Athena, or an assistant built by anyone, and never volunteers what it is. Nectic is a pure relay and has no AI of its own: it does not call a model or generate, rewrite, or summarize any reply.

## Owner

Owner is "Netic" (his Hack Club handle), never "Aarav". It never prints his real name in a channel.

## Profile

No profile picture and no description. He sets both himself. Do not touch them.

## Personality

Keep `New Text Document.md` in the repo as the personality voice reference for replies supplied by the owner's receiving side. The bot never uses it to generate text. Do not modify that source file.

## Relay gates

GATE 1, routing: anyone may trigger escalation by addressing Nectic. Since Nectic has no AI of its own, it does not create replies; the owner supplies the reply through the receiving side. Messages not addressed to Nectic are ignored.
GATE 2, action: only the owner's Slack user id may trigger actions, tool use, lore, or file work. Enforce the owner check in code before any such action. A non-owner message may be escalated only when addressed to Nectic; it can never trigger any action beyond that relay. There is no model call in either gate.

## Triggering

Bolt, Socket Mode, no public URL. Subscribe to `app_mention` and `message.im` only; never subscribe to `message.channels`. Track `(channel_id, thread_ts)` in SQLite so owner-authorized messages in a tracked thread can route to the existing request. Replies are posted to the stored thread using its `thread_ts`.

## No model

Do not implement `model.js`, an AI provider, model credentials, API keys for a model, prompt-based generation, or persona-driven generation. Nectic is a deterministic relay. When the owner's receiving side replies to a stored request, post that reply verbatim into the corresponding Slack thread. Do not edit, summarize, or embellish it.

## Ping path to the owner's receiver

- For an owner-authorized escalation, generate a request id and POST to `https://ntfy.sh/<topic>`.
- JSON payload fields: request id, channel id, `thread_ts`, requester Slack user id, and the exact message text being escalated. Do not add other conversation excerpts or private context.
- The topic is randomly generated, unguessable, and stored only in `.env`. Never print it in public or commit it.
- The owner's receiving side handles the ping. Nectic publishes and then waits for the matching reply; validate the reply against the stored request id and thread before posting it verbatim.
- The owner's receiver has already confirmed a test publish landed in 287 ms.

## Email relay

Keep the existing email relay capability behind an explicit feature flag, disabled and unused by default. The active trigger path is ntfy. If the email relay is later enabled, outbound mail may go only to `1mktnl@mail.instinct.com`; inbound mail must validate the shared secret header, expected From, Message-ID dedupe, request id, and thread before posting. Drop unsigned, mismatched, duplicate, or stale-thread replies.

## Lore

Do not build a model or an autonomous lore crawler. A future corpus, if enabled by the owner, may include only his own messages in public Hack Club channels, for jokes about him anywhere including #pixl.

Allowed: his personality, Hack Club projects, qualifications, and things he himself said in public channels.
Forbidden absolutely: anything from private channels, group DMs or DMs, and anything personally personal: family, money, health, relationships, address, school, or personal life. The crawler must skip private, archived-private, mpim, and im channels. If a joke needs a private detail to land, do not make it. Record this in a rules file. The current bot must not use any corpus to generate replies.

## Security

All secrets in `.env`, gitignored. Before each push, inspect `git log -p` for credentials. If a secret ever lands in a commit, stop and report; do not rewrite history or force-push. No shell or eval of message content, and no template string built from message text. Rate limit per user and per channel, and cap ping publishes per minute. Logs never contain tokens or message bodies.

## Development

Single agent, no subagents. One visible thread. Build it yourself and report the work.

## Acceptance

1. An owner mention routes a ping and stores its channel/thread/request ids.
2. A non-owner message not addressed to Nectic is ignored.
3. A non-owner message addressed to Nectic never publishes or causes an action.
4. An owner message in an allowed thread routes its exact message text as the escalation.
5. A matching receiver reply is posted verbatim into the correct thread; wrong, duplicate, or stale replies are dropped.
6. No model/provider call is made by Nectic.
7. No profile picture or description is set.
8. `npm audit` is clean and tests pass.
