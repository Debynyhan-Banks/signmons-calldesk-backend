import json
import unittest
from unittest.mock import patch

import application
import native as n
import review_lib as lib


class NativeReview(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.release = application.project()
        cls.proposed = n.project(cls.release)

    def test_exact_bytes_and_no_stale_pins(self):
        # Independent oracle: all differences must be digest substitutions alone.
        pairs = {lib.sha(lib.read(k)): lib.sha(v)
                 for k, v in {**self.release, **self.proposed}.items()}
        pairs[n.OLD] = n.NEW
        self.assertEqual(len(self.proposed), 9)
        total = 0
        for path, raw in self.proposed.items():
            expected = lib.read(path)
            for old, new in pairs.items():
                total += expected.count(old.encode())
                expected = expected.replace(old.encode(), new.encode())
                self.assertNotIn(old.encode(), raw)
            self.assertEqual(raw, expected, path)
        self.assertEqual(total, 50)

    def test_sdk_status_and_declarations_preserved(self):
        for path, field in ((n.HTTPS + 'source-manifest.json', 'sdkReview'),
                            (n.IQ, 'sdkFiles'), (n.SQ, 'sdkFiles')):
            self.assertEqual(json.loads(self.proposed[path])[field],
                             json.loads(lib.read(path))[field])
        self.assertEqual(json.loads(self.proposed[n.RUNTIME])['status'],
                         'LOCAL_IMPLEMENTATION_NO_OPERATION_APPROVED')

    def test_no_extraneous_missing_or_unbound_release_input(self):
        name = lib.SA1 + 'contract.py'
        for candidate in ({**self.release, n.TRANSPORT: b'extra'},
                          {k: v for k, v in self.release.items() if k != name},
                          {**self.release, name: lib.read(name)}):
            with self.assertRaisesRegex(ValueError, 'RELEASE_SET|RELEASE_LINKS'):
                n.project(candidate)

    def test_workspace_drift_then_clean_repeat(self):
        local = lib.local
        for target in (n.TRANSPORT, n.TESTS, n.SQ, n.VM, n.NATIVE + 'test_entry.py'):
            def changed(name):
                raw, mode = local(name)
                return (raw + b' ', mode) if name == target else (raw, mode)

            with self.subTest(target=target), patch.object(lib, 'local', changed):
                with self.assertRaisesRegex(ValueError, 'SOURCE_DRIFT'):
                    n.project(self.release)
        self.assertEqual(n.project(self.release), self.proposed)

    def test_reject_inconsistent_historical_links(self):
        for target, field, key in ((n.TESTS, None, 'runtimeManifestSha256'),
                                   (n.VM, 'dependencies', 'sq1ManifestSha256'),
                                   (n.RUNTIME, 'files', 'transports.mjs')):
            doc = json.loads(lib.read(target))
            mapping = doc if field is None else doc[field]
            mapping[key] = n.NEW

            def substituted(name):
                return lib.dump(doc) if name == target else lib.read(name)

            with self.subTest(target=target), patch.object(n, 'read', substituted):
                with self.assertRaisesRegex(ValueError, 'HISTORICAL_PIN'):
                    n.project(self.release)
