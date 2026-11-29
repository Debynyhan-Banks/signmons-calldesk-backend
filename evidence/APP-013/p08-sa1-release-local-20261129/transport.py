"""Build-only command vocabulary and bounded native transport; no executable entry point."""
import copy
import math
import os
from pathlib import Path
import selectors
import signal
import subprocess
import time
from contract import (APP, BACKEND, HERE, GOVERNANCE, UUID, DIGEST, IMAGE_PREFIX,
                      canonical, digest, local_bytes, matches, need, strict_json, timestamp,
                      receipt_reference, read_receipt, verify_local)

GCLOUD = '/opt/homebrew/bin/gcloud'
IDENTITY = 'signmons-build@signmons.iam.gserviceaccount.com'
MEMBER = 'serviceAccount:' + IDENTITY
BUCKET = 'gs://signmons_cloudbuild'
GRANTS = (('bucket', 'roles/storage.objectViewer'), ('repository', 'roles/artifactregistry.writer'),
          ('project', 'roles/logging.logWriter'))
SOURCE = 'a33d0bedcc3b1386f5c0cbed438daa6bccadc716'
ARCHIVE = 'b98b4f0f77d44e4f258b29dd140a6111627e4767bc1c9b2fdd624bf1cb58a6bf'
CONFIG = '7a0fb42b31a1ab26a419ed4f109f36464e881d0c6bfaa42d014366dcb48ba5c5'


def vectors(p):
    """Dynamic output is substituted only after validated build/object identities."""
    common = ['--project=signmons', '--quiet', '--format=json']
    v = {
        'owner': ['auth', 'list', '--filter=status:ACTIVE', '--format=json(account,status)'],
        'identity': ['iam', 'service-accounts', 'describe', IDENTITY, '--project=signmons', '--format=json(email,disabled)'],
        'bucket': ['storage', 'buckets', 'describe', BUCKET, '--format=json(name)'],
        'repository': ['artifacts', 'repositories', 'describe', 'signmons', '--location=us-east5', '--project=signmons', '--format=json(name,format)'],
        'tags': ['artifacts', 'docker', 'tags', 'list', IMAGE_PREFIX, '--project=signmons', '--format=json(tag,version)'],
        'submit': ['builds', 'submit', p['archivePath'], '--config=' + p['configPath'], '--async',
                   '--region=global', '--service-account=projects/signmons/serviceAccounts/' + IDENTITY,
                   '--gcs-source-staging-dir=' + BUCKET + '/source', '--machine-type=' + p['machine'],
                   '--timeout=' + str(p['providerTimeoutSeconds']) + 's',
                   '--substitutions=_IMAGE=' + IMAGE_PREFIX + ':' + p['tag'], *common],
        'poll': ['builds', 'describe', '<buildId>', '--region=global', '--project=signmons', '--format=json'],
        'registry': ['artifacts', 'docker', 'images', 'describe', IMAGE_PREFIX + ':' + p['tag'],
                     '--project=signmons', '--format=json(image_summary)'],
        'source': ['storage', 'cat', '<sourceObjectGeneration>'],
    }
    for kind, role in GRANTS:
        prefix = {'bucket': ['storage', 'buckets'], 'repository': ['artifacts', 'repositories'],
                  'project': ['projects']}[kind]
        resource = {'bucket': BUCKET, 'repository': 'signmons', 'project': 'signmons'}[kind]
        suffix = ['--location=us-east5', '--project=signmons'] if kind == 'repository' else []
        v[kind + '_policy'] = [*prefix, 'get-iam-policy', resource, *suffix, '--format=json']
        for action in ('add', 'remove'):
            v[kind + '_' + action] = [*prefix, action + '-iam-policy-binding', resource, *suffix,
                                     '--member=' + MEMBER, '--role=' + role,
                                     '--condition=None', '--quiet', '--format=json']
    return v


def validate_plan(p):
    fields = {'version', 'execution', 'owner', 'operationId', 'sourceCommit', 'toolCommit',
              'sourceManifestSha256', 'archiveSha256', 'configSha256', 'archivePath', 'configPath',
              'tag', 'machine', 'providerTimeoutSeconds', 'window', 'allowanceUsd',
              'maxCalls', 'maxPolls', 'pollSeconds', 'inventory', 'qualification', 'sdkReview', 'decision'}
    need(type(p) is dict and set(p) == fields and type(p['version']) is int and p['version'] == 1, 'BUILD_PLAN')
    need(p['execution'] in ('PROOF_ONLY', 'EXTERNAL') and p['owner'] == 'Debynyhan Banks' and
         matches(UUID, p['operationId']), 'BUILD_IDENTITY')
    need(p['sourceCommit'] == SOURCE and p['archiveSha256'] == ARCHIVE and p['configSha256'] == CONFIG and
         matches(r'[a-f0-9]{40}', p['toolCommit']) and matches(DIGEST, p['sourceManifestSha256']), 'BUILD_SOURCE')
    need(p['tag'] == 'sa1-' + p['operationId'].replace('-', '') and p['machine'] in
         ('e2-highcpu-8', 'e2-highcpu-32', 'e2-medium', 'e2-standard-2'), 'BUILD_RESOURCE')
    need(type(p['providerTimeoutSeconds']) is int and 1 <= p['providerTimeoutSeconds'] <= 1200 and
         type(p['maxCalls']) is int and 1 <= p['maxCalls'] <= 256 and
         type(p['maxPolls']) is int and 1 <= p['maxPolls'] <= 120 and
         type(p['pollSeconds']) is int and 1 <= p['pollSeconds'] <= 30 and
         type(p['allowanceUsd']) in (int, float) and math.isfinite(p['allowanceUsd']) and
         0 <= p['allowanceUsd'] <= 1, 'BUILD_LIMIT')
    need(type(p['window']) is dict and set(p['window']) == {'start', 'cutoff', 'workEnd', 'cleanupEnd'}, 'BUILD_WINDOW')
    times = {k: timestamp(v) for k, v in p['window'].items()}
    need(times['start'] < times['cutoff'] < times['workEnd'] < times['cleanupEnd'] and
         times['cleanupEnd'] - times['start'] <= 3600 and
         times['cleanupEnd'] - times['workEnd'] >= 180, 'BUILD_WINDOW')
    for field in ('archivePath', 'configPath'):
        path = p[field]
        need(type(path) is str and path.startswith('/private/tmp/') and
             '..' not in Path(path).parts and len(path) <= 512 and '\n' not in path, 'BUILD_INPUT_PATH')
    if p['execution'] == 'EXTERNAL':
        root = '/private/tmp/signmons-sa1-build-' + p['operationId']
        need(p['archivePath'] == root + '/source.tar.gz' and
             p['configPath'] == root + '/cloudbuild.deploy.yaml', 'BUILD_CANONICAL_ROOT')
    need(p['inventory'] == vectors(p), 'BUILD_INVENTORY')
    # Reserve independent removal/readbacks even after the entire observation budget is consumed.
    need(p['maxCalls'] >= 40 + p['maxPolls'], 'BUILD_CLEANUP_RESERVE')
    return times


def authorize_native(p):
    times = validate_plan(p)
    need(p['execution'] == 'EXTERNAL', 'BUILD_NATIVE_AUTHORITY')
    scope = digest({k: v for k, v in p.items() if k != 'decision'})
    ref = receipt_reference(p['decision']); raw = read_receipt(ref)
    approval = strict_json(raw)
    need(type(approval) is dict and approval.get('externalActionAuthorized') is True and
         digest(raw) == ref['sha256'] and approval == {
        'owner': 'Debynyhan Banks', 'decision': 'APPROVE_EXACT_SA1_BUILD',
        'externalActionAuthorized': True, 'operationId': p['operationId'], 'scopeSha256': scope}, 'BUILD_OWNER_APPROVAL')
    qref = receipt_reference(p['qualification']); raw = read_receipt(qref)
    q = strict_json(raw)
    need(digest(raw) == qref['sha256'] and type(q) is dict and set(q) ==
         {'operationId', 'status', 'qualifiedUntil', 'inventorySha256', 'checks'} and
         q['operationId'] == p['operationId'] and q['status'] == 'BUILD_QUALIFIED' and
         q['inventorySha256'] == digest(p['inventory']) and timestamp(q['qualifiedUntil']) >= times['cleanupEnd'] and
         type(q['checks']) is dict and set(q['checks']) ==
         {'owner', 'billing', 'effectiveAccess', 'services', 'resources', 'costs'} and
         all(v is True for v in q['checks'].values()), 'BUILD_QUALIFICATION')
    m = verify_local()
    need(digest(local_bytes(HERE / 'source-manifest.json')) == p['sourceManifestSha256'], 'BUILD_SOURCE_MANIFEST')
    entries = {str((HERE / n).relative_to(BACKEND)): h for n, h in m['files'].items()}
    entries.update({str((APP / n).relative_to(BACKEND)): h for n, h in m['reuse'].items()})
    entries[str((HERE / 'source-manifest.json').relative_to(BACKEND))] = p['sourceManifestSha256']
    for name, expected in entries.items():
        r = subprocess.run(['/usr/bin/git', 'show', p['toolCommit'] + ':' + name], cwd=BACKEND,
                           capture_output=True, timeout=5)
        need(r.returncode == 0 and digest(r.stdout) == expected, 'BUILD_COMMITTED_SOURCE')
    for name, wanted in (('archivePath', ARCHIVE), ('configPath', CONFIG)):
        path = Path(p[name]); need(path.resolve() == path and digest(local_bytes(path)) == wanted, 'BUILD_INPUT_DRIFT')
    sdk = p['sdkReview']
    need(type(sdk) is dict and set(sdk) == {'files', 'exception'} and
         sdk['exception'] == 'EXACT_REVIEWED_SDK_REFRESH_CACHE_INTERNAL_RETRIES_ONLY' and
         type(sdk['files']) is dict and GCLOUD in sdk['files'] and
         '/opt/homebrew/Cellar/python@3.14/3.14.2/Frameworks/Python.framework/Versions/3.14/bin/python3.14' in sdk['files'], 'BUILD_SDK_REVIEW')
    for path, wanted in sdk['files'].items():
        need(Path(path).is_absolute() and matches(DIGEST, wanted) and
             digest(Path(path).read_bytes()) == wanted, 'BUILD_SDK_DRIFT')
    return times


def owned_process(argv, deadline, env, limit=1048576):
    """Bound stdout+stderr while reaping only the process group we just created."""
    need(isinstance(argv, list) and argv and all(type(x) is str for x in argv), 'PROCESS_VECTOR')
    need(type(limit) is int and 1 <= limit <= 1048576 and time.monotonic() < deadline, 'PROCESS_DEADLINE')
    started = time.monotonic()
    reserve = min(2.0, max(0, (deadline - started) / 2))
    run_end = deadline - reserve
    need(started < run_end, 'PROCESS_DEADLINE')
    proc = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, env=env, start_new_session=True)
    chunks = bytearray(); total = 0; selector = selectors.DefaultSelector()
    try:
        for pipe in (proc.stdout, proc.stderr):
            os.set_blocking(pipe.fileno(), False); selector.register(pipe, selectors.EVENT_READ)
        while selector.get_map():
            remaining = run_end - time.monotonic(); need(remaining > 0, 'PROCESS_TIMEOUT')
            for key, _ in selector.select(min(.05, remaining)):
                data = os.read(key.fileobj.fileno(), 65536)
                if not data:
                    selector.unregister(key.fileobj); continue
                total += len(data); need(total <= limit, 'PROCESS_OUTPUT_LIMIT')
                if key.fileobj is proc.stdout:
                    chunks.extend(data)
        proc.wait(timeout=max(.001, run_end - time.monotonic()))
        need(proc.returncode == 0 and time.monotonic() <= deadline, 'PROCESS_UNCONFIRMED')
        return bytes(chunks)
    finally:
        # Kill a lingering descendant even if the leader has already exited.
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        try:
            proc.wait(timeout=max(.001, deadline - time.monotonic()))
            need(time.monotonic() <= deadline, 'PROCESS_CLOSEOUT_UNCONFIRMED')
        finally:
            selector.close(); proc.stdout.close(); proc.stderr.close()


class NativeTransport:
    proof = False

    def __init__(self, plan):
        self.p = copy.deepcopy(plan); self.times = authorize_native(self.p)
        self.calls = 0; self.last = time.time(); self.mono = time.monotonic()
        self.epoch = self.last; self.closed = False

    def call(self, name, variables, deadline, cleanup=False):
        need(not self.closed and name in self.p['inventory'], 'BUILD_VECTOR')
        now = time.time(); mono = time.monotonic()
        need(now >= self.last and now - self.epoch <= mono - self.mono + 2, 'BUILD_CLOCK')
        self.last = now
        end = min(deadline, self.times['cleanupEnd' if cleanup else 'workEnd'])
        need(self.times['start'] <= now < end, 'BUILD_DEADLINE')
        need(self.calls < self.p['maxCalls'] - (0 if cleanup else 12), 'BUILD_CALL_LIMIT'); self.calls += 1
        if name == 'submit':
            for field, wanted in (('archivePath', ARCHIVE), ('configPath', CONFIG)):
                path = Path(self.p[field])
                need(path.resolve() == path and digest(local_bytes(path)) == wanted, 'BUILD_INPUT_DRIFT')
        args = list(self.p['inventory'][name])
        if '<buildId>' in args:
            value = variables.get('buildId'); need(matches(UUID, value), 'BUILD_RETURNED_ID')
            args[args.index('<buildId>')] = value
        if '<sourceObjectGeneration>' in args:
            value = variables.get('sourceObjectGeneration')
            need(matches(r'gs://signmons_cloudbuild/source/[A-Za-z0-9_.-]+#[1-9][0-9]{0,24}', value), 'BUILD_SOURCE_OBJECT')
            args[args.index('<sourceObjectGeneration>')] = value
        env = {k: v for k, v in os.environ.items() if not k.startswith(('PG', 'CLOUDSDK_', 'GOOGLE_', 'GCLOUD_')) and k != 'DATABASE_URL'}
        env.update({'CLOUDSDK_CORE_DISABLE_PROMPTS': 'true', 'CLOUDSDK_CORE_DISABLE_FILE_LOGGING': 'true',
                    'CLOUDSDK_CORE_LOG_HTTP': 'false', 'CLOUDSDK_CORE_ACCOUNT': 'debynyhan@signmons.com',
                    'CLOUDSDK_CORE_PROJECT': 'signmons', 'CLOUDSDK_PYTHON': '/opt/homebrew/Cellar/python@3.14/3.14.2/Frameworks/Python.framework/Versions/3.14/bin/python3.14'})
        raw = owned_process([GCLOUD, *args], mono + min(30, end - now), env)
        need(time.time() < end, 'BUILD_LATE_OUTPUT')
        return raw if name == 'source' else strict_json(raw, 1048576)

    def close(self):
        self.closed = True
