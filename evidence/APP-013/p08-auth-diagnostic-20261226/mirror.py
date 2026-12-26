"""Verify the projected native authentication entry in a private, disposable mirror."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
REVIEW = HERE.parent / 'p08-sa1-diagnostic-review-20261225'
sys.path.insert(0, str(REVIEW))
import native
import verify
from review_lib import APP, ROOT, SA1, read, need, sha, source_tree


def populate(root):
    changes = verify.project()
    for name, raw in verify.records(changes).items():
        need(verify.local(verify.PREFIX + name) == (raw, b'100644'), 'REVIEW')
    paths = set(changes)
    # Include exactly the reviewed dependency trees, never credential or cache folders.
    folders = ('native-closeout-local-20261031', 'native-bridge-local-20261029',
               'real-client-binding-local-20261031', 'restoration-local-20261028',
               'live-binder-local-20261029', 'integrated-local-packet-20261029',
               'coordinator-auth-local-20261031', 'serialized-handoff-local-20261031')
    prefixes = tuple(APP + 'p08-' + f + '/source/' for f in folders)
    paths.update(n for n in source_tree() if n.startswith(prefixes) and
                 n.endswith(('.py', '.mjs', '.json', '.js', '.sql', '.ts', '.txt', '.md')))
    for name in ('auth-adapters.mjs', 'auth-launch.mjs', 'auth-authority.mjs',
                 'auth-controller.mjs', 'reuse/plan.json', 'reuse/operator-bridge.mjs'):
        paths.add(APP + 'p08-authentication-local-20261026/source/' + name)
    for name in ('p08-key-correction-20261110/candidate.json', 'p08-local-preparation-20261022/plan.json',
                 'p08-connected-packet-20261110/packet.py', 'p08-access-sequence-local-20261028/source/diagnostics_stage.py',
                 'p08-access-resolution-local-20261028/source/reuse/restore.py'):
        paths.add(APP + name)
    manifest = json.loads(changes[SA1 + 'source-manifest.json'])
    paths.update(SA1 + n for n in manifest['files'])
    paths.update(APP + n for n in manifest['reuse'])
    for name in (native.RUNTIME, native.TESTS, native.HTTPS + 'source-manifest.json'):
        paths.update(target for _,_,target in native._edges(name, json.loads(changes[name])))
    for name in paths:
        data = changes[name] if name in changes else read(name)
        dest = root / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
    policy = json.loads(read(APP + 'p08-local-preparation-20261022/plan.json'))
    need(set(policy['compiledHashes']) == {'dist/tenants/organization-payment-policy.js',
                                          'dist/tenants/organization-profile.js'}, 'POLICY')
    for name, digest in policy['compiledHashes'].items():
        raw = verify.local(name)[0]
        need(sha(raw) == digest, 'POLICY_BUILD')
        dest = root / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(raw)
    # The proof injects a fake Client. createPorts still loads pg.types.
    pg = ROOT/'node_modules/pg'
    need(pg.resolve(strict=True) == pg and pg.is_dir() and
         json.loads((pg/'package.json').read_bytes())['version'] ==
         json.loads(read('package-lock.json'))['packages']['node_modules/pg']['version'], 'PARSER')
    (root/'node_modules').mkdir()
    (root/'node_modules/pg').symlink_to(pg, target_is_directory=True)
    return changes


def check():
    with tempfile.TemporaryDirectory(prefix='signmons-auth-review-') as folder:
        root = Path(folder).resolve()
        changes = populate(root)
        proc = subprocess.run([sys.executable, '-I', '-B', str(HERE/'admission.py')],
                              cwd=root, env=dict(PATH='/usr/bin:/bin', HOME=str(root), TMPDIR=str(root)),
                              timeout=60, capture_output=True)
        need(proc.returncode == 0 and not proc.stderr, 'NATIVE_REHEARSAL')
        result = json.loads(proc.stdout)
        need(result['manifestSha256'] == sha(changes[native.RUNTIME])
             and result['authOnly'] is True and result['openingVerified'] is False
             and result['release'] == 'DISABLED', 'UNCONFIRMED')
    need(not os.path.lexists(root), 'MIRROR_CLEANUP')
    return dict(result, disposableMirrorPurged=True)


if __name__ == '__main__':
    if len(sys.argv) != 1 or not (__debug__ and sys.flags.isolated and sys.dont_write_bytecode):
        raise SystemExit(2)
    print(json.dumps(check(),sort_keys=True))
