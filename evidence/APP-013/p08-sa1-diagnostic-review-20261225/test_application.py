"""Exercise detached archive projections with no release or provider imports."""
import ast
import json
import unittest
from unittest.mock import patch

import application as app
from review_lib import APP, SA1, SOURCE, read, sha


class ApplicationTests(unittest.TestCase):
    def test_only_reviewed_inputs_and_literals_change(self):
        result = app.project()
        self.assertEqual(set(result), {SA1 + n for n in (
            'artifact.py', 'contract.py', 'build-inputs.json', 'source-manifest.json')})
        source = result[SA1 + 'source-manifest.json']
        self.assertEqual(sha(source), '8790a9443fc0447523c45ebde91432f5c47c54a84b4764b3bcb5dbf0effa587b')
        manifest = json.loads(source)
        original = json.loads(read(SA1 + 'source-manifest.json'))
        self.assertEqual(manifest['reuse'], original['reuse'])
        for name, pin in manifest['files'].items():
            path = SA1 + name
            self.assertEqual(pin, sha(result[path] if path in result else read(path)))
        inventory = json.loads(result[SA1 + 'build-inputs.json'])
        self.assertEqual(inventory['sourceCommit'], SOURCE)
        self.assertEqual(inventory['archiveSha256'], app.ARCHIVE)
        self.assertEqual(len(inventory['files']), 417)
        self.assertEqual(inventory['files'][app.ADDED]['sha256'], sha(read(app.ADDED)))
        for name in ('artifact.py', 'contract.py'):
            raw = result[SA1 + name]
            ast.parse(raw)
            self.assertNotIn(app.ORIGINAL.encode(), raw)
            self.assertIn(SOURCE.encode(), raw)
        self.assertIn(b"len(m['files']) == 417", result[SA1 + 'artifact.py'])
        self.assertIn(b'count==417', result[SA1 + 'artifact.py'])

    def test_omission_substitution_link_and_duplicates_fail_closed(self):
        row = b'100644 blob ' + b'a' * 40 + b'\tDockerfile\0'
        for bad in (b'', row[:-1], row + row, row.replace(b'100644', b'120000'),
                    row.replace(b'Dockerfile', b'../Dockerfile')):
            with self.subTest(bad=bad), patch.object(app, 'git', return_value=bad), \
                    self.assertRaises(ValueError):
                app._tree(SOURCE, ['Dockerfile'], {'Dockerfile'})

    def test_blob_substitution_truncation_and_runtime_stage_mismatch(self):
        oid = 'c' * 40
        valid = read('Dockerfile')
        header = f'{oid} blob {len(valid)}\n'.encode()
        blocked = (header + valid[:-1], header.replace(b'c', b'd') + valid + b'\n',
                   header + valid + b'\nextra', header + valid.replace(b'runtime', b'otherxx') + b'\n')
        for bad in blocked:
            with patch.object(app, '_tree', return_value={'Dockerfile': oid}), \
                    patch.object(app, 'git', return_value=bad), self.assertRaises(ValueError):
                app._inventory(app.ORIGINAL, {'selection': ['Dockerfile'], 'files': {}})

    def test_release_reuse_and_application_tamper_then_clean_retry(self):
        for changed in (SA1 + 'release-binding.json',
                        APP + 'p08-key-correction-20261110/binding.py', app.ADDED):
            def altered(name):
                return read(name) + (b' ' if name == changed else b'')
            with self.subTest(changed=changed), patch.object(app, 'read', altered), \
                    self.assertRaisesRegex(ValueError, 'RELEASE_DEPENDENCY|APPLICATION_DRIFT'):
                app.project()
        self.assertEqual(sha(app.project()[SA1 + 'build-inputs.json']), app.INVENTORY)

    def test_missing_and_ambiguous_literal_rejected(self):
        for bad in (b'no count', b'count==416 count==416'):
            with self.assertRaisesRegex(ValueError, 'LITERAL_COUNT'):
                app._replace(bad, [('count==416', 'count==417')])
