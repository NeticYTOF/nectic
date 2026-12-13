# Hand-off

Off unless `HANDOFF_PREFIX` is set (for example `handoff:`). Only the owner can trigger it.

1. Owner message starts with the prefix (a leading bot mention is allowed). The text is sent verbatim.
2. **Interim line first.** Before anything else happens on the request (before any db read or write,
   before the hand-off is registered, before the publish) a short line the bot wrote itself goes out
   in the thread. The caller supplies it as `context.interimLine` (`handleEvent({ event, deps, interimLine })`
   forwards it, for every request, not just hand-offs). It is stored as the ack slot, so it is the
   heartbeat while a long job runs; it is never edited to carry the answer. Order is always:
   interim line, then the first answer if any, then the hand-off registration, then the result later as its own message.
   If no interim line is supplied (or it is blank), or nothing at all could be posted, the default text
   below is the fallback, so callers that do not send one behave as before.
   `publishEscalation` runs as usual, with `context.handoff = true`. The default ack slot carries the
   started line (`HANDOFF_STARTED_TEXT`) instead of the ack text. If that line cannot be posted,
   nothing is published and the request is closed (`handoff_started_line_failed`).
   **Answer first.** If the caller supplies `context.firstAnswer` (the responder computes it; the
   relay does not call a model; `handleEvent({ event, deps, firstAnswer })` forwards it for hand-offs only),
   that text is posted right after the interim line (or as the opening message when there is none, in
   place of the started line), and the hand-off is registered after it. It is not stored as the ack slot, so the still-running refresh never edits
   it, and a publish failure posts `HANDOFF_EXPIRED_TEXT` as a new message rather than overwriting it.
   If the first answer cannot be posted, the started line is tried; if that fails too, the fallback below applies.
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
