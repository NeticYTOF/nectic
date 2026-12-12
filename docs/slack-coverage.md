# Slack API coverage exclusions

Nectic implements practical owner-invoked actions in these resource modules: conversations, chat, reactions, files, pins, bookmarks, usergroups, users, emoji, reminders, dnd, team, and canvases. See `README.md` for the exact method list and scopes.

The following families are deliberately **not** implemented. This table lists exclusions only; it is not a catalogue of the full Slack Web API.

| Excluded family | Reason |
| --- | --- |
| `admin` | Admin-only; outside a single workspace bot's least-privilege role. |
| `apps` | App management and distribution plumbing; not useful to an agent. |
| `assistant` | Assistant/agent plumbing; Nectic is a deterministic relay, not an assistant. |
| `auth` | Token testing/revocation plumbing; credentials stay in `.env`. |
| `calls` | Real-time call lifecycle; not useful to this relay. |
| `dialog` | Legacy interactive UI plumbing. |
| `functions` | Workflow function plumbing; no workflow execution is enabled. |
| `migration` | Enterprise workspace migration; enterprise-only. |
| `oauth` | App installation plumbing; handled outside the bot. |
| `openid` | Identity plumbing; not needed for owner-gated actions. |
| `rtm` | Legacy real-time messaging; Socket Mode is used instead. |
| `tooling` | Internal developer tooling; not useful to an agent. |
| `views` | Modal/Home tab UI plumbing; no interactive views are used. |
| `workflows` | Workflow builder plumbing; no autonomous workflow invocation. |
| Enterprise-only methods across resources | Enterprise grid controls exceed this workspace bot's scope. |
| `search.messages` without `SLACK_USER_TOKEN` | User-token-only; the bot token cannot call search. Enabled only when a separate user token is configured. |
