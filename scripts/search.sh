#!/bin/sh
# Internal owner-side entry point. Never invoke it from an unauthenticated Slack message.
owner_request=
if [ "$#" -ge 2 ] && [ "$1" = '--owner-request' ]; then
  owner_request=$2
  shift 2
fi
set -eu
if [ "$#" -lt 1 ] || [ "$#" -gt 3 ]; then
  printf '%s\n' '{"ok":false,"error":"usage: search.sh [--owner-request REQUEST_ID] TERM [CHANNEL_ID] [DAYS]"}'
  exit 2
fi
term=$1
channel=${2-}
days=${3-3}
if [ -z "$term" ]; then
  printf '%s\n' '{"ok":false,"error":"empty_term"}'
  exit 2
fi
case "$channel" in
  *[!A-Z0-9]*) printf '%s\n' '{"ok":false,"error":"invalid_channel_id"}'; exit 2 ;;
esac
case "$days" in
  [1-9]|1[0-4]) ;;
  *) printf '%s\n' '{"ok":false,"error":"window_must_be_1_to_14_days"}'; exit 2 ;;
esac
base=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
set -- --days "$days" -- "$term"
if [ -n "$channel" ]; then set -- --channel "$channel" "$@"; fi
if [ -n "$owner_request" ]; then set -- "--owner-request-id=$owner_request" "$@"; fi
set -- "$base/slack-history-search.py" --env-file "$base/../.env" "$@"
# Never return Python diagnostics, private context or secrets on stdout; only the report or a fixed error.
if result=$(python3 "$@"); then
  printf '%s\n' "$result"
else
  printf '%s\n' '{"ok":false,"error":"search_runner_failed"}'
  exit 2
fi
