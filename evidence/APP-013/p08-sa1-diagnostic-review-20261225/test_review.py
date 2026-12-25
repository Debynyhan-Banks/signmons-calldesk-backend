"""Cross-check the stored review and prove its controls reject changes."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import review_lib as lib
import verify


class ReviewTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.proposal = verify.project()
        cls.copies = verify.records(cls.proposal)

    def test_replay_every_replacement_from_original_bytes(self):
        review = json.loads(self.copies['review.json'])
        rebuilt = {verify.INPUTS: self.copies['build-inputs.json']}
        edits = json.loads(self.copies['line-replacements.json'])
        for name, replacements in edits.items():
            original = lib.read(name)
            self.assertEqual(lib.sha(original), review['originalSha256'][name])
            lines = original.decode().splitlines()
            for edit in replacements:
                index = edit['line'] - 1
                self.assertEqual(lines[index], edit['before'])
                lines[index] = edit['after']
            rebuilt[name] = ('\n'.join(lines) + '\n').encode()
        self.assertEqual(rebuilt, self.proposal)
        self.assertEqual(set(review['candidateSha256']), set(rebuilt))
        self.assertNotIn(verify.BINDING, rebuilt)
        self.assertEqual(review['releaseBinding'], {'version': 1, 'status': 'DISABLED'})
        self.assertIsNone(review['decision'])
        self.assertIs(review['externalActionAuthorized'], False)
        self.assertEqual(review['approvedSpendUsd'], 0)

    def test_extra_missing_or_rebound_projection(self):
        for changes in ({**self.proposal, verify.BINDING: b'enabled'},
                        {**self.proposal, verify.INPUTS: lib.read(verify.INPUTS)}, {}):
            with self.assertRaisesRegex(ValueError, 'PROJECTION_DRIFT'):
                verify.records(changes)

    def test_substituted_review_does_not_pass_then_clean_repeat(self):
        for name, raw in self.copies.items():
            def substituted(path):
                if path == verify.PREFIX + name:
                    return raw + b' ', b'100644'
                return lib.local(path)
            with self.subTest(name=name), patch.object(verify, 'local', substituted), \
                    patch.object(verify, 'project', return_value=self.proposal):
                with self.assertRaisesRegex(ValueError, 'REVIEW_COPY_DRIFT'):
                    verify.verify()
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: verify.verify(), range(2)))
        self.assertEqual(results[0], results[1])

    def test_links_missing_files_and_noncanonical_paths(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            (root / 'file').write_bytes(b'fixture')
            (root / 'link').symlink_to('file')
            with patch.object(lib, 'ROOT', root):
                for path in ('link', 'absent', '../file', './file', str(root / 'file')):
                    with self.subTest(path=path), self.assertRaises((ValueError, OSError)):
                        lib.local(path)

    def test_local_runtime_matches_all_twenty_restoration_locks(self):
        # Requires this checkout's existing dependencies and build. No install or SDK reads.
        for path, expected in verify.runtime_locks().items():
            self.assertEqual(lib.sha(lib.local(path)[0]), expected, path)
