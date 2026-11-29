"""SA1 release provenance. Importing this module performs no filesystem or native I/O."""
import copy
import datetime as dt
import hashlib
import json
from pathlib import Path
import re
import subprocess
import math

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
                      'test_release.py', 'test_integration.py', 'release-binding.json', 'build-inputs.json',
                      'qualification.py', 'lifecycle.py', 'launch.py', 'test_qualification.py', 'test_lifecycle.py'))
REUSE_FILES = frozenset(('p08-key-correction-20261110/correction.py',
                        'p08-restoration-local-20261028/source/legacy/controller.py',
                        'p08-restoration-local-20261028/source/restore.py',
                        'p08-native-entry-local-20261101/source/entry.py',
                        'p08-native-entry-local-20261101/source/native_io.py',
                        'p08-native-entry-local-20261101/source/authority.py',
                        'p08-native-entry-local-20261101/source/private_inventory.py',
                        'p08-native-entry-local-20261101/source/handoff.py',
                        'p08-narrow-access-check-local-20261101/source/access_check.py',
                        'p08-key-correction-20261110/binding.py'))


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
        value=json.loads(raw, object_pairs_hook=unique,
                         parse_constant=lambda _: need(False, 'JSON_NONFINITE'))
        stack=[(value,0)];count=0
        while stack:
            item,depth=stack.pop();count+=1
            need(depth<=32 and count<=20000,'JSON_DEPTH')
            if type(item) is dict:stack.extend((v,depth+1) for v in item.values())
            elif type(item) is list:stack.extend((v,depth+1) for v in item)
            elif type(item) is float:need(math.isfinite(item),'JSON_NONFINITE')
        return value
    except (ValueError, UnicodeError, TypeError, RecursionError):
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
    need(set(value) == fields and value['version'] == 2 and value['status'] == ('PREPARED' if for_deployment else 'ADOPTED'), 'RELEASE_SHAPE')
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
    receipt_operations=set()
    for key, required in expected:
        ref = receipt_reference(value[key]); raw = (reader or read_receipt)(ref)
        need(type(raw) is bytes and digest(raw) == ref['sha256'], 'RECEIPT_DIGEST')
        receipt = strict_json(raw)
        extra = ({'uploadedArchiveSha256','uploadedArchiveBytes','effectiveDockerfileSha256','requestSha256',
                  'resolvedInputs','buildId','terminalState','independentCloseout'} if key == 'buildReceipt'
                 else {'buildReceiptSha256','independentCloseout'})
        need(type(receipt) is dict and set(receipt) == set(required) | {'operationId','version'} | extra and
             type(receipt['version']) is int and receipt['version'] == 2 and
             matches(UUID, receipt['operationId']), 'RECEIPT_SHAPE')
        need(receipt['operationId'] not in receipt_operations and receipt['operationId']!=scope['operationId'],'RECEIPT_OPERATION_REUSE')
        receipt_operations.add(receipt['operationId'])
        for name, wanted in required.items():
            need(type(receipt[name]) is type(wanted) and receipt[name] == wanted, 'RECEIPT_STATE')
        close = receipt_reference(receipt['independentCloseout'])
        close_raw = (reader or read_receipt)(close)
        need(type(close_raw) is bytes and digest(close_raw) == close['sha256'], 'CLOSEOUT_DIGEST')
        closed = strict_json(close_raw)
        need(type(closed) is dict and closed == {'version':2,'operationId':receipt['operationId'],
             'execution':'EXTERNAL','status':'INDEPENDENTLY_VERIFIED','evidenceSha256':digest({
                 k:v for k,v in receipt.items() if k != 'independentCloseout'})}, 'CLOSEOUT_RECEIPT')
        if key == 'buildReceipt':
            resolved_inputs(receipt['resolvedInputs'])
            need(all(matches(DIGEST,receipt[n]) for n in ('uploadedArchiveSha256','effectiveDockerfileSha256','requestSha256'))
                 and type(receipt['uploadedArchiveBytes']) is int and 1 <= receipt['uploadedArchiveBytes'] <= 1048576
                 and matches(UUID,receipt['buildId']) and receipt['terminalState']=='SUCCESS', 'BUILD_RECEIPT')
        else:
            need(receipt['buildReceiptSha256']==value['buildReceipt']['sha256'],'DEPLOY_BUILD_RECEIPT')
    return copy.deepcopy(value)


OWNER = 'debynyhan@signmons.com'
LIMITS = {'BUILD_QUALIFY': {'cli':20,'https':40,'sql':0,'cache':1},
          'BUILD': {'cli':40,'https':220,'sql':0,'cache':2},
          'DEPLOY_QUALIFY': {'cli':30,'https':20,'sql':4,'cache':1},
          'DEPLOY': {'cli':140,'https':12,'sql':16,'cache':2}}
OFFSETS = {'BUILD_QUALIFY':(0,60,900,1020,1020,1080),
           'DEPLOY_QUALIFY':(0,60,900,1020,1020,1080),
           'BUILD':(0,1200,2700,3060,3420,3480),
           'DEPLOY':(0,300,1800,2400,3000,3060)}
WINDOW_KEYS = ('start','cutoff','workEnd','normalEnd','cleanupEnd','purgeEnd')
DEPENDENCY_MANIFESTS = ('p08-https-output-category-local-20261029/source/source-manifest.json',
                        'p08-native-entry-local-20261101/source/source-manifest.json')


def resolved_inputs(v):
    need(type(v) is dict and set(v)=={'node','builder'}, 'RESOLVED_INPUTS')
    for key,prefix in (('node','docker.io/library/node@sha256:'),('builder','gcr.io/cloud-builders/docker@sha256:')):
        need(matches(re.escape(prefix)+DIGEST,v[key]),'RESOLVED_IMAGE')
    return v


def validate_stage(p):
    fields={'version','stage','execution','owner','ownerPrincipal','operationId','sourceCommit','toolCommit',
            'sourceManifestSha256','dependencyManifests','resources','window','limits','retention',
            'allowanceUsd','qualification','sdkReview','decision','inventory'}
    need(type(p) is dict and set(p)==fields and type(p['version']) is int and p['version']==2,'STAGE_SHAPE')
    need(p['stage'] in LIMITS and p['execution'] in ('PROOF_ONLY','EXTERNAL') and p['owner']=='Debynyhan Banks'
         and p['ownerPrincipal']==OWNER and matches(UUID,p['operationId']), 'STAGE_IDENTITY')
    need(p['sourceCommit']==APPLICATION_SOURCE and matches(r'[0-9a-f]{40}',p['toolCommit'])
         and matches(DIGEST,p['sourceManifestSha256']), 'STAGE_SOURCE')
    need(type(p['dependencyManifests']) is dict and set(p['dependencyManifests'])==set(DEPENDENCY_MANIFESTS)
         and all(matches(DIGEST,v) for v in p['dependencyManifests'].values()),'DEPENDENCY_MANIFESTS')
    need(type(p['window']) is dict and set(p['window'])==set(WINDOW_KEYS),'STAGE_WINDOW')
    times={k:timestamp(p['window'][k]) for k in WINDOW_KEYS}; start=times['start']
    need(tuple(times[k]-start for k in WINDOW_KEYS)==OFFSETS[p['stage']], 'STAGE_WINDOW')
    need(type(p['limits']) is dict and set(p['limits'])==set(LIMITS[p['stage']]) and all(
         type(v) is int and 0<=v<=LIMITS[p['stage']][k] for k,v in p['limits'].items()),'STAGE_LIMITS')
    need(type(p['allowanceUsd']) in (int,float) and math.isfinite(p['allowanceUsd']) and 0<=p['allowanceUsd']<=1,
         'STAGE_ALLOWANCE')
    need(p['retention']=={'cloudArtifacts':'RETAIN_REVIEWED_EXISTING_POLICY','privatePurge':p['window']['purgeEnd']},'STAGE_RETENTION')
    r=p['resources']; common={'projectNumberSha256','billingAccountSha256'}
    specific={'BUILD_QUALIFY':{'targetOperationId','qualifiedUntil'},
              'BUILD':{'resolvedInputs','upload','qualificationResourcesSha256'},
              'DEPLOY_QUALIFY':{'targetOperationId','qualifiedUntil','release','returnUrl'},
              'DEPLOY':{'release','returnUrl','roleAclSha256','runtimeEnvironmentSha256','qualificationResourcesSha256'}}
    need(type(r) is dict and set(r)==common|specific[p['stage']] and all(matches(DIGEST,r[k]) for k in common),'STAGE_RESOURCES')
    if p['stage'].endswith('_QUALIFY'):
        need(matches(UUID,r['targetOperationId']) and r['targetOperationId']!=p['operationId'] and times['purgeEnd']<=timestamp(r['qualifiedUntil'])<=start+7200
             and p['qualification'] is None,'QUALIFICATION_TARGET')
    else:
        need(matches(DIGEST,r['qualificationResourcesSha256']),'QUALIFICATION_FINGERPRINT')
    if p['stage']=='BUILD':
        resolved_inputs(r['resolvedInputs']); u=r['upload']
        need(type(u) is dict and set(u)=={'sha256','bytes','dockerfileSha256','templateSha256'} and
             all(matches(DIGEST,u[k]) for k in ('sha256','dockerfileSha256','templateSha256')) and
             type(u['bytes']) is int and 1<=u['bytes']<=1048576,'UPLOAD_PINS')
    if p['stage'].startswith('DEPLOY'):
        from urllib.parse import urlsplit
        need(type(r['returnUrl']) is str and len(r['returnUrl'])<=2048,'RETURN_URL')
        u=urlsplit(r['returnUrl']);need(u.scheme=='https' and u.hostname and not u.username and not u.password
                                      and not u.query and not u.fragment and '~' not in r['returnUrl'],'RETURN_URL')
        need(type(r['release']) is dict and r['release'].get('status')=='PREPARED','PREPARED_REQUIRED')
        scope=validate_scope(r['release']['scope'])
        need(scope['operationId'] not in (p['operationId'],r.get('targetOperationId')),'STAGE_OPERATION_REUSE')
        need(timestamp(scope['notBefore'])>=times['purgeEnd']+900,'FUTURE_DIAGNOSTIC_WINDOW')
        if p['stage']=='DEPLOY':
            need(all(matches(DIGEST,r[k]) for k in ('roleAclSha256','runtimeEnvironmentSha256')),'DEPLOY_QUALIFICATION')
    return times


def qualification_receipt(p, q, times):
    stage=p['stage'];need(stage in ('BUILD','DEPLOY') and type(q) is dict,'QUALIFICATION_RECEIPT')
    expected={'version','execution','operationId','targetOperationId','status','sourceManifestSha256',
              'checkedAt','qualifiedUntil','resourcesSha256','observations','checks','inventorySha256','stageScopeSha256','principal'}
    need(set(q)==expected and q['version']==2 and type(q['version']) is int and q['execution']=='EXTERNAL'
         and matches(UUID,q['operationId']) and q['operationId']!=p['operationId'] and q['targetOperationId']==p['operationId']
         and q['status']==stage+'_PREREQUISITES_QUALIFIED' and q['sourceManifestSha256']==p['sourceManifestSha256']
         and q['principal']==OWNER and all(matches(DIGEST,q[k]) for k in ('inventorySha256','stageScopeSha256'))
         and timestamp(q['checkedAt'])<=times['start'] and timestamp(q['qualifiedUntil'])>=times['cleanupEnd']
         and q['resourcesSha256']==digest(q['observations'])==p['resources']['qualificationResourcesSha256'], 'QUALIFICATION_BINDING')
    keys={'owner','billing','services','resources','ownerEffectiveAccess','retention'}
    need(type(q['checks']) is dict and set(q['checks'])==keys and all(v is True for v in q['checks'].values()),'QUALIFICATION_FACTS')
    o=q['observations']
    need(o['projectNumberSha256']==p['resources']['projectNumberSha256'] and
         o['billingAccountSha256']==p['resources']['billingAccountSha256'],'QUALIFICATION_PROJECT')
    if stage=='BUILD':
        need(o['resolvedInputs']==p['resources']['resolvedInputs'] and o['buildPrincipalAccess']=='PENDING_POST_GRANT','QUALIFICATION_PRINCIPAL')
    else:
        need(o['releaseSha256']==digest(p['resources']['release']) and o['returnUrl']==p['resources']['returnUrl']
             and all(o[k]==p['resources'][k] for k in ('roleAclSha256','runtimeEnvironmentSha256')),'QUALIFICATION_DEPLOY')
    return q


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
