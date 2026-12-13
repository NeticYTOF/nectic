# Owner actions and multi-message replies

There is still one local HTTP listener. Both existing routes use the existing relay authentication. No worker consumer, mail listener or Slack command parser is required by this change.

## Deploy

1. Set `SLACK_BOT_OAUTH_SCOPES` to the current bot token's `x-oauth-scopes` header from `auth.test`. This is a non-secret comma-separated list. Keep the list and token in sync. A missing list disables action dispatch with `scopes_unverified`, without affecting conversation replies. If a Slack user token is already configured, its separately verified grant list goes in `SLACK_USER_OAUTH_SCOPES`.
2. Keep the production reply transport flags unchanged. Preserve the SQLite database; the new reply-stream table is added automatically. Back up the running source, config and database through the usual deployment workflow.
3. Update the existing authenticated responder to use the contracts below. Apply and test against the deployed tree, then restart once. `node --test test/owner-surface-loopback.test.js` uses only local doubles and does not contact Slack. Check service health without sending Slack test traffic.

## Owner action (`POST /action`)

Supply `request_id` from the current, still-open Slack request, an action name and `args`. The bot looks up the originating Slack requester in its database. The responder must keep its request-to-action binding and dispatch only explicit instructions from that request. An `actor_user_id` supplied by a client is ignored. Call the action before finishing the conversation request. A normal Slack message never calls this endpoint by itself.

| Request | `action` | Required arguments | Slack bot scope |
| --- | --- | --- | --- |
| Post | `chat_post_message` | `channel`, `text` | `chat:write` |
| Post in thread | `chat_post_message` | `channel`, `text`, `thread_ts` | `chat:write` |
| React | `reactions_add` | `channel`, `timestamp`, `name` | `reactions:write` |
| Upload | `files_upload` | `channel`, `filename`, `content_base64` | `files:write` |
| Set topic | `conversations_set_topic` | `channel`, `topic` | Public: `channels:manage` or `channels:write.topic`; private: `groups:write` or `groups:write.topic`; DMs: `im:write` or `im:write.topic`; group DMs: `mpim:write` or `mpim:write.topic` |
| Pin | `pins_add` | `channel`, `timestamp` | `pins:write` |
| Look up user by ID | `users_info` | `user` | `users:read` |
| List channels | `conversations_list` | None; `types` defaults to `public_channel` | `channels:read`, `groups:read`, `im:read` or `mpim:read` for each requested type |
| Join public channel | `conversations_join` | `channel` | `channels:join`; private channels require invitation |

Upload accepts optional `title` and parent `thread_ts`. The existing HTTP body limit includes the base64 overhead. The endpoint accepts the file's bytes, never a host path or a remote URL. Uploading uses Slack's get-upload-URL and complete-upload flow. Slack membership, workspace policy and resource permissions still apply to all actions. The Slack API's legacy file-comment creation and editing methods are retired; a reply on the file's thread uses `chat_post_message` instead. The user-token-only methods need a separate token and its own grants, not added bot privileges. Slack describes legacy reminder methods as degraded; do not treat them as a reliable substitute for normal Slack reminders.

## Conversational reply (`POST /reply`)

A single `text` or existing `parts` array still works. For incremental delivery, supply `request_id`, `text`, an integer `sequence` starting at `0`, and Boolean `final` on each call. Do not send `parts` with `sequence`. Wait for a successful or duplicate response before sending the next item, and use `final: true` only for the last item. Choose as many items as the answer actually needs.

Sequence 0 edits the original ack once if present; if no ack was created it posts the first message. Each following item posts separately, using only the saved channel and thread. The final item closes the request. Do not reopen it. HTTP 200 with `kind: duplicate` means the sequence already landed. HTTP 409 signals out-of-order, closed, conflicting, stale or unverified delivery. In particular, on `delivery_unverified`, inspect the original thread before taking further action: do not blindly retry or fallback to a second posting path. The ledger intentionally keeps the claim rather than risking a duplicate if Slack accepted a write whose response was lost.

## Relocate an owner-requested conversation to DM

When the verified owner explicitly asks to move the conversation to DM, send the substantive first piece through the existing sequence API with `relocate: "owner_dm"`, `sequence: 0` and the appropriate `final` Boolean. Do not send that content to the origin first. The requester comes from the stored Slack event, not a request-body actor field. No destination ID is accepted: Slack opens the existing bot's one-to-one conversation with the configured owner using `im:write`, then posts there using `chat:write`. Slack must return a DM channel and confirm the root message before the bot edits the original acknowledgement to a short pointer. It does not copy the channel's thread or the owner's question into the DM. Continue subsequent pieces without a relocation field on the same request and sequence; they are sent to the saved DM thread. This moves the responder's remaining pieces on that request; it does not move the Slack thread itself or retroactively move earlier posts. The owner can continue the conversation in the new DM thread.

If the API returns HTTP 503 with `relocation_missing_im_write` or `relocation_missing_chat_write`, report the named scope; `relocation_scopes_unverified` means do not infer a grant. `relocation_dm_open_failed` means Slack did not verify the DM destination. A delivery-unverified 409 means inspect the DM, not the public thread, before further action. Never fall back to the origin or send the private content by another path. This uses the existing listener and responder credentials; no new transport or key.

## Host-local owner notice

An authorized operator can run `node scripts/notify-owner.mjs` on the bot host, passing the approved notice body on stdin as data. There is no destination, actor, or request-ID argument, no HTTP route, and no automatic trigger. Do not add it to a Slack-triggered responder's command list or attach it to a poll, heartbeat or progress timer. Use it only for the owner's authorized completed-work notice or a correction the owner authorizes. Do not send on behalf of another person. Ordinary replies and any explicitly requested channel action still use the existing request-bound routes.

The process must own the private `.env` and `data/nectic.db` files and use the configured bot identity and verified owner Slack user ID. It requires `im:write` and `chat:write` and refuses non-DM destinations. It sends plain text and disables link previews. SQLite remembers attempts across invocations: no more than one attempted notice in fifteen minutes; an identical body is not posted twice, including after an ambiguous receipt. On `delivery_unverified`, inspect the owner's DM without blindly sending again. No new secret or service restart is required; no Slack traffic happens simply by installing these files. Test offline with `node --test test/proactive-owner-dm.test.js`.

## Reply ingress timing and optional shallow context check

`REPLY_TIMING_ENABLED=true` logs monotonic per-stage timings for ordinary HTTP replies. Match `reply_ingress_timing` by `trace_id` and by the request ID after the body is parsed. The stages separate body parsing, the non-waiting in-flight check, SQLite reads/writes, Slack history, DM open if applicable, the Slack write, and handler exit. Per-attempt `slack_http_start` and `slack_http_headers` separate time-to-headers from the gap before or between attempts (which can include queueing/backoff). SDK call time also includes response parsing; the wrapper does not consume the response or change retries/timeouts. Do not log content or credentials. Disable when the diagnosis is complete.

`LAZY_REPLY_HISTORY=true` removes the pre-write history call for the verified owner's one-to-one DM. Relocations already bypass the origin history read. Other replies still verify the original acknowledgement or anchor, but the read is bounded to that single timestamp, at most five returned messages instead of 200. The stored Slack channel and thread still determine where the reply goes. This setting does not change the separate tracked-thread polling loop. Disable it to restore the previous read behavior without another build; changing either environment setting requires a process restart.

Reply Slack writes (ack, answer, relocation and expiry) use the isolated write client. An independent bounded client handles pre-write history so a read cannot pause the write queue. Both use a 15-second timeout per Slack API call, zero SDK retries, and reject 429 immediately. Multiple parts are still separate calls. A confirmed 429 before any legacy piece or on the current sequenced piece returns `slack_rate_limited`; respect Slack's limit instead of repeating immediately. An ambiguous timeout or partially sent legacy reply returns `delivery_unverified` and leaves a durable claim. Inspect where it was supposed to land before any operator recovery; a legacy `/reply` retry or a switch to sequences must not replay it.
