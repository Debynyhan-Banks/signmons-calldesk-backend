"""SA1 release provenance. Importing this module performs no filesystem or native I/O."""
import copy
import datetime as dt
import hashlib
import json
from pathlib import Path
import re
import subprocess

HERE = Path(__file__).resolve().parent
APP = HERE.parent
BACKEND = APP.parent.parent
GOVERNANCE = Path('/Users/debynyhanbanks/Web Projects/signmons-governance-r08-recovery')
APPLICATION_SOURCE = 'a33d0bedcc3b1386f5c0cbed438daa6bccadc716'
APPLICATION_ARCHIVE = 'b98b4f0f77d44e4f258b29dd140a6111627e4767bc1c9b2fdd624bf1cb58a6bf'
IMAGE_PREFIX = 'us-east5-docker.pkg.dev/signmons/signmons/signmons-calldesk-backend'
DISABLED = {'version': 1, 'status': 'DISABLED'}
UUID = r'[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
DIGEST = r'[0-9a-f]{64}'
OWN_FILES = frozenset(('contract.py', 'artifact.py', 'build.py', 'deployment.py', 'transport.py',
                      'test_release.py', 'test_integration.py', 'release-binding.json', 'build-inputs.json'))
REUSE_FILES = frozenset(('p08-key-correction-20261110/correction.py',
                        'p08-restoration-local-20261028/source/legacy/controller.py'))


class Stop(ValueError):
    """Fixed category only; never store an arbitrary exception or provider payload."""


def need(ok, code):
    if not ok:
        raise Stop(code)


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False)


def digest(value):
    return hashlib.sha256(value if isinstance(value, bytes) else canonical(value).encode()).hexdigest()


def matches(pattern, value):
    return type(value) is str and re.fullmatch(pattern, value) is not None


def strict_json(raw, limit=131072):
    need(isinstance(raw, (bytes, str)) and len(raw) <= limit, 'JSON_SIZE')
    def unique(pairs):
        result = {}
        for key, value in pairs:
            need(key not in result, 'JSON_DUPLICATE')
            result[key] = value
        return result
    try:
        return json.loads(raw, object_pairs_hook=unique,
                          parse_constant=lambda _: need(False, 'JSON_NONFINITE'))
    except (ValueError, UnicodeError, TypeError):
        raise Stop('JSON_INVALID') from None


def local_bytes(path, limit=1048576):
    path = Path(path)
    need(not path.is_symlink() and path.is_file() and path.stat().st_size <= limit, 'LOCAL_FILE')
    return path.read_bytes()


def timestamp(value):
    need(matches(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z', value), 'SCOPE_TIME')
    try:
        parsed = dt.datetime.strptime(value, '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=dt.timezone.utc)
        need(parsed.strftime('%Y-%m-%dT%H:%M:%SZ') == value, 'SCOPE_TIME')
        return parsed.timestamp()
    except ValueError:
        raise Stop('SCOPE_TIME') from None


def validate_scope(scope):
    need(type(scope) is dict and set(scope) == {'version', 'operationId', 'jobId', 'revision',
                                               'notBefore', 'expiresAt'}, 'SCOPE_SHAPE')
    need(type(scope['version']) is int and scope['version'] == 1 and
         matches(UUID, scope['operationId']) and matches(UUID, scope['jobId']), 'SCOPE_ID')
    need(matches(r'signmons-calldesk-staging-[a-z0-9](?:[a-z0-9-]*[a-z0-9])?', scope['revision'])
         and len(scope['revision']) <= 63, 'SCOPE_REVISION')
    need(0 < timestamp(scope['expiresAt']) - timestamp(scope['notBefore']) <= 4500, 'SCOPE_INTERVAL')
    need(len(canonical(scope)) <= 1024, 'SCOPE_SIZE')
    return copy.deepcopy(scope)


def receipt_reference(ref):
    need(type(ref) is dict and set(ref) == {'commit', 'path', 'sha256'} and
         matches(r'[a-f0-9]{40}', ref['commit']) and matches(DIGEST, ref['sha256']) and
         matches(r'APP013_P08_SA1_[A-Z0-9_]+\.json', ref['path']), 'RECEIPT_REFERENCE')
    return ref


def read_receipt(ref):
    receipt_reference(ref)
    result = subprocess.run(['/usr/bin/git', 'show', ref['commit'] + ':' + ref['path']],
                            cwd=GOVERNANCE, capture_output=True, timeout=5)
    need(result.returncode == 0 and len(result.stdout) <= 131072, 'RECEIPT_COMMITTED')
    return result.stdout


def validate_release(value, base, base_sha, reader=None, *, for_deployment=False):
    need(type(value) is dict and type(value.get('version')) is int, 'RELEASE_SHAPE')
    if value == DISABLED:
        return dict(DISABLED)
    fields = {'version', 'status', 'baseBindingSha256', 'sourceCommit', 'archiveSha256', 'image',
              'revision', 'buildReceipt', 'deployReceipt', 'scope'}
    need(set(value) == fields and value['version'] == 1 and value['status'] == ('PREPARED' if for_deployment else 'ADOPTED'), 'RELEASE_SHAPE')
    need(base.get('state') == 'CORRECTED' and matches(DIGEST, base_sha) and
         value['baseBindingSha256'] == base_sha, 'RELEASE_BASE')
    need(value['sourceCommit'] == APPLICATION_SOURCE and value['archiveSha256'] == APPLICATION_ARCHIVE and
         matches(re.escape(IMAGE_PREFIX) + '@sha256:' + DIGEST, value['image']), 'RELEASE_PROVENANCE')
    scope = validate_scope(value['scope'])
    need(value['revision'] == scope['revision'] == 'signmons-calldesk-staging-sa1' +
         scope['operationId'].replace('-', '')[:12] and value['revision'] != base['candidate'], 'RELEASE_REVISION')
    common = {key: value[key] for key in ('sourceCommit', 'archiveSha256', 'image')}
    common['execution'] = 'EXTERNAL'
    expected = (
        ('buildReceipt', common | {'status': 'BUILT', 'sourceVerified': True,
                                  'registryDigestVerified': True, 'grantsAbsent': True}),
        ('deployReceipt', common | {'status': 'DEPLOYED_RETIRED', 'revision': value['revision'],
                                   'scopeSha256': digest(scope), 'readyObserved': True,
                                   'independentRetirementVerified': True}),
    )
    if for_deployment:
        need(value['deployReceipt'] is None, 'DEPLOY_RECEIPT_PREMATURE')
        expected = expected[:1]
    for key, required in expected:
        ref = receipt_reference(value[key]); raw = (reader or read_receipt)(ref)
        need(type(raw) is bytes and digest(raw) == ref['sha256'], 'RECEIPT_DIGEST')
        receipt = strict_json(raw)
        need(type(receipt) is dict and set(receipt) == set(required) | {'operationId'} and
             matches(UUID, receipt['operationId']), 'RECEIPT_SHAPE')
        for name, wanted in required.items():
            need(type(receipt[name]) is type(wanted) and receipt[name] == wanted, 'RECEIPT_STATE')
    return copy.deepcopy(value)


def verify_local():
    manifest = strict_json(local_bytes(HERE / 'source-manifest.json'))
    need(type(manifest) is dict and set(manifest) == {'status', 'files', 'reuse'} and
         manifest['status'] == 'LOCAL_IMPLEMENTATION_NO_EXTERNAL_AUTHORITY' and
         set(manifest['files']) == OWN_FILES and set(manifest['reuse']) == REUSE_FILES, 'RELEASE_MANIFEST')
    for root, entries in ((HERE, manifest['files']), (APP, manifest['reuse'])):
        for name, expected in entries.items():
            need(matches(DIGEST, expected) and digest(local_bytes(root / name)) == expected, 'RELEASE_SOURCE_DRIFT')
    return manifest


def current_release(base, base_sha):
    verify_local()
    return validate_release(strict_json(local_bytes(HERE / 'release-binding.json')), base, base_sha)


def match_native(release, plan, resources, payment=None):
    """An expired scope may still be read/retired; admission clocks remain the caller's gate."""
    scope = validate_scope(release['scope'])
    need(scope['operationId'] == plan['operationId'] and scope['jobId'] == plan['jobId'] and
         scope['revision'] == resources['candidate'] == release['revision'] and
         resources['image'] == release['image'], 'DIAGNOSTIC_SCOPE_PINS')
    start, end = timestamp(plan['window']['start']), timestamp(plan['window']['workEnd'])
    if payment is not None:
        end = min(end, timestamp(payment['workEnd']))
    need(timestamp(scope['notBefore']) <= start < end <= timestamp(scope['expiresAt']), 'DIAGNOSTIC_SCOPE_WINDOW')
