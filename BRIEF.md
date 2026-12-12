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
GATE 2, action: only the owner may invoke an explicit action through the authenticated owner-side relay. Enforce owner authentication in code before every action and validate each action's structured arguments. A non-owner message may be escalated only when addressed to Nectic; it can never trigger an action. Actions happen only on the owner's explicit instruction, never because Nectic decides they are useful. There is no model call in either gate.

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

## Owner-invoked Slack actions

Expose a deterministic Slack action surface that the owner can invoke through the authenticated relay. Nectic has no AI and does not infer, select, or initiate actions. Accept only explicit, structured action requests from the authenticated owner-side receiver; do not interpret arbitrary Slack message text as a command. Enforce owner authentication in code at the action dispatcher and before each Slack API call. Non-owner messages, including addressed messages, can never invoke these actions. Validate required arguments, reject unknown actions and malformed requests, and return clear errors to the owner-side receiver without leaking credentials.

Implement the practical Slack API surface an agent needs to perform useful actions, grouped into resource modules, not one giant dispatcher: conversations, chat, reactions, files, pins, bookmarks, usergroups, users, emoji, reminders, dnd, team, and canvases. Include all methods previously requested for these resource groups, plus other practical methods that let the owner read, manage, and act on workspace content. Use Slack's official Web API docs as the source for method names, arguments, and scopes.

Do not spend effort on plumbing-only families: `admin`, `apps`, `assistant`, `auth`, `calls`, `dialog`, `functions`, `migration`, `oauth`, `openid`, `rtm`, `tooling`, `views`, and `workflows`. Exclude enterprise-only methods. Keep a concise committed coverage table that lists only deliberate exclusions with a short reason: user-token-only, admin-only, enterprise-only, or not useful to an agent. Search needs a user token; the bot token cannot call it. Keep search out unless `SLACK_USER_TOKEN` is explicitly configured separately from the bot token, and document that boundary.

Canvas operations include `canvases.create`, `canvases.edit` (insert_at_start, insert_at_end, insert_before, insert_after, replace, delete section, rename), `canvases.delete`, `canvases.access.set`, and `canvases.sections.lookup`. Add `canvases:read` and `canvases:write` to the Slack app scope list. The bot token can edit canvases when Slack grants write access; `canvases.access.set` is only called on explicit owner instruction. Treat `canvas_not_found` as Slack's permission/not-found result, not a reason for autonomous access changes.

Use least-privilege scopes for each implemented method and document them. Handle API errors and rate limits. Never use message content to construct shell commands or code. Actions must be explicit structured owner instructions, validated per action, owner-authenticated before every API call, and never selected or invoked autonomously. Organize schemas and implementation by resource. Tests must prove owner-only gating, argument validation, and exact argument pass-through for every exposed action, using a consistent test pattern for each resource and added method.

## Email relay

Keep the existing email relay capability behind an explicit feature flag, disabled and unused by default. The active trigger path is ntfy. If the email relay is later enabled, outbound mail may go only to `1mktnl@mail.instinct.com`; inbound mail must validate the shared secret header, expected From, Message-ID dedupe, request id, and thread before posting. Drop unsigned, mismatched, duplicate, or stale-thread replies.

## Lore

Do not build a model or an autonomous lore crawler. A future corpus, if enabled by the owner, may include only his own messages in public Hack Club channels, for jokes about him anywhere including #pixl.

Allowed: his personality, Hack Club projects, qualifications, and things he himself said in public channels.
Forbidden absolutely: anything from private channels, group DMs or DMs, and anything personally personal: family, money, health, relationships, address, school, or personal life. The crawler must skip private, archived-private, mpim, and im channels. If a joke needs a private detail to land, do not make it. Record this in a rules file. The current bot must not use any corpus to generate replies.

## Security

All secrets in `.env`, gitignored. Before each push, inspect `git log -p` for credentials. If a secret ever lands in a commit, stop and report; do not rewrite history or force-push. No shell or eval of message content, and no template string built from message text. Rate limit per user and per channel, and cap ping publishes per minute. Logs never contain tokens or message bodies.

## Development

Single agent, no subagents. One visible thread. Build it yourself and report the work. Treat this as a finished tool, not a prototype: handle errors cleanly, leave no TODOs in shipped paths, provide a README another developer can follow to configure and run it, and include tests for the gates, relay lifecycle, and owner-only Slack action surface. `npm audit` must be clean and the complete test suite must pass.

## Acceptance

1. An owner mention routes a ping and stores its channel/thread/request ids.
2. A non-owner message not addressed to Nectic is ignored.
3. A non-owner message addressed to Nectic may be escalated to the owner, but never publishes an action or causes any other effect.
4. An owner message in an allowed thread routes its exact message text as the escalation.
5. A matching receiver reply is posted verbatim into the correct thread; wrong, duplicate, or stale replies are dropped.
6. No model/provider call is made by Nectic.
7. No profile picture or description is set.
8. All listed Slack actions require an authenticated explicit owner instruction; non-owners cannot invoke them.
9. The README supports setup and operation, shipped paths have no TODOs, errors are handled cleanly, `npm audit` is clean, and tests pass.
