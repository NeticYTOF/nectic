#!/usr/bin/env python3
"""A bounded, read-only literal search of chats this Slack bot belongs to."""
import argparse
from decimal import Decimal, InvalidOperation
import json
import os
from pathlib import Path
import re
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


def slack_client(token):
    opener = urllib.request.build_opener(NoRedirect)

    def call(method, **params):
        url = 'https://slack.com/api/' + method + '?' + urllib.parse.urlencode(params)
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
           channel_calls=5, thread_calls=2, max_seconds=20):
    deadline = time.monotonic() + max_seconds
    report = {'window': {'oldest': oldest, 'latest': latest}, 'calls': 0, 'capped': False,
              'caps': [], 'searched': [], 'unreachable': [], 'membership_complete': False,
              'hits': [], 'hit_count': 0, 'complete': False,
              'coverage_limitations': ['Only memberships visible to this bot; non-member channels are outside this search.',
                                       'Replies under parents older than the window are not discovered automatically.']}
    needle = term.casefold()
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
            if in_window and needle in text.casefold():
                found.setdefault((channel_id, ts), {'channel': channel_id, 'ts': ts, 'source': source,
                                                    **({'thread_ts': parent} if parent else {})})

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
        if thread:
            use['discovered_threads_complete'] = False
            if set(threads) - {thread}:
                report['coverage_limitations'].append('Explicit-thread mode did not search other discovered threads.')
        report['searched'].append(use)
    report['hits'] = sorted(found.values(), key=lambda item: Decimal(item['ts']), reverse=True)
    report['hit_count'] = len(report['hits'])
    # This helper intentionally cannot promise workspace-wide completeness, even without errors or caps.
    report['complete_for_top_level_target_window'] = (report['membership_complete'] and bool(targets) and
                                                       all(c['history_complete'] for c in report['searched']))
    return report


def bounded_int(lower, upper):
    def parse(value):
        n = int(value)
        if not lower <= n <= upper:
            raise argparse.ArgumentTypeError(f'must be between {lower} and {upper}')
        return n
    return parse


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('term', help='literal case-insensitive substring; child processes are not invoked')
    parser.add_argument('--days', default=3, type=bounded_int(1, 14))
    parser.add_argument('--channel', help='limit to one confirmed bot membership by ID')
    parser.add_argument('--thread-ts', help='prioritize this known thread when --channel is given')
    parser.add_argument('--max-calls', default=32, type=bounded_int(2, 40))
    parser.add_argument('--channel-calls', default=5, type=bounded_int(1, 10))
    parser.add_argument('--thread-calls', default=2, type=bounded_int(1, 5))
    parser.add_argument('--max-seconds', default=20, type=bounded_int(3, 45))
    parser.add_argument('--env-file', type=Path, help='optional existing env file; it is read as data, not sourced')
    args = parser.parse_args()
    if not args.term.strip() or len(args.term) > 200:
        parser.error('term must be 1 to 200 characters')
    if args.thread_ts and (not args.channel or not re.fullmatch(r'\d{8,12}\.\d{1,6}', args.thread_ts)):
        parser.error('--thread-ts requires --channel and a Slack timestamp')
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
    report = search(slack_client(token), args.term, oldest=f'{now - args.days * 86400}.000000',
                    latest=f'{now}.999999', channel=args.channel, thread=args.thread_ts,
                    max_calls=args.max_calls, channel_calls=args.channel_calls,
                    thread_calls=args.thread_calls, max_seconds=args.max_seconds)
    print(json.dumps(report, ensure_ascii=True))


if __name__ == '__main__':
    main()
