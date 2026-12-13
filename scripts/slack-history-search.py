#!/usr/bin/env python3
"""A bounded, read-only literal search of chats this Slack bot belongs to."""
import argparse
from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation
import json
import os
from pathlib import Path
import re
import signal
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


def slack_client(token, *, max_response_bytes=8_000_000, max_seconds=None, api_root='https://slack.com/api/'):
    opener = urllib.request.build_opener(NoRedirect)
    deadline = time.monotonic() + max_seconds if max_seconds is not None else None

    def expired(*_):
        raise SlackFailure('deadline')

    def call(method, **params):
        url = api_root + method + '?' + urllib.parse.urlencode(params)
        request = urllib.request.Request(url, headers={'Authorization': f'Bearer {token}'})
        old_handler = None
        remaining = deadline - time.monotonic() if deadline is not None else None
        if remaining is not None:
            if remaining <= 0:
                raise SlackFailure('deadline')
            old_handler = signal.signal(signal.SIGALRM, expired)
            signal.setitimer(signal.ITIMER_REAL, remaining)
        try:
            with opener.open(request, timeout=min(5, remaining) if remaining is not None else 5) as response:
                content = response.read(max_response_bytes + 1)
                if len(content) > max_response_bytes:
                    raise SlackFailure('response_byte_cap')
                payload = json.loads(content)
        except urllib.error.HTTPError as error:
            raise SlackFailure('ratelimited' if error.code == 429 else f'http_{error.code}') from None
        except (OSError, ValueError):
            raise SlackFailure('transport_or_invalid_response') from None
        finally:
            if old_handler is not None:
                signal.setitimer(signal.ITIMER_REAL, 0)
                signal.signal(signal.SIGALRM, old_handler)
        if not isinstance(payload, dict) or payload.get('ok') is not True:
            code = payload.get('error', '') if isinstance(payload, dict) else ''
            raise SlackFailure(code if isinstance(code, str) and re.fullmatch(r'[a-z0-9_]{1,64}', code)
                               else 'invalid_response')
        return payload

    return call


def search(api, term, *, oldest, latest, channel=None, thread=None, max_calls=32,
           channel_calls=5, thread_calls=2, max_seconds=20, fetch=False, include_content=False, pins=False, history_cursor=None, top_level_only=False, bulk_terms=(), max_messages=2000, page_size=200):
    bulk = bool(bulk_terms)
    if (fetch or pins or history_cursor or top_level_only or bulk) and not (channel and include_content):
        raise ValueError('fetch requires a channel and content access')
    deadline = time.monotonic() + max_seconds
    report = {'window': {'oldest': oldest, 'latest': latest}, 'calls': 0, 'capped': False,
              'caps': [], 'searched': [], 'unreachable': [], 'membership_complete': False,
              'hits': [], 'hit_count': 0, 'complete': False,
              'coverage_limitations': ['Only memberships visible to this bot; non-member channels are outside this search.',
                                       'Replies under parents older than the window are not discovered automatically.']}
    needle = term.casefold()
    backlog = []
    bulk_size = 0
    bulk_keys = set()
    if bulk:
        report['coverage_limitations'] = ['One joined channel, top-level history only. No thread expansion or workspace-wide index.']

    if history_cursor or top_level_only:
        report['coverage_limitations'].append('History cursor covers top-level messages only. Use a known thread ID for replies.')
    if pins:
        report['coverage_limitations'] = ['Only messages pinned in the selected channel are returned; files and legacy file comments are excluded.']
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
        cursors = {params['cursor']} if params.get('cursor') else set()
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
            continuation = None
            if cursor:
                if cursor in cursors:
                    yield rows, True, None
                    raise SlackFailure('repeated_cursor')
                continuation = {'cursor': cursor, **({'latest': params['latest']} if 'latest' in params else {})}
            elif page.get('has_more') and method == 'conversations.history' and rows:
                next_latest = rows[-1].get('ts', '')
                try:
                    if low <= Decimal(next_latest) < Decimal(params['latest']):
                        continuation = {'latest': next_latest}
                except (InvalidOperation, TypeError):
                    pass
            yield rows, bool(cursor or page.get('has_more')), continuation
            if cursor:
                cursors.add(cursor)
                params['cursor'] = cursor
            elif continuation:
                params.pop('cursor', None)
                params['latest'] = continuation['latest']
            elif page.get('has_more'):
                raise SlackFailure('missing_or_invalid_continuation')
            else:
                return

    def match(messages, channel_id, source, parent=None):
        for message in messages:
            ts, text = message.get('ts'), message.get('text')
            if not isinstance(ts, str) or not isinstance(text, str):
                continue
            try:
                in_window = pins or low <= Decimal(ts) <= high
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
            if fetch or pins:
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
        for page, more, _ in paging('users.conversations', 'channels', 100,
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
    report['mode'] = 'bulk' if bulk else 'pins' if pins else 'fetch' if fetch else 'search'
    report['memberships_seen'] = len(members)
    report['target_channels'] = len(targets)
    if pins:
        if targets:
            try:
                response = call('pins.list', channel=channel)
                items = response.get('items')
                if not isinstance(items, list):
                    raise SlackFailure('invalid_response')
                report['searched'].append({'channel': channel, 'pins': len(items)})
                pinned_messages = [item['message'] for item in items if isinstance(item, dict) and
                                   item.get('type') == 'message' and isinstance(item.get('message'), dict)]
                if len(pinned_messages) > 100:
                    cap('pin_result_cap', channel=channel)
                match(pinned_messages[:100], channel, 'pin')
            except SearchStop as error:
                cap(str(error), channel=channel, phase='pins')
            except SlackFailure as error:
                reason = 'missing_scope' if str(error) == 'missing_scope' else str(error)
                unreachable(reason, channel=channel, phase='pins',
                            **({'required_scope': 'pins:read'} if reason == 'missing_scope' else {}))
        report['hits'] = sorted(found.values(), key=lambda item: Decimal(item['ts']), reverse=True)
        report['hit_count'] = len(report['hits'])
        report['complete_for_requested_target'] = bool(report['searched'] and not report['unreachable'] and not report['capped'])
        return report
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
        if history_cursor or top_level_only or bulk:
            phases = ('history',)
        elif fetch:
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
                params = {'channel': cid, **bounds, **({'ts': parent} if parent else {}),
                          **({'cursor': history_cursor} if history_cursor and not parent else {})}
                try:
                    for messages, more, continuation in paging('conversations.' + mode, 'messages', min(page_size, max_messages) if bulk else 15, **params):
                        remaining -= 1
                        use['thread_pages' if parent else 'history_pages'] += 1
                        bulk_clipped = False
                        if bulk:
                            accepted = []
                            for row in messages:
                                ts = row.get('ts')
                                if not isinstance(ts, str) or not re.fullmatch(r'\d+\.\d{6}', ts) or ts in bulk_keys:
                                    continue
                                if len(backlog) >= max_messages:
                                    bulk_clipped = True
                                    break
                                size = len(json.dumps(row, ensure_ascii=True))
                                if bulk_size + size > 8_000_000:
                                    bulk_clipped = True
                                    break
                                bulk_size += size
                                bulk_keys.add(ts)
                                backlog.append(row)
                                accepted.append(row)
                            messages = accepted
                            if bulk_clipped:
                                continuation = None  # a cursor would skip unread rows from this response
                        else:
                            match(messages, cid, 'thread' if parent else 'history', parent)
                        if not parent:
                            stamps = [m['ts'] for m in messages if isinstance(m.get('ts'), str) and re.fullmatch(r'\d+(?:\.\d+)?', m['ts'])]
                            if stamps:
                                prior = use.get('oldest_seen_ts')
                                use['oldest_seen_ts'] = min(stamps + ([prior] if prior else []), key=Decimal)
                            use['resume_history'] = ({'channel': cid, 'oldest': oldest, **continuation}
                                                     if continuation else None)
                            if bulk_clipped and use.get('oldest_seen_ts'):
                                use['resume_history'] = {'channel': cid, 'oldest': oldest, 'latest': use['oldest_seen_ts']}
                            for message in ([] if bulk else messages):
                                if message.get('reply_count', 0) and isinstance(message.get('ts'), str):
                                    threads.setdefault(message['ts'], None)
                        if bulk and (bulk_clipped or (more and len(backlog) >= max_messages)):
                            cap('bulk_message_or_byte_cap', **place)
                            finished = False
                            break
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
                    if str(error) in {'response_byte_cap', 'deadline'}:
                        cap(str(error), phase=mode, **place)
                    else:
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
    if bulk:
        keywords = [item.casefold() for item in bulk_terms]
        matches = []
        for row in backlog:
            ts, text = row.get('ts'), row.get('text')
            if not isinstance(text, str) or not low <= Decimal(ts) <= high:
                continue
            folded = text.casefold()
            matched = [term for term, key in zip(bulk_terms, keywords) if key in folded]
            if not matched:
                continue
            matches.append({'channel': channel, 'ts': ts, 'text': text[:4000], 'text_truncated': len(text) > 4000,
                            'user_id': row.get('user'), 'bot_id': row.get('bot_id'), 'matched_terms': matched})
        matches.sort(key=lambda item: Decimal(item['ts']), reverse=True)
        report['messages_buffered'] = len(backlog)
        report['matches_in_buffer'] = len(matches)
        if len(matches) > 50:
            cap('match_output_cap', channel=channel)
        matches = matches[:50]
        for item in matches:
            item['permalink'] = None
            try:
                response = call('chat.getPermalink', channel=channel, message_ts=item['ts'])
                url = urllib.parse.urlsplit(response.get('permalink', ''))
                if url.scheme != 'https' or not ((url.hostname or '').endswith('.slack.com') or (url.hostname or '').endswith('.slack-gov.com')):
                    raise SlackFailure('invalid_permalink')
                item['permalink'] = url.geturl()
            except (SlackFailure, SearchStop, ValueError) as error:
                item['permalink_unavailable'] = str(error)
                if str(error) in {'deadline', 'global_call_cap'}:
                    if not any(flag['reason'] == 'permalink_budget' for flag in report['caps']):
                        cap('permalink_budget', channel=channel)
        report['hits'] = matches
        report['hit_count'] = len(matches)
        report['coverage'] = {'requested': report['window'], 'oldest_seen_ts': min(bulk_keys, key=Decimal, default=None),
                              'newest_seen_ts': max(bulk_keys, key=Decimal, default=None),
                              'exhausted_history': bool(report['searched'] and report['searched'][0]['history_complete']),
                              'resume_history': report['searched'][0].get('resume_history') if report['searched'] else None}
    report['resumed'] = bool(history_cursor)
    # This helper intentionally cannot promise workspace-wide completeness, even without errors or caps.
    report['complete_for_top_level_target_window'] = (not history_cursor and report['membership_complete'] and bool(targets) and len(targets) == len(report['searched']) and
                                                       all(c['history_complete'] for c in report['searched']))
    if fetch:
        finished_key = 'discovered_threads_complete' if thread else 'history_complete'
        report['complete_for_requested_target'] = (
            bool(report['searched']) and not history_cursor and not report['capped'] and not report['unreachable'] and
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
    parser.add_argument('--bulk', action='store_true', help='buffer large history pages, then filter in memory')
    parser.add_argument('--bulk-term', action='append', default=[], help='additional literal OR term')
    parser.add_argument('--max-messages', default=2000, type=bounded_int(1, 5000))
    parser.add_argument('--page-size', default=200, type=bounded_int(15, 200))
    parser.add_argument('--pins', action='store_true', help='read message pins in a verified bot membership')
    parser.add_argument('--history-cursor', help='resume exactly from the prior history cursor')
    parser.add_argument('--top-level-only', action='store_true', help='search only top-level history')
    parser.add_argument('--fetch', action='store_true', help='fetch a known channel range or thread, without a search term')
    parser.add_argument('--oldest', help='inclusive Slack timestamp or YYYY-MM-DD UTC, owner only')
    parser.add_argument('--latest', help='inclusive Slack timestamp or YYYY-MM-DD UTC, owner only')
    parser.add_argument('--channel', help='limit to one confirmed bot membership by ID')
    parser.add_argument('--thread-ts', help='prioritize this known thread when --channel is given')
    parser.add_argument('--max-calls', default=32, type=bounded_int(2, 40))
    parser.add_argument('--channel-calls', default=5, type=bounded_int(1, 30))
    parser.add_argument('--thread-calls', default=2, type=bounded_int(1, 5))
    parser.add_argument('--max-seconds', default=20, type=bounded_int(3, 45))
    parser.add_argument('--env-file', type=Path, help='optional existing env file; it is read as data, not sourced')
    args = parser.parse_args()
    if args.bulk and (args.pins or args.fetch or not args.channel or not args.oldest or not args.latest or args.thread_ts or
                      len(args.bulk_term) > 7 or any(not t.strip() or len(t) > 200 for t in args.bulk_term)):
        parser.error('bulk requires one channel, explicit bounds and up to eight nonempty terms; no thread')
    if args.bulk_term and not args.bulk:
        parser.error('additional terms require bulk mode')
    if args.pins:
        if args.fetch or args.term is not None or not args.channel or args.oldest or args.latest or args.thread_ts or args.history_cursor or args.top_level_only:
            parser.error('pins requires only a channel and an owner request')
    elif args.fetch:
        if args.term is not None or not args.channel or (not args.thread_ts and not (args.oldest and args.latest)):
            parser.error('fetch requires channel and either thread-ts or both oldest and latest; no term')
    elif not args.term or not args.term.strip() or len(args.term) > 200:
        parser.error('search requires a literal term of 1 to 200 characters')
    if args.channel and not re.fullmatch(r'[A-Z0-9]{2,64}', args.channel):
        parser.error('invalid channel id')
    def timestamp(value, end):
        if value is None or re.fullmatch(r'\d{8,12}(?:\.\d{1,6})?', value):
            return value
        try:
            if not re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
                raise ValueError
            seconds = int(datetime.combine(date.fromisoformat(value), datetime.min.time(), timezone.utc).timestamp())
            return f'{seconds + 86399}.999999' if end else f'{seconds}.000000'
        except (ValueError, OverflowError):
            parser.error('dates must be YYYY-MM-DD UTC or Slack timestamps')
    args.oldest, args.latest = timestamp(args.oldest, False), timestamp(args.latest, True)
    if (args.oldest is None) != (args.latest is None):
        parser.error('oldest and latest must be supplied together')
    if args.oldest is not None and not Decimal(0) <= Decimal(args.latest) - Decimal(args.oldest) <= 366 * 86400:
        parser.error('range must be ordered and at most 366 days')
    if args.thread_ts and (not args.channel or not re.fullmatch(r'\d{8,12}\.\d{1,6}', args.thread_ts)):
        parser.error('--thread-ts requires --channel and a Slack timestamp')
    if args.history_cursor and (not args.channel or not args.oldest or args.thread_ts or len(args.history_cursor) > 2048 or not re.fullmatch(r'[A-Za-z0-9_+/=.-]+', args.history_cursor)):
        parser.error('history cursor requires the same channel and explicit bounds, without a thread')
    if args.top_level_only and (not args.channel or args.thread_ts):
        parser.error('top-level-only requires one channel, without a thread')
    if args.fetch or args.pins or args.oldest or args.history_cursor or args.top_level_only or args.bulk or args.owner_request_id:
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
    report = search(slack_client(token, max_seconds=args.max_seconds if args.bulk else None), args.term or '', oldest=args.oldest or f'{now - args.days * 86400}.000000',
                    latest=args.latest or f'{now}.999999', channel=args.channel, thread=args.thread_ts,
                    max_calls=args.max_calls, channel_calls=args.channel_calls,
                    thread_calls=args.thread_calls, max_seconds=args.max_seconds, fetch=args.fetch,
                    include_content=bool(args.owner_request_id), pins=args.pins,
                    history_cursor=args.history_cursor, top_level_only=args.top_level_only,
                    bulk_terms=(args.term, *args.bulk_term) if args.bulk else (),
                    max_messages=args.max_messages, page_size=args.page_size)
    print(json.dumps(report, ensure_ascii=True))


if __name__ == '__main__':
    main()
