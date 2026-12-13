import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

WRAPPER = Path(__file__).resolve().parents[1] / 'scripts' / 'search.sh'


class WrapperTest(unittest.TestCase):
    def test_term_stays_a_single_literal_argument(self):
        with TemporaryDirectory() as folder:
            fake = Path(folder) / 'python3'
            fake.write_text(f'#!{Path(sys.executable).resolve()}\nimport json, sys\nprint(json.dumps(sys.argv[1:]))\n')
            fake.chmod(0o755)
            env = {**os.environ, 'PATH': folder + ':' + os.environ['PATH']}
            term = "--looks-like-flag; $(do-not-expand) ' \nnext line"
            out = subprocess.check_output([WRAPPER, term, 'C123', '7'], env=env, text=True)
            self.assertEqual(json.loads(out)[-6:], ['--days', '7', '--channel', 'C123', '--', term])

    def test_validation_errors_are_json(self):
        for args in ((), ('',), ('term', 'wrong id'), ('term', '', '15')):
            result = subprocess.run([WRAPPER, *args], check=False, capture_output=True, text=True)
            self.assertEqual(result.returncode, 2)
            self.assertFalse(json.loads(result.stdout)['ok'])


if __name__ == '__main__':
    unittest.main()
