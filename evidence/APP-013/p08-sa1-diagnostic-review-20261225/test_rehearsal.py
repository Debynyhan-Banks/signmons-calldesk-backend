"""Exercise the original source and release checks with detached inputs in a private mirror."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import native
from review_lib import APP, SA1, git, read
import verify

# These tests use injected fixtures. Disallow network and everything except the
# two local Git object reads in the original artifact.reconstruct implementation.
CHECKS = """
import sys, unittest
def audit(event, args):
    if event == 'subprocess.Popen':
        binary, argv = args[:2]
        if binary == '/usr/bin/git' and argv[1] in ('ls-tree', 'cat-file'):
            return
        raise RuntimeError('NONLOCAL_COMMAND')
    if event.startswith('socket.') or event in ('os.system', 'os.exec', 'os.posix_spawn'):
        raise RuntimeError('NONLOCAL_ACTION')
sys.addaudithook(audit)
sys.path[:0] = sys.argv[1:]
import contract, composed_qualification
contract.verify_local()
composed_qualification.verify_local_manifest()
composed_qualification.verify_locked_sources()
cases = ['test_release.ContractTests'] + ['test_release.BuildTests.' + name for name in (
    'test_archive_exact_and_repeatable',
    'test_archive_rejects_link_traversal_or_blob_drift',
    'test_native_refuses_proof_and_missing_approval_before_process',
    'test_native_rejects_extra_inventory_without_process',
    'test_cleanup_review_is_not_a_future_credential_claim',
    'test_cleanup_failure_is_unknown_and_call_budget_shared',
    'test_independent_readback_never_removes_later_membership',
)]
suite = unittest.defaultTestLoader.loadTestsFromNames(cases)
result = unittest.TextTestRunner().run(suite)
sys.exit(0 if result.testsRun == 14 and result.wasSuccessful() and not result.skipped else 1)
"""


class MirrorTest(unittest.TestCase):
    def test_projected_release_and_https(self):
        # Nothing is imported from a mutable JSON projection.
        verify.verify()
        candidate = verify.project()
        source = json.loads(candidate[SA1 + 'source-manifest.json'])
        https = native.HTTPS + 'source-manifest.json'
        paths = set(candidate) | {APP + 'p08-key-correction-20261110/candidate.json'}
        paths.update(SA1 + name for name in source['files'])
        paths.update(APP + name for name in source['reuse'])
        paths.update(target for _, _, target in native._edges(https, json.loads(candidate[https])))
        with tempfile.TemporaryDirectory(prefix='sa1-review-') as folder:
            root = Path(folder).resolve()
            for name in paths:
                raw = candidate[name] if name in candidate else read(name)
                target = root / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(raw)
            env = dict(PATH='/usr/bin:/bin', HOME=str(root), TMPDIR=str(root),
                       GIT_DIR=git('rev-parse', '--absolute-git-dir').decode().strip(),
                       GIT_NO_REPLACE_OBJECTS='1', GIT_NO_LAZY_FETCH='1', GIT_ALLOW_PROTOCOL='',
                       GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull)
            process = subprocess.run([sys.executable, '-I', '-B', '-c', CHECKS,
                                      str(root / SA1), str(root / native.HTTPS)],
                                     cwd=root, env=env, timeout=180, capture_output=True)
            self.assertEqual(process.returncode, 0, process.stderr.decode()[-2000:])
        self.assertFalse(root.exists())
