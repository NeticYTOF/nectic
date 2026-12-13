# Bounded Slack history lookup

The standalone script is for a separately authorized operator or the owner's authenticated responder. Do not expose it as a Slack command, to non-owners, or as a way to scrape contact details. Keep channel IDs and timestamps private unless disclosure is authorized. It does not send, join, change configuration, or modify the service. It reads the existing local Slack bot token, never a new user token. The search term is filtered locally and is not sent to Slack.

```sh
scripts/search.sh 'literal phrase'
scripts/search.sh 'literal phrase' C0123456789 7
scripts/search.sh 'literal phrase' '' 7
```

The wrapper takes a literal term, an optional channel ID and an optional window in whole days (1 to 14, default 3). It emits one JSON object. Call it with a real argument array. If using a remote shell relay, use its existing safe, structured argument transport; never interpolate or paste untrusted Slack text into a shell command. Only the already authenticated owner-side responder may call it.

For an operator running the Python script directly, `--channel` narrows results to one bot membership. `--thread-ts` with `--channel` prioritizes one known parent thread, even one older than the window. By default the script discovers threads from parent messages in the window; replies to older parents are not automatically discoverable. Slack may refuse access to a thread even if the bot can read channel history. The output reports that rather than treating the thread as empty. The script stops on rate limits or invalid authentication and does not retry. Run it on demand, not as a poller.

The JSON has timestamp and channel hits only, not raw message text. It includes searched channels and page counts, explicit unreachable reasons, membership pagination state, and budget limits hit. `complete_for_top_level_target_window` refers only to top-level history for the requested scope. `complete` is never true: a bot membership sweep is not a workspace-wide search, and thread coverage can be incomplete. Zero hits is not proof of absence. Verify the audience and independently ground any quoted or summarized content before sharing it.

Offline regression tests: `python3 test/slack-history-search_test.py`.
