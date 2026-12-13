import importlib.util
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import sqlite3
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.parse import parse_qs, urlsplit
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('slack_history_search', Path(__file__).resolve().parents[1] / 'scripts' / 'slack-history-search.py')
searcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(searcher)


class SearchTest(unittest.TestCase):
    def test_paginated_membership_history_and_replies(self):
        calls = []

        def api(method, **params):
            calls.append((method, params))
            cursor = params.get('cursor')
            if method == 'users.conversations':
                return {'channels': [] if not cursor else [{'id': 'C1'}], 'response_metadata': {'next_cursor': 'member-2' if not cursor else ''}}
            if method == 'conversations.history':
                if not cursor:
                    return {'messages': [{'ts': '23.1', 'text': 'not it'}, {'ts': '22.1', 'text': 'needle', 'reply_count': 1}],
                            'response_metadata': {'next_cursor': 'history-2'}}
                return {'messages': [{'ts': '19.1', 'text': 'needle'}, {'ts': '0.1', 'text': 'needle'}]}
            return {'messages': [{'ts': '22.1', 'text': 'needle'}, {'ts': '23.2', 'text': 'NeEdLe'}]}

        report = searcher.search(api, 'needle', oldest='10', latest='24', include_content=True)
        self.assertEqual(report['hit_count'], 3)
        self.assertEqual([r['ts'] for r in report['hits']], ['23.2', '22.1', '19.1'])
        self.assertEqual(report['hits'][0]['thread_ts'], '22.1')
        self.assertNotIn('text', report['hits'][0])
        self.assertEqual(report['hits'][0]['excerpt'], 'NeEdLe')
        self.assertTrue(report['membership_complete'])
        self.assertTrue(report['complete_for_top_level_target_window'])
        self.assertFalse(report['complete'])
        self.assertFalse(report['capped'])
        self.assertEqual(len(calls), 5)
        self.assertNotIn('needle', str(calls))

    def test_target_prioritizes_thread_even_if_parent_older_than_window(self):
        methods = []

        def api(method, **params):
            methods.append(method)
            if method == 'users.conversations':
                return {'channels': [{'id': 'C1'}, {'id': 'C2'}]}
            self.assertEqual(params['channel'], 'C2')
            self.assertEqual(params['oldest'], '10')
            self.assertEqual(params['latest'], '24')
            if method == 'conversations.replies':
                self.assertEqual(params['ts'], '1.0')
                return {'messages': [{'ts': '11.0', 'text': 'hello'}]}
            return {'messages': []}

        report = searcher.search(api, 'hello', oldest='10', latest='24', channel='C2', thread='1.0', include_content=True)
        self.assertEqual(methods, ['users.conversations', 'conversations.replies', 'conversations.history'])
        self.assertEqual(report['hits'], [{'channel': 'C2', 'ts': '11.0', 'source': 'thread', 'thread_ts': '1.0', 'excerpt': 'hello', 'excerpt_truncated': False}])

    def test_caps_and_rate_limit_are_not_empty_results(self):
        def api(method, **params):
            if method == 'users.conversations':
                return {'channels': [{'id': 'C1'}, {'id': 'C2'}, {'id': 'C3'}]}
            if params['channel'] == 'C1':
                return {'messages': [{'ts': '20.0', 'text': 'needle'}], 'has_more': True}
            raise searcher.SlackFailure('ratelimited')

        report = searcher.search(api, 'needle', oldest='10', latest='24', channel_calls=1)
        self.assertEqual(report['hit_count'], 1)
        self.assertEqual(report['calls'], 3)
        self.assertTrue(report['capped'])
        self.assertEqual(report['caps'][0]['reason'], 'per_channel_call_cap')
        self.assertEqual(report['unreachable'][-1], {'reason': 'ratelimited', 'channel': 'C3', 'phase': 'unsearched'})
        self.assertFalse(report['complete_for_top_level_target_window'])

    def test_nonmember_and_incomplete_membership_are_distinguished(self):
        def api(method, **params):
            return {'channels': [], 'response_metadata': {'next_cursor': 'm'}}

        report = searcher.search(api, 'x', oldest='10', latest='24', channel='C_UNKNOWN', max_calls=1)
        self.assertEqual(report['unreachable'][0]['reason'], 'membership_not_verified')
        self.assertTrue(report['capped'])
        report = searcher.search(lambda *a, **kw: {'channels': []}, 'x', oldest='10', latest='24', channel='C_UNKNOWN')
        self.assertEqual(report['unreachable'][0]['reason'], 'not_in_bot_memberships')
        self.assertFalse(report['capped'])

    def test_history_has_more_without_cursor_paginates_by_latest(self):
        def api(method, **params):
            if method == 'users.conversations':
                return {'channels': [{'id': 'C1'}]}
            if params['latest'] == '24':
                return {'messages': [{'ts': '21.0', 'text': 'needle'}], 'has_more': True}
            self.assertEqual(params['latest'], '21.0')
            return {'messages': [{'ts': '21.0', 'text': 'needle'}, {'ts': '20.0', 'text': 'needle'}]}

        report = searcher.search(api, 'needle', oldest='10', latest='24')
        self.assertEqual(report['hit_count'], 2)
        self.assertTrue(report['complete_for_top_level_target_window'])

    def test_loopback_search_excerpt_and_direct_expansion(self):
        calls = []

        class SlackDouble(BaseHTTPRequestHandler):
            def do_GET(self):
                url = urlsplit(self.path)
                args = parse_qs(url.query)
                calls.append((url.path, args))
                data = {'ok': True}
                if self.headers.get('Authorization') != 'Bearer local-test':
                    data = {'ok': False, 'error': 'invalid_auth'}
                elif url.path.endswith('/users.conversations'):
                    data['channels'] = [{'id': 'C1'}]
                elif url.path.endswith('/conversations.history'):
                    data['messages'] = [{'ts': '19.5', 'text': 'Needle was in the plan', 'user': 'U1'}]
                elif url.path.endswith('/conversations.replies'):
                    if 'cursor' in args:
                        data['messages'] = [{'ts': '22.0', 'text': 'reply two'}]
                    else:
                        data['messages'] = [{'ts': '20.0', 'text': 'reply one'}]
                        data['response_metadata'] = {'next_cursor': 'next'}
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps(data).encode())

            def log_message(self, *_):
                pass

        with ThreadingHTTPServer(('127.0.0.1', 0), SlackDouble) as server:
            worker = Thread(target=server.serve_forever, daemon=True)
            worker.start()
            try:
                api = searcher.slack_client('local-test', api_root=f'http://127.0.0.1:{server.server_port}/api/')
                hidden = searcher.search(api, 'needle', channel='C1', oldest='10', latest='24')
                self.assertNotIn('excerpt', hidden['hits'][0])
                shown = searcher.search(api, 'needle', channel='C1', oldest='10', latest='24', include_content=True)
                self.assertEqual(shown['hits'][0]['excerpt'], 'Needle was in the plan')
                self.assertEqual(shown['hits'][0]['user_id'], 'U1')
                target = searcher.search(api, '', channel='C1', oldest='19.5', latest='19.5', fetch=True, include_content=True)
                self.assertEqual(target['hits'][0]['text'], 'Needle was in the plan')
                self.assertTrue(target['complete_for_requested_target'])
                first_call = len(calls)
                thread = searcher.search(api, '', channel='C1', thread='10.1', oldest='10', latest='24', fetch=True, include_content=True)
                self.assertEqual([r['text'] for r in thread['hits']], ['reply two', 'reply one'])
                self.assertTrue(thread['complete_for_requested_target'])
                self.assertFalse(thread['complete'])
                self.assertEqual([m for m, _ in calls[first_call:]],
                                 ['/api/users.conversations', '/api/conversations.replies', '/api/conversations.replies'])
                capped = searcher.search(api, '', channel='C1', thread='10.1', oldest='10', latest='24', fetch=True,
                                         include_content=True, thread_calls=1)
                self.assertTrue(capped['capped'])
                self.assertFalse(capped['complete_for_requested_target'])
                self.assertNotIn('needle', str(calls))
            finally:
                server.shutdown()
                worker.join()

    def test_owner_request_uses_live_sqlite_requester_and_open_status(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'data').mkdir()
            cfg = root / '.env'
            cfg.write_text('OWNER_SLACK_USER_ID=U_OWNER\nSLACK_BOT_USER_ID=U_BOT\n')
            one = '00000000-0000-0000-0000-000000000001'
            two = '00000000-0000-0000-0000-000000000002'
            three = '00000000-0000-0000-0000-000000000003'
            with sqlite3.connect(root / 'data' / 'nectic.db') as db:
                db.execute('CREATE TABLE ping_requests (request_id TEXT, requester TEXT, status TEXT)')
                db.executemany('INSERT INTO ping_requests VALUES (?,?,?)',
                               [(one, 'U_OWNER', 'open'), (two, 'U_OTHER', 'open'), (three, 'U_OWNER', 'delivered')])
            self.assertTrue(searcher.verify_owner_request(cfg, one))
            self.assertFalse(searcher.verify_owner_request(cfg, two))
            self.assertFalse(searcher.verify_owner_request(cfg, three))
            self.assertFalse(searcher.verify_owner_request(cfg, "' OR 1=1"))

    def test_loopback_pins_and_history_resume_keep_scope_and_bounds(self):
        calls = []
        pins_allowed = True

        class SlackDouble(BaseHTTPRequestHandler):
            def do_GET(self):
                url = urlsplit(self.path)
                args = parse_qs(url.query)
                calls.append((url.path, args))
                if url.path.endswith('/users.conversations'):
                    data = {'ok': True, 'channels': [{'id': 'C1'}]}
                elif url.path.endswith('/pins.list'):
                    data = {'ok': True, 'items': [{'type': 'file'}, {'type': 'message', 'message': {
                        'text': 'welcome pin', 'ts': '2.0'}}]} if pins_allowed else {'ok': False, 'error': 'missing_scope'}
                elif 'cursor' in args:
                    data = {'ok': True, 'messages': [{'text': 'needle', 'ts': '20.0'}]}
                else:
                    data = {'ok': True, 'messages': [{'text': 'needle in a plan', 'ts': '22.0'}],
                            'response_metadata': {'next_cursor': 'next='}}
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps(data).encode())

            def log_message(self, *_):
                pass

        with ThreadingHTTPServer(('127.0.0.1', 0), SlackDouble) as server:
            worker = Thread(target=server.serve_forever, daemon=True)
            worker.start()
            try:
                api = searcher.slack_client('local-test', api_root=f'http://127.0.0.1:{server.server_port}/api/')
                base = {'channel': 'C1', 'oldest': '10', 'latest': '24', 'include_content': True}
                pinned = searcher.search(api, '', pins=True, **base)
                self.assertEqual([row['text'] for row in pinned['hits']], ['welcome pin'])
                pins_allowed = False
                self.assertEqual(searcher.search(api, '', pins=True, **base)['unreachable'][0]['required_scope'], 'pins:read')
                first = searcher.search(api, 'needle', top_level_only=True, channel_calls=1, **base)
                self.assertTrue(first['capped'])
                self.assertEqual(first['searched'][0]['oldest_seen_ts'], '22.0')
                resume = first['searched'][0]['resume_history']
                self.assertEqual(resume, {'channel': 'C1', 'oldest': '10', 'latest': '24', 'cursor': 'next='})
                second = searcher.search(api, 'needle', history_cursor=resume['cursor'], **base)
                self.assertTrue(second['resumed'])
                self.assertFalse(second['complete_for_top_level_target_window'])
                self.assertEqual(second['hits'][0]['ts'], '20.0')
                self.assertEqual(calls[-1][1]['oldest'], ['10'])
                self.assertEqual(calls[-1][1]['latest'], ['24'])
                self.assertEqual(calls[-1][1]['cursor'], ['next='])
                self.assertNotIn('needle', str(calls))
            finally:
                server.shutdown()
                worker.join()

    def test_loopback_bulk_batches_match_only_after_fetch_and_obeys_cap(self):
        calls = []

        class SlackDouble(BaseHTTPRequestHandler):
            def do_GET(self):
                url = urlsplit(self.path)
                args = parse_qs(url.query)
                calls.append((url.path, args))
                if url.path.endswith('/users.conversations'):
                    data = {'ok': True, 'channels': [{'id': 'C1'}]}
                elif url.path.endswith('/chat.getPermalink'):
                    data = {'ok': True, 'permalink': 'https://fixture.slack.com/archives/C1/p20000000'}
                elif 'cursor' in args:
                    data = {'ok': True, 'messages': [{'ts': '20.000000', 'user': 'U1', 'text': 'Zine launch'},
                                                     {'ts': '19.000000', 'user': 'U2', 'text': 'welcome message'}],
                            'response_metadata': {'next_cursor': 'last'}}
                else:
                    data = {'ok': True, 'messages': [{'ts': '22.000000', 'text': 'irrelevant'}],
                            'response_metadata': {'next_cursor': 'next'}}
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps(data).encode())

            def log_message(self, *_):
                pass

        with ThreadingHTTPServer(('127.0.0.1', 0), SlackDouble) as server:
            worker = Thread(target=server.serve_forever, daemon=True)
            worker.start()
            try:
                api = searcher.slack_client('local-test', api_root=f'http://127.0.0.1:{server.server_port}/api/')
                report = searcher.search(api, '', channel='C1', oldest='10', latest='24', include_content=True,
                                         bulk_terms=('zine', 'welcome'), max_messages=2)
                self.assertEqual(report['messages_buffered'], 2)
                self.assertTrue(report['capped'])
                self.assertFalse(report['coverage']['exhausted_history'])
                self.assertEqual(report['coverage']['resume_history']['latest'], '20.000000')
                self.assertNotIn('cursor', report['coverage']['resume_history'])
                self.assertEqual([row['text'] for row in report['hits']], ['Zine launch'])
                self.assertEqual(report['hits'][0]['user_id'], 'U1')
                self.assertEqual(report['hits'][0]['permalink'], 'https://fixture.slack.com/archives/C1/p20000000')
                self.assertEqual([method for method, _ in calls], ['/api/users.conversations',
                    '/api/conversations.history', '/api/conversations.history', '/api/chat.getPermalink'])
                self.assertNotIn('zine', str(calls))
                self.assertNotIn('welcome', str(calls))
                self.assertEqual(calls[1][1]['limit'], ['2'])
            finally:
                server.shutdown()
                worker.join()


if __name__ == '__main__':
    unittest.main()
