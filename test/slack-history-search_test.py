import importlib.util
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

        report = searcher.search(api, 'needle', oldest='10', latest='24')
        self.assertEqual(report['hit_count'], 3)
        self.assertEqual([r['ts'] for r in report['hits']], ['23.2', '22.1', '19.1'])
        self.assertEqual(report['hits'][0]['thread_ts'], '22.1')
        self.assertNotIn('text', report['hits'][0])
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

        report = searcher.search(api, 'hello', oldest='10', latest='24', channel='C2', thread='1.0')
        self.assertEqual(methods, ['users.conversations', 'conversations.replies', 'conversations.history'])
        self.assertEqual(report['hits'], [{'channel': 'C2', 'ts': '11.0', 'source': 'thread', 'thread_ts': '1.0'}])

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


if __name__ == '__main__':
    unittest.main()
