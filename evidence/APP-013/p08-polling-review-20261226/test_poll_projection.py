"""Offline regression run against the projected source in a disposable root."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import poll_projection as proj
from review_lib import SA1, git
from test_rehearsal import CHECKS
sys.path.insert(0,str(proj.HERE.parent/'p08-auth-diagnostic-20261226'))
import mirror

CASES = CHECKS.split('cases =')[0] + """
cases = ['test_release.BuildTests.test_'+s for s in (
    'bucket_build_limits_include_last_poll_and_both_closeouts',
    'polling_is_finite_and_cleanup_reserved',
    'elapsed_poll_targets_cover_queue_and_runtime_with_latency',
    'slow_poll_stops_at_work_deadline_with_owned_cancel_only',
    'concurrent_lock_and_deadline','bad_source_registry_status_and_returned_ids',
    'builder_source_generation_and_request_drift_refused',
    'success_one_submission_cleanup_and_receipt',
)] + ['poll_cases.Cases.test_'+s for s in (
    'grid','caps','mixed','scheduler_delay','never_terminal')]
suite = unittest.defaultTestLoader.loadTestsFromNames(cases)
result = unittest.TextTestRunner().run(suite)
sys.exit(0 if result.testsRun==13 and result.wasSuccessful() and not result.skipped else 1)
"""


class Projection(unittest.TestCase):
    def test_prior_drift(self):
        base = proj.verify.project()
        base[proj.MANIFEST] += b' '
        with self.assertRaisesRegex(ValueError,'BASE'):
            proj.project(base)

    def test_projection(self):
        with tempfile.TemporaryDirectory(prefix='signmons-poll-proof-') as folder:
            root = Path(folder).resolve()
            mirror.populate(root)
            proj.stage(root)
            with self.assertRaisesRegex(ValueError,'MIRROR_SOURCE'):
                proj.stage(root)
            env = dict(PATH='/usr/bin:/bin',HOME=str(root),TMPDIR=str(root),
                       GIT_DIR=git('rev-parse','--absolute-git-dir').decode().strip(),
                       GIT_NO_REPLACE_OBJECTS='1',GIT_NO_LAZY_FETCH='1',GIT_ALLOW_PROTOCOL='',
                       GIT_CONFIG_NOSYSTEM='1',GIT_CONFIG_GLOBAL=os.devnull)
            run = subprocess.run([sys.executable,'-I','-B','-c',CASES,
                                  str(root/SA1),str(root/proj.native.HTTPS),str(proj.HERE)],
                                 cwd=root,env=env,timeout=180,capture_output=True)
            self.assertEqual(run.returncode,0,run.stderr.decode()[-2000:])
        self.assertFalse(root.exists())
