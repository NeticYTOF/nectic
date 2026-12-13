#!/usr/bin/env python3
"""A bounded, read-only literal search of chats this Slack bot belongs to."""
import argparse
from decimal import Decimal, InvalidOperation
import json
import os
from pathlib import Path
import re
import sqlite3
import time
import urllib.error
import urllib.parse
import urllib.request


class SearchStop(Exception):
    pass


class SlackFailure(Exception):
    pass


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def slack_client(token, *, api_root='https://slack.com/api/'):
    opener = urllib.request.build_opener(NoRedirect)

    def call(method, **params):
        url = api_root + method + '?' + urllib.parse.urlencode(params)
        request = urllib.request.Request(url, headers={'Authorization': f'Bearer {token}'})
        try:
            with opener.open(request, timeout=5) as response:
                payload = json.load(response)
        except urllib.error.HTTPError as error:
            raise SlackFailure('ratelimited' if error.code == 429 else f'http_{error.code}') from None
        except (OSError, ValueError):
            raise SlackFailure('transport_or_invalid_response') from None
        if not isinstance(payload, dict) or payload.get('ok') is not True:
            code = payload.get('error', '') if isinstance(payload, dict) else ''
            raise SlackFailure(code if isinstance(code, str) and re.fullmatch(r'[a-z0-9_]{1,64}', code)
                               else 'invalid_response')
        return payload

    return call


def search(api, term, *, oldest, latest, channel=None, thread=None, max_calls=32,
           channel_calls=5, thread_calls=2, max_seconds=20, fetch=False, include_content=False):
    if fetch and not (channel and include_content):
        raise ValueError('fetch requires a channel and content access')
    deadline = time.monotonic() + max_seconds
    report = {'window': {'oldest': oldest, 'latest': latest}, 'calls': 0, 'capped': False,
              'caps': [], 'searched': [], 'unreachable': [], 'membership_complete': False,
              'hits': [], 'hit_count': 0, 'complete': False,
              'coverage_limitations': ['Only memberships visible to this bot; non-member channels are outside this search.',
                                       'Replies under parents older than the window are not discovered automatically.']}
    needle = term.casefold()
    if fetch:
        report['coverage_limitations'] = ['Targeted fetch only; this is not a workspace search.',
                                          'A channel range fetch reads top-level history; fetch a known parent thread for replies.']
    low, high = Decimal(oldest), Decimal(latest)
    halted = None
    found = {}

    def cap(reason, **location):
        report['capped'] = True
        report['caps'].append({'reason': reason, **location})

    def unreachable(reason, **location):
        report['unreachable'].append({'reason': reason, **location})

    def call(method, **params):
        nonlocal halted
        if halted is None and report['calls'] >= max_calls:
            halted = 'global_call_cap'
        if halted is None and time.monotonic() >= deadline:
            halted = 'deadline'
        if halted is not None:
            raise SearchStop(halted)
        report['calls'] += 1
        try:
            return api(method, **params)
        except SlackFailure as error:
            if str(error) in {'ratelimited', 'invalid_auth', 'token_revoked', 'account_inactive', 'not_authed'}:
                halted = str(error)
            raise

    def paging(method, key, limit, **params):
        cursors = set()
        while True:
            page = call(method, limit=limit, **params)
            rows = page.get(key)
            if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
                raise SlackFailure('invalid_response')
            metadata = page.get('response_metadata') or {}
            cursor = metadata.get('next_cursor', '') if isinstance(metadata, dict) else ''
            if not isinstance(cursor, str):
                raise SlackFailure('invalid_pagination')
            cursor = cursor.strip()
            yield rows, bool(cursor or page.get('has_more'))
            if cursor:
                if cursor in cursors:
                    raise SlackFailure('repeated_cursor')
                cursors.add(cursor)
                params['cursor'] = cursor
            elif page.get('has_more') and method == 'conversations.history' and rows:
                # Slack history also supports time pagination when no cursor is offered.
                next_latest = rows[-1].get('ts', '')
                try:
                    if not low <= Decimal(next_latest) < Decimal(params['latest']):
                        raise SlackFailure('invalid_time_pagination')
                except (InvalidOperation, TypeError):
                    raise SlackFailure('invalid_time_pagination') from None
                params.pop('cursor', None)
                params['latest'] = next_latest  # include this boundary once more; hits are deduplicated by ts
            elif page.get('has_more'):
                raise SlackFailure('missing_pagination_cursor')
            else:
                return

    def match(messages, channel_id, source, parent=None):
        for message in messages:
            ts, text = message.get('ts'), message.get('text')
            if not isinstance(ts, str) or not isinstance(text, str):
                continue
            try:
                in_window = low <= Decimal(ts) <= high
            except InvalidOperation:
                continue
            folded = text.casefold()
            offset = folded.find(needle)
            if not in_window or offset < 0:
                continue
            thread_ts = parent or message.get('thread_ts') or (ts if message.get('reply_count') else None)
            item = {'channel': channel_id, 'ts': ts, 'source': source}
            if isinstance(thread_ts, str):
                item['thread_ts'] = thread_ts
            if include_content and isinstance(message.get('user'), str):
                item['user_id'] = message['user']
            if fetch:
                item.update(text=text[:4000], text_truncated=len(text) > 4000)
            elif include_content:
                # Casefold can expand some Unicode characters; map the match offset back to the original text.
                start = 0
                if offset >= 120:
                    folded_pos = 0
                    for index, char in enumerate(text):
                        folded_pos += len(char.casefold())
                        if folded_pos > offset - 100:
                            start = index
                            break
                excerpt = text[start:start + 320]
                item.update(excerpt=excerpt, excerpt_truncated=bool(start or start + len(excerpt) < len(text)))
            found.setdefault((channel_id, ts), item)

    members = {}
    try:
        for page, more in paging('users.conversations', 'channels', 100,
                                 types='public_channel,private_channel,im,mpim', exclude_archived='false'):
            members.update((c['id'], c) for c in page if isinstance(c.get('id'), str))
        report['membership_complete'] = True
    except SearchStop as error:
        cap(str(error), phase='membership')
    except SlackFailure as error:
        unreachable(str(error), phase='membership')

    if channel and channel not in members:
        unreachable('not_in_bot_memberships' if report['membership_complete'] else 'membership_not_verified', channel=channel)
    targets = [channel] if channel in members else list(members) if not channel else []
    report['mode'] = 'fetch' if fetch else 'search'
    report['memberships_seen'] = len(members)
    report['target_channels'] = len(targets)
    bounds = {'oldest': oldest, 'latest': latest, 'inclusive': 'true'}
    for cid in targets:
        if halted:
            if halted in {'global_call_cap', 'deadline'}:
                cap(halted, channel=cid, phase='unsearched')
            else:
                unreachable(halted, channel=cid, phase='unsearched')
            continue
        use = {'channel': cid, 'history_pages': 0, 'thread_pages': 0, 'history_complete': False,
               'discovered_threads_complete': False}
        threads = dict.fromkeys([thread] if thread else [])
        remaining = channel_calls
        # With an explicit thread, fetch it first so busy history cannot consume its budget.
        if fetch:
            phases = ('replies',) if thread else ('history',)
        else:
            phases = ('replies', 'history') if thread else ('history', 'replies')
        for mode in phases:
            targets_here = [None] if mode == 'history' else list(threads)
            finished = True
            for parent in targets_here:
                place = {'channel': cid, **({'thread_ts': parent} if parent else {})}
                if remaining <= 0 or (parent and use['thread_pages'] >= thread_calls):
                    finished = False
                    cap('per_channel_call_cap' if remaining <= 0 else 'thread_call_cap', **place)
                    break
                params = {'channel': cid, **bounds, **({'ts': parent} if parent else {})}
                try:
                    for messages, more in paging('conversations.' + mode, 'messages', 15, **params):
                        remaining -= 1
                        use['thread_pages' if parent else 'history_pages'] += 1
                        match(messages, cid, 'thread' if parent else 'history', parent)
                        if not parent:
                            for message in messages:
                                if message.get('reply_count', 0) and isinstance(message.get('ts'), str):
                                    threads.setdefault(message['ts'], None)
                        if more and (remaining <= 0 or (parent and use['thread_pages'] >= thread_calls)):
                            cap('per_channel_call_cap' if remaining <= 0 else 'thread_call_cap', **place)
                            finished = False
                            break
                except SearchStop as error:
                    if str(error) in {'global_call_cap', 'deadline'}:
                        cap(str(error), phase=mode, **place)
                    else:
                        unreachable(str(error), phase=mode, **place)
                    finished = False
                    break
                except SlackFailure as error:
                    unreachable(str(error), phase=mode, **place)
                    finished = False
                    if halted or not parent:
                        break
            use['history_complete' if mode == 'history' else 'discovered_threads_complete'] = finished
        if thread and not fetch:
            use['discovered_threads_complete'] = False
            if set(threads) - {thread}:
                report['coverage_limitations'].append('Explicit-thread mode did not search other discovered threads.')
        report['searched'].append(use)
    report['hits'] = sorted(found.values(), key=lambda item: Decimal(item['ts']), reverse=True)
    report['hit_count'] = len(report['hits'])
    # This helper intentionally cannot promise workspace-wide completeness, even without errors or caps.
    report['complete_for_top_level_target_window'] = (report['membership_complete'] and bool(targets) and len(targets) == len(report['searched']) and
                                                       all(c['history_complete'] for c in report['searched']))
    if fetch:
        finished_key = 'discovered_threads_complete' if thread else 'history_complete'
        report['complete_for_requested_target'] = (
            bool(report['searched']) and not report['capped'] and not report['unreachable'] and
            all(c[finished_key] for c in report['searched'])
        )
    return report


def bounded_int(lower, upper):
    def parse(value):
        n = int(value)
        if not lower <= n <= upper:
            raise argparse.ArgumentTypeError(f'must be between {lower} and {upper}')
        return n
    return parse


def verify_owner_request(config_path, request_id):
    if not config_path or not re.fullmatch(r'[a-fA-F0-9-]{36}', request_id):
        return False
    try:
        config = {}
        for line in config_path.read_text().splitlines():
            match = re.fullmatch(r'\s*(?:export\s+)?(OWNER_SLACK_USER_ID|SLACK_BOT_USER_ID)\s*=\s*(\S+)\s*', line)
            if match:
                config[match[1]] = match[2].strip("'\"")
        owner = config.get('OWNER_SLACK_USER_ID')
        if not owner or owner == config.get('SLACK_BOT_USER_ID'):
            return False
        db_uri = (config_path.resolve().parent / 'data' / 'nectic.db').as_uri() + '?mode=ro'
        with sqlite3.connect(db_uri, uri=True, timeout=1) as db:
            row = db.execute('SELECT requester, status FROM ping_requests WHERE request_id = ?', (request_id,)).fetchone()
        return row == (owner, 'open')
    except (OSError, UnicodeError, sqlite3.Error, ValueError):
        return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('term', nargs='?', help='literal case-insensitive substring; child processes are not invoked')
    parser.add_argument('--days', default=3, type=bounded_int(1, 14))
    parser.add_argument('--owner-request-id', help='existing authenticated Slack request; required to return message content')
    parser.add_argument('--fetch', action='store_true', help='fetch a known channel range or thread, without a search term')
    parser.add_argument('--oldest', help='inclusive Slack timestamp, fetch only')
    parser.add_argument('--latest', help='inclusive Slack timestamp, fetch only')
    parser.add_argument('--channel', help='limit to one confirmed bot membership by ID')
    parser.add_argument('--thread-ts', help='prioritize this known thread when --channel is given')
    parser.add_argument('--max-calls', default=32, type=bounded_int(2, 40))
    parser.add_argument('--channel-calls', default=5, type=bounded_int(1, 10))
    parser.add_argument('--thread-calls', default=2, type=bounded_int(1, 5))
    parser.add_argument('--max-seconds', default=20, type=bounded_int(3, 45))
    parser.add_argument('--env-file', type=Path, help='optional existing env file; it is read as data, not sourced')
    args = parser.parse_args()
    if args.fetch:
        if args.term is not None or not args.channel or (not args.thread_ts and not (args.oldest and args.latest)):
            parser.error('fetch requires channel and either thread-ts or both oldest and latest; no term')
    elif args.oldest is not None or args.latest is not None or not args.term or not args.term.strip() or len(args.term) > 200:
        parser.error('search requires a literal term of 1 to 200 characters')
    if any(value is not None and not re.fullmatch(r'\d{8,12}(?:\.\d{1,6})?', value) for value in (args.oldest, args.latest)):
        parser.error('oldest and latest must be Slack timestamps')
    if (args.oldest is None) != (args.latest is None):
        parser.error('oldest and latest must be supplied together')
    if args.oldest is not None and not Decimal(0) <= Decimal(args.latest) - Decimal(args.oldest) <= 14 * 86400:
        parser.error('fetch range must be ordered and at most 14 days')
    if args.thread_ts and (not args.channel or not re.fullmatch(r'\d{8,12}\.\d{1,6}', args.thread_ts)):
        parser.error('--thread-ts requires --channel and a Slack timestamp')
    if args.fetch or args.owner_request_id:
        if not verify_owner_request(args.env_file, args.owner_request_id or ''):
            print(json.dumps({'ok': False, 'error': 'open_owner_request_required'}))
            return
    token = os.environ.get('SLACK_BOT_TOKEN')
    if not token and args.env_file:
        try:
            for line in args.env_file.read_text().splitlines():
                match = re.fullmatch(r'\s*(?:export\s+)?SLACK_BOT_TOKEN\s*=\s*(\S+)\s*', line)
                if match:
                    token = match.group(1).strip('\'"')
        except (OSError, UnicodeError):
            parser.exit(2, 'Could not read bot token configuration.\n')
    if not token or not re.fullmatch(r'xoxb-[A-Za-z0-9-]+', token):
        parser.exit(2, 'No valid Slack bot token is configured.\n')
    now = int(time.time())
    report = search(slack_client(token), args.term or '', oldest=args.oldest or f'{now - args.days * 86400}.000000',
                    latest=args.latest or f'{now}.999999', channel=args.channel, thread=args.thread_ts,
                    max_calls=args.max_calls, channel_calls=args.channel_calls,
                    thread_calls=args.thread_calls, max_seconds=args.max_seconds, fetch=args.fetch,
                    include_content=bool(args.owner_request_id))
    print(json.dumps(report, ensure_ascii=True))


if __name__ == '__main__':
    main()
