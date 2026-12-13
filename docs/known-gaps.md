# Known gaps, left on purpose (2026-12-13)

Facts from reading the code at this commit. Nothing here was exercised against live Slack.

## Files and attachments with empty text

Not fixed. What happens now: a file-only message arrives with `event.text === ''`
(and `event.files[]` set). `handleEvent` does not look at `files` or `subtype`, and
`buildPingPayload` / `buildWorkerPayload` / `publish()` in `worker/src/relay-core.js`
carry only `text`. So:

- In a DM the message is escalated with an empty ask and the main agent sees nothing.
- In a channel a file-only post has no mention, so it is ignored before it gets that far.

What a fix takes:

1. `handler.js`: decide what an empty-text file message is (escalate it, or ignore it).
   Check `event.subtype` (`file_share`) so edits and deletes are not treated as asks.
2. Carry file metadata (id, name, mimetype, size) in the payload. `relay-core.publish`
   copies a fixed list of fields, so the worker needs a new field and a size cap;
   `STRING_FIELDS` validation will not accept an array as is.
3. The main agent needs `files:read` on the bot token to call `files.info` and download
   `url_private` (bearer token). Confirm that scope is granted via `SLACK_BOT_OAUTH_SCOPES`.
4. Keep the verbatim-text rule: the ask stays `event.text`, files travel beside it.
5. Tests: file-only DM, file with caption, file-only in a channel, `message_changed`.

## Channel lookup by name

Not fixed. Every action in `src/actions/conversations.js` takes a channel **id**
(`T.STRING`, passed straight to Slack). Nothing resolves `#name` to an id, although the
`conversations_list` action exists. A fix is a helper over it (paged, `types`,
`exclude_archived`) plus a cached name-to-id map
with a TTL, `channels:read` / `groups:read` for private channels, and a rule for
ambiguous or renamed channels. `conversations.list` is itself rate limited, so cache it.

## conversations.replies rate limits

Not fixed. Two callers use `conversations.replies`:

- `pollTrackedThreads` in `src/index.js`: one call per tracked thread every
  `THREAD_POLL_MS` (30 s), `limit: 200`, no pagination, sequential. N threads is about
  2N calls a minute; past roughly 25 tracked threads that exceeds a Tier 3 budget of
  about 50 a minute. Errors are caught and logged as `thread_poll_error`, with no
  backoff and no `Retry-After` handling, and the thread list only grows.
- Neither caller handles a partial read: a thread longer than the page, or a call that fails midway, is
  treated as the whole history (poller) or as unavailable (reply path).
- `isAckPresent` in `src/thread.js`, on the reply path. It is already bounded
  (no retries, 15 s timeout, `rejectRateLimitedCalls`) and returns `slack_rate_limited`;
  `LAZY_REPLY_HISTORY` skips it for the owner's DM.

Check Slack's current limits for this app's distribution type before relying on the
Tier 3 figure; Slack has tightened `conversations.replies` for some app types, and
that was not verified here. A fix: honour `Retry-After`, back off per thread, poll only
threads with recent activity, and prefer the Events API over polling.

## Coalescer drops later messages' context

Not fixed, and not to be fixed in the change that added the late-reply path. `src/coalesce.js`
merges a burst of messages using the first message's `event` and `context`
(`group = { events: [event], context, ... }`). A later message's own context (for example its
`threadTs` or hand-off flag) is dropped; only its text joins the merge. Dormant while
`COALESCE_MS` is unset, since nothing is coalesced then.

## Also seen, not touched

- `core.push` in `worker/src/relay-core.js` returns a body that references `input` and
  `receivedAt`, which do not exist there. It throws a ReferenceError after saving, and
  `/internal/push` is not in the edge worker's route allow-list, so it is unreachable.
- Bot-topic items are leased by `pop` and never acknowledged. `sweepLeases` requeues them
  after `leaseMs` because they never get `replied`, so a delivered bot reply comes back
  every 10 minutes. `postReply` drops it as a delivered request, so it is wasted work, not a
  double answer. (Late replies only post for `expired` requests, never `delivered`, for this reason.)
- `src/index.js` calls `createEmailRelay` without importing it. Only reached when
  `EMAIL_RELAY_ENABLED=true`.

## Zombie reply streams

Not fixed, being decided separately. A stream that opens a `reply_stream` row and never sends
its final piece stays open forever. Everything keyed on "no reply_stream row" then skips it:
the still-running notice sweep, the local queue reader, and the legacy reply path. So the request
gets no more notices and is never re-offered to a reader, and nothing reaps the row.
