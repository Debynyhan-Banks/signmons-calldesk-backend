"""Verify the detached APP-013 diagnostic candidate without installing it."""
import json
from pathlib import Path
import sys

if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parent))

import application
import native
from review_lib import APP, HERE, ROOT, SA1, SOURCE, TREE, dump, git, local, need, read, sha

PREFIX = str(HERE.relative_to(ROOT)) + '/'
INPUTS = SA1 + 'build-inputs.json'
BINDING = SA1 + 'release-binding.json'
RESTORE = APP + 'p08-restoration-local-20261028/source/'
CLOSURE = 'f6fdc2cf100cfb574619103495f96a8eaec2f4ac36153fb9ca8e3c229512bc84'


def runtime_locks():
    """Return the committed restoration inventory. Never follow its Mac checkout path."""
    manifest = json.loads(read(RESTORE + 'source-manifest.json'))
    need(manifest['externalActionAuthorized'] is False and
         manifest['status'] == 'DISABLED_LOCAL_PREPARATION_ONLY', 'RESTORE_CONTROL')
    for name, pin in manifest['files'].items():
        need(sha(read(RESTORE + name)) == pin, 'RESTORE_SOURCE')
    locks = json.loads(read(RESTORE + 'auth/reuse/backend-lock.json'))
    need(len(locks) == 20, 'RESTORE_LOCK_COUNT')
    for name, pin in locks.items():
        if not name.startswith(('node_modules/', 'dist/')):
            need(sha(read(name)) == pin, 'RESTORE_LOCK')
    return locks


def project():
    release = application.project()
    return {**release, **native.project(release)}


def records(changes):
    """Keep the review detached. Only the build inventory is stored in its original format."""
    pins = {path: sha(raw) for path, raw in changes.items()}
    canonical = json.dumps(pins, sort_keys=True, separators=(',', ':')).encode()
    need(len(pins) == 13 and sha(canonical) == CLOSURE, 'PROJECTION_DRIFT')
    app = json.loads(changes[INPUTS])
    before = json.loads(read(INPUTS))
    # Reject stale or newly introduced tracked inputs outside the fixed reconstruction.
    need(not git('diff', '--no-ext-diff', '--no-textconv', '--name-only',
                 SOURCE, 'HEAD', '--', *app['selection']), 'HEAD_APPLICATION_DRIFT')
    need(not git('diff', '--cached', '--no-ext-diff', '--no-textconv', '--name-only',
                 SOURCE, '--', *app['selection']), 'STAGED_APPLICATION_DRIFT')
    need(not git('ls-files', '--others', '--exclude-standard', '-z', '--',
                 *app['selection']), 'UNTRACKED_APPLICATION_INPUT')
    changed = [p for p, pin in app['files'].items() if before['files'].get(p) != pin]
    # Record the exact line replacements instead of copying an executable package.
    expected_edits = {**native.MANIFESTS, SA1 + 'artifact.py': 5, SA1 + 'contract.py': 2,
                      SA1 + 'source-manifest.json': 3}
    edits = {}
    for path, raw in changes.items():
        if path == INPUTS:
            continue
        original = read(path).decode().splitlines()
        revision = raw.decode().splitlines()
        need(len(original) == len(revision), 'UNEXPECTED_LINE_COUNT')
        edits[path] = [{'line': i, 'before': a, 'after': b}
                       for i, (a, b) in enumerate(zip(original, revision), 1) if a != b]
        need(len(edits[path]) == expected_edits[path], 'UNEXPECTED_EDIT')
    locks = runtime_locks()
    review = {
        'purpose': 'APP-013/3A/P08/SA1_DIAGNOSTIC_REVIEW_ONLY',
        'sourceCommit': SOURCE, 'sourceTree': TREE,
        'releaseBinding': json.loads(read(BINDING)), 'releaseBindingSha256': sha(read(BINDING)),
        'externalActionAuthorized': False, 'decision': None, 'approvedSpendUsd': 0,
        'credentialAccess': False, 'automaticRetryAllowed': False, 'session': None,
        'upload': None, 'image': None, 'sdkFilesVerifiedOnMac': False,
        'authentication': 'AUTH_OUTCOME_UNKNOWN', 'runtimeLockCount': len(locks),
        'archive': {k: app[k] for k in ('fileCount', 'archiveBytes', 'archiveSha256')},
        'applicationChanges': changed,
        'transport': {'path': native.TRANSPORT, 'previousSha256': native.OLD,
                      'candidateSha256': native.NEW},
        'inputHashesSha256': CLOSURE, 'candidateSha256': pins,
        'originalSha256': {path: sha(read(path)) for path in changes},
        'lineReplacementsSha256': sha(dump(edits)),
    }
    return {'review.json': dump(review), 'build-inputs.json': changes[INPUTS],
            'line-replacements.json': dump(edits)}


def verify():
    expected = records(project())
    for name, raw in expected.items():
        need(local(PREFIX + name) == (raw, b'100644'), 'REVIEW_COPY_DRIFT')
    return {name: sha(raw) for name, raw in expected.items()}


if __name__ == '__main__':
    if len(sys.argv) != 1:
        raise SystemExit('Review only. No arguments accepted.')
    print(json.dumps(verify(), sort_keys=True))
