"""Offline checks. Only temporary copies are changed."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parent))
import candidate


class CandidateTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.files = candidate.load()
        cls.pins = json.loads(candidate.RECORD.read_bytes())['candidateSha256']

    def test_actual_inventory(self):
        self.assertEqual(len(self.files), 14)
        self.assertEqual({name: hashlib.sha256(data).hexdigest()
                          for name, data in self.files.items()}, self.pins)

    def test_altered_projection(self):
        with patch.object(candidate, 'rebuild', return_value=(dict.fromkeys(self.files, b''), self.pins)):
            with self.assertRaisesRegex(ValueError, 'PROJECTION'):
                candidate.load()

    def test_record_and_binding(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp).resolve()/'changed'
            for name in ('RECORD', 'BINDING'):
                with self.subTest(name=name), patch.object(candidate, name, path):
                    path.write_bytes(b'{"status":"ENABLED"}')
                    with self.assertRaisesRegex(ValueError, 'PIN'):
                        candidate.load()

    def test_tree(self):
        def linked(path, target):
            path.rename(target)
            path.symlink_to(target)

        with tempfile.TemporaryDirectory() as tmp, patch.object(candidate, 'rebuild',
                return_value=(self.files, self.pins)):
            base = Path(tmp).resolve()
            for case, mutate in {
                'missing': lambda f: f.unlink(),
                'extra': lambda f: (f.parent/'.hidden').touch(),
                'empty_dir': lambda f: (f.parent/'extra').mkdir(),
                'tamper': lambda f: f.write_bytes(f.read_bytes()+b' '),
                'executable': lambda f: f.chmod(0o755),
                'writable_dir': lambda f: f.parent.chmod(0o777),
                'hardlink': lambda f: os.link(f, base/'hardlink-file'),
                'symlink': lambda f: linked(f, base/'target'),
                'dir_symlink': lambda f: linked(f.parent, base/'subtree'),
                'root_symlink': lambda f: linked(base/'root_symlink', base/'other'),
                'fifo': lambda f: (f.unlink(), os.mkfifo(f)),
            }.items():
                root = shutil.copytree(candidate.TREE, base/case)
                with self.subTest(case=case), patch.object(candidate, 'TREE', root):
                    self.assertEqual(candidate.load(), self.files)
                    mutate(root/next(iter(self.pins)))
                    with self.assertRaises(ValueError):
                        candidate.load()


if __name__ == '__main__':
    unittest.main()
