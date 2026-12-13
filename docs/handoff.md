# Hand-off

Off unless `HANDOFF_PREFIX` is set (for example `handoff:`). Only the owner can trigger it.

1. Owner message starts with the prefix (a leading bot mention is allowed). The text is sent verbatim.
2. `publishEscalation` runs as usual, with `context.handoff = true`. The ack slot carries the
   started line (`HANDOFF_STARTED_TEXT`) instead of the ack text. If that line cannot be posted,
   nothing is published and the request is closed (`handoff_started_line_failed`).
3. The payload (ntfy or worker) carries `handoff: true` beside channel, thread_ts, requester and text.
   The request stays open, with `handed_off_at` set.
4. The main agent returns the result through the existing `/reply` path. For a handed-off
   request the first piece is posted as its own message; the started line is not edited.
   The final piece closes the request.
5. Nothing times a request out. Once a request has been open `STILL_RUNNING_INTERVAL_MS`
   (default 30 minutes, also read from `HANDOFF_TIMEOUT_MS`) the started line is edited to
   `HANDOFF_STILL_RUNNING_TEXT` and `last_notice_at` moves forward, so the next refresh is another full
   interval away. The request stays open however long the answer takes. A publish failure after the
   started line edits it to `HANDOFF_EXPIRED_TEXT` and expires the request. If the started line itself
   cannot be posted, a plain `HANDOFF_NOT_STARTED_TEXT` line is posted, best effort.
6. A reply for an expired request posts as a new message in the stored channel and thread
   (kind `late`) instead of being refused.
