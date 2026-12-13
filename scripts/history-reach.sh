#!/bin/sh
# Internal owner-side entry point. Always use the originating Slack request ID.
set -eu
base=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
if [ "$#" -eq 3 ] && [ "$2" = pins ]; then
  set -- "--owner-request-id=$1" --pins "--channel=$3"
elif [ "$#" -eq 4 ] && [ "$2" = thread ]; then
  set -- "--owner-request-id=$1" --fetch "--channel=$3" "--thread-ts=$4" --thread-calls 5
elif [ "$#" -ge 5 ] && [ "$#" -le 7 ] && [ "$2" = range ]; then
  owner=$1 channel=$3 oldest=$4 latest=$5 pages=${6-5} cursor=${7-}
  set -- "--owner-request-id=$owner" --fetch "--channel=$channel" "--oldest=$oldest" "--latest=$latest" "--channel-calls=$pages"
  if [ -n "$cursor" ]; then set -- "$@" "--history-cursor=$cursor"; fi
elif [ "$#" -ge 6 ] && [ "$#" -le 8 ] && [ "$2" = bulk ]; then
  owner=$1 channel=$3 oldest=$4 latest=$5 term=$6 pages=${7-12} cursor=${8-}
  set -- "--owner-request-id=$owner" --bulk "--channel=$channel" "--oldest=$oldest" "--latest=$latest" "--channel-calls=$pages" --max-seconds 15 -- "$term"
  if [ -n "$cursor" ]; then set -- "--history-cursor=$cursor" "$@"; fi
elif [ "$#" -ge 6 ] && [ "$#" -le 8 ] && [ "$2" = keyword ]; then
  owner=$1 channel=$3 oldest=$4 latest=$5 term=$6 pages=${7-5} cursor=${8-}
  set -- "--owner-request-id=$owner" --top-level-only "--channel=$channel" "--oldest=$oldest" "--latest=$latest" "--channel-calls=$pages" -- "$term"
  if [ -n "$cursor" ]; then set -- "--history-cursor=$cursor" "$@"; fi
else
  printf '%s\n' '{"ok":false,"error":"usage: history-reach.sh REQUEST_ID pins CHANNEL | thread CHANNEL PARENT_TS | range CHANNEL OLDEST LATEST [PAGES] [CURSOR] | bulk CHANNEL OLDEST LATEST TERM [PAGES] [CURSOR] | keyword CHANNEL OLDEST LATEST TERM [PAGES] [CURSOR]"}'
  exit 2
fi
if result=$(python3 "$base/slack-history-search.py" --env-file "$base/../.env" "$@"); then
  printf '%s\n' "$result"
else
  printf '%s\n' '{"ok":false,"error":"history_fetch_failed"}'
  exit 2
fi
