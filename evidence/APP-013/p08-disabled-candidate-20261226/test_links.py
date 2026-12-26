"""Exercise the detached dependency checker against disposable input mutations."""
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
sys.path.insert(0,str(HERE.parent/'p08-polling-review-20261226'))
import links
import poll_projection as poll


class LinkTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.changes,_ = poll.project(poll.verify.project())

    def test_complete_overlay(self):
        with patch.object(links,'read',wraps=links.read) as reader:
            counts = links.verify(self.changes)
        self.assertEqual(counts,dict(manifests=10,sa1Links=24,nativeLinks=389,totalLinks=413,
                                     candidateLinks=53,unchangedLinks=360,unchangedFiles=104))
        fixed = links.unchanged(self.changes)
        self.assertEqual(tuple(call.args[0] for call in reader.call_args_list),fixed)
        self.assertEqual(tuple(sorted(set(fixed))),fixed)
        self.assertTrue(set(fixed).isdisjoint(self.changes))
        self.assertTrue(all(k.startswith(links.APP) for k in fixed))
        self.assertIn(links.SA1+'release-binding.json',fixed)
        self.assertIn(links.native.TRANSPORT,fixed)

    def test_invalid_inputs_rejected_before_lookup(self):
        missing = self.changes.copy()
        raw = missing.pop(poll.BUILD)
        for changes in (missing,missing|{'../build.py':raw},missing|{poll.BUILD:bytearray(raw)},
                        self.changes|{links.native.VM:b'{}'},self.changes|{poll.BUILD:raw+b' '}):
            with self.subTest(count=len(changes)),patch.object(links,'read',side_effect=AssertionError), \
                    self.assertRaisesRegex(ValueError,'INVENTORY|OVERLAY_TYPE|PROJECTION'):
                links.verify(changes)

    def test_unchanged_source_drift(self):
        original = links.read
        for target in (links.native.TRANSPORT,links.SA1+'release-binding.json',
                       links.APP+'p08-restoration-local-20261028/source/restore.py'):
            def changed(path):
                return original(path)+(b' ' if path==target else b'')
            with self.subTest(target=target),patch.object(links,'read',changed), \
                    self.assertRaisesRegex(ValueError,'SOURCE_LINK'):
                links.unchanged(self.changes)

    def test_missing_manifest_link(self):
        original = links.native._edges
        def incomplete(path,doc):
            for mapping,key,target in original(path,doc):
                if path!=links.native.TESTS or target!=links.native.RUNTIME:
                    yield mapping,key,target
        with patch.object(links.native,'_edges',incomplete),self.assertRaisesRegex(ValueError,'LINK_COUNT'):
            links.verify(self.changes)

    def test_changed_base_commit_tree(self):
        with patch.object(links,'git',side_effect=[b'old',b'new']), \
                self.assertRaisesRegex(ValueError,'UNCHANGED_TREE'):
            links.verify(self.changes)


if __name__=='__main__':
    unittest.main()
