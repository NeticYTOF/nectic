# Nectic

Deterministic Slack relay for Netic. Socket Mode, no public URL. Nectic has **no AI**: no model, provider, model key, prompt, or generated/rewritten/summarized replies. `New Text Document.md` is a voice reference for the owner's receiver only; runtime code never reads it.

## Setup

1. `npm install`
2. Copy `.env.example` to `.env` and fill Slack bot/app tokens, bot/owner user ids, random `NTFY_TOPIC`, and `RELAY_SHARED_SECRET`. Never commit `.env`.
3. Slack app: Socket Mode on, subscribe only to `app_mention` and `message.im`; never `message.channels`.
4. Add the least-privilege scopes below. Include **`canvases:read` and `canvases:write`**.
5. `npm start`

Checks: `npm test`, `npm run audit`, `npm run check:5m` (runs both immediately and every five minutes).

## Relay

Addressed messages escalate to `https://ntfy.sh/<secret-topic>` with request id, channel id, `thread_ts`, requester id, and exact message text. The receiver posts to `POST /reply` with `x-nectic-secret` and `{request_id, text, from, message_id}`; Nectic posts that text verbatim to the stored thread. Unaddressed messages are ignored. Wrong secret/sender, duplicate, unknown, or stale replies are dropped.

## Owner actions

`POST http://127.0.0.1:<REPLY_HTTP_PORT>/action`
Header: `x-nectic-secret: <RELAY_SHARED_SECRET>`
Body: `{ "actor_user_id": "<OWNER_SLACK_USER_ID>", "action": "<name>", "args": { ... } }`

Owner auth is checked in the dispatcher and again before every Slack API call. Each action has its own allowlisted schema; unknown keys, wrong types, missing fields, and unknown actions are rejected. No message text is interpreted as a command and no action is selected autonomously.

Success `200 {ok:true,data}`. Errors: `401` invalid secret, `403` non-owner, `400` invalid action/arguments, `429` rate limit, `502` other Slack error. Error bodies contain only a code and generic message.

### Exposed methods (62 when a user token is configured; 61 without search)

| Resource | Actions |
| --- | --- |
| conversations | `conversations_list`, `conversations_history`, `conversations_replies`, `conversations_members`, `conversations_info`, `conversations_join`, `conversations_leave`, `conversations_invite`, `conversations_rename`, `conversations_set_topic`, `conversations_set_purpose`, `conversations_archive`, `conversations_open` |
| chat | `chat_post_message`, `chat_update_message`, `chat_delete_message`, `chat_schedule_message`, `chat_list_scheduled_messages`, `chat_delete_scheduled_message` |
| reactions | `reactions_add`, `reactions_remove`, `reactions_get` |
| files | `files_list`, `files_info`, `files_delete`, `files_comments_add`, `files_comments_edit`, `files_comments_delete` |
| pins | `pins_add`, `pins_remove`, `pins_list` |
| bookmarks | `bookmarks_list`, `bookmarks_add`, `bookmarks_remove` |
| usergroups | `usergroups_list`, `usergroups_create`, `usergroups_update`, `usergroups_members` |
| users | `users_list`, `users_info`, `users_profile_get`, `users_profile_set`, `users_presence` |
| emoji | `emoji_list` |
| reminders | `reminders_add`, `reminders_list`, `reminders_delete` |
| dnd | `dnd_info`, `dnd_set_snooze` |
| team | `team_info` |
| canvases | `canvases_create`, `canvases_edit_insert_at_start`, `canvases_edit_insert_at_end`, `canvases_edit_insert_before`, `canvases_edit_insert_after`, `canvases_edit_replace`, `canvases_edit_delete_section`, `canvases_edit_rename`, `canvases_delete`, `canvases_access_set`, `canvases_sections_lookup` |
| search | `search_messages` — only when `SLACK_USER_TOKEN` is set |

### Scopes

| Resource | Bot scopes |
| --- | --- |
| conversations | `channels:read`, `channels:history`, `channels:join`, `channels:manage`; add `groups:read`, `groups:history`, `im:read`, `im:history`, `mpim:read`, `mpim:history` as needed |
| chat | `chat:write` |
| reactions | `reactions:read`, `reactions:write` |
| files | `files:read`, `files:write` |
| pins | `pins:read`, `pins:write` |
| bookmarks | `bookmarks:read`, `bookmarks:write` |
| usergroups | `usergroups:read`, `usergroups:write` |
| users | `users:read`, `users.profile:read`, `users.profile:write` |
| emoji | `emoji:read` |
| reminders | `reminders:read`, `reminders:write` |
| dnd | `dnd:read`, `dnd:write` |
| team | `team:read` |
| canvases | `canvases:read`, `canvases:write` |
| search | none on the bot token; user token needs `search:read` |

### Token caveats

- `SLACK_BOT_TOKEN` (`xoxb`) is used for every action except search.
- `SLACK_USER_TOKEN` (`xoxp`) is optional and stored only in `.env`. It is used **only** for `search_messages`; the bot token cannot call search. With no user token, search is absent from the action list and returns `user_token_required`.
- Canvas writes use the bot token where Slack grants that token write access. `canvas_not_found` is reported as `permission_not_found`; Nectic never broadens scope or retries with another token.
- `canvases_access_set` requires `confirm_owner_instruction: true` and exactly one of `channel_ids` or `user_ids`. It is called only from that explicit owner instruction.
- `users_profile_set` is an explicit owner action for a specified user. Nectic never sets its own profile picture or description.

Deliberate API exclusions are in `docs/slack-coverage.md`. No shell, `eval`, or template string built from message text. Logs contain no tokens or message bodies. Email relay stays disabled via `EMAIL_RELAY_ENABLED=false`.
