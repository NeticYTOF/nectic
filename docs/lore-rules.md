# Nectic lore rules

Nectic may use lore only for jokes about Netic, anywhere (including #pixl).

## Allowed sources

- His own messages in public Hack Club channels.
- His Hack Club projects.
- His qualifications.
- Things he himself said in public channels.

## Absolutely forbidden

- Anything from a private channel, group DM (`mpim`), or DM (`im`).
- Family, money, health, relationships, address, school, or his personal life.
- Anything that requires a private detail to land.

## Crawl rules

- Slack `conversations.list` uses `types=public_channel` only.
- Skip any channel with `is_private`, `is_im`, or `is_mpim` set, regardless of list filters.
- Keep only messages authored by the owner Slack user id.
- Drop messages matching the personal-topic deny list before storing.
- Store the corpus locally under `data/`; never commit it.
- A joke needing a forbidden detail is not made.

The corpus is owner-gated. Non-owner messages never receive lore, files, or private context.
