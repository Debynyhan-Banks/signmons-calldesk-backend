"""Local proof only: no provider executable, credentials, SQL or browser."""
import copy
import base64
import datetime as dt
import importlib.util
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from functools import lru_cache
from unittest.mock import patch

import contract as c
import artifact
import build as b
import transport as t
import deployment
import launch
import io
import tarfile

OP = '11111111-2222-4333-8444-555555555555'
BUILD_ID = '22222222-3333-4444-8555-666666666666'
JOB = '33333333-4444-4555-8666-777777777777'
NOW = 1795950000
IMAGE = c.IMAGE_PREFIX + '@sha256:' + 'a' * 64


def iso(value):
    return dt.datetime.fromtimestamp(value, dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


INPUTS={'node':'docker.io/library/node@sha256:'+'b'*64,'builder':'gcr.io/cloud-builders/docker@sha256:'+'c'*64}

@lru_cache(maxsize=1)
def upload_fixture():return artifact.prepared_upload(OP,INPUTS)


def release_fixture(operation=OP, job=JOB, start=NOW, end=NOW+2400):
    raw=(c.APP/'p08-key-correction-20261110/candidate.json').read_bytes();base=json.loads(raw)
    scope={'version':1,'operationId':operation,'jobId':job,'revision':'signmons-calldesk-staging-sa1'+operation.replace('-','')[:12],
           'notBefore':iso(start),'expiresAt':iso(end)}
    common={'sourceCommit':artifact.SOURCE,'archiveSha256':artifact.SHA256,'image':IMAGE};receipts={}
    def ref(kind):
        name='APP013_P08_SA1_'+kind+'_FIXTURE.json'
        return {'commit':'1'*40,'path':name,'sha256':c.digest(receipts[name])}
    for kind in ('BUILD','DEPLOY'):
        extra=({'status':'BUILT','sourceVerified':True,'registryDigestVerified':True,'grantsAbsent':True,
                'uploadedArchiveSha256':'d'*64,'uploadedArchiveBytes':610000,'effectiveDockerfileSha256':'e'*64,
                'requestSha256':'f'*64,'resolvedInputs':INPUTS,'buildId':BUILD_ID,'terminalState':'SUCCESS'} if kind=='BUILD' else
               {'status':'DEPLOYED_RETIRED','revision':scope['revision'],'scopeSha256':c.digest(scope),'readyObserved':True,
                'independentRetirementVerified':True,'buildReceiptSha256':ref('BUILD')['sha256']})
        payload=common|extra|{'version':2,'operationId':BUILD_ID if kind=='BUILD' else JOB,'execution':'EXTERNAL'}
        receipts['APP013_P08_SA1_'+kind+'_CLOSE_FIXTURE.json']=c.canonical({'version':2,'operationId':payload['operationId'],
             'execution':'EXTERNAL','status':'INDEPENDENTLY_VERIFIED','evidenceSha256':c.digest(payload)}).encode()
        receipts['APP013_P08_SA1_'+kind+'_FIXTURE.json']=c.canonical(payload|{'independentCloseout':ref(kind+'_CLOSE')}).encode()
    value=common|{'version':2,'status':'ADOPTED','baseBindingSha256':c.digest(raw),'revision':scope['revision'],'scope':scope,
                  'buildReceipt':ref('BUILD'),'deployReceipt':ref('DEPLOY')}
    return value,base,c.digest(raw),lambda reference:receipts[reference['path']]


def plan(stage='BUILD'):
    p={'version':2,'stage':stage,'execution':'PROOF_ONLY','owner':'Debynyhan Banks','ownerPrincipal':c.OWNER,'operationId':OP,
       'sourceCommit':artifact.SOURCE,'toolCommit':'0'*40,'sourceManifestSha256':c.digest((c.HERE/'source-manifest.json').read_bytes()),
       'dependencyManifests':{n:c.digest((c.APP/n).read_bytes()) for n in c.DEPENDENCY_MANIFESTS},
       'window':{k:iso(NOW+d) for k,d in zip(c.WINDOW_KEYS,c.OFFSETS[stage])},'limits':dict(c.LIMITS[stage]),
       'allowanceUsd':1,'qualification':None,'sdkReview':None,'decision':None}
    p['retention']={'cloudArtifacts':'RETAIN_REVIEWED_EXISTING_POLICY','privatePurge':p['window']['purgeEnd']}
    r={'projectNumberSha256':c.digest('123456789012'),'billingAccountSha256':c.digest(b'billingAccounts/ABCDEF-123456-ABCDEF')}
    if stage.endswith('_QUALIFY'):r.update(targetOperationId=BUILD_ID,qualifiedUntil=iso(NOW+7200))
    else:r['qualificationResourcesSha256']='d'*64
    if stage=='BUILD':
        data,pins=upload_fixture();r.update(resolvedInputs=INPUTS,upload=copy.deepcopy(pins))
    if stage.startswith('DEPLOY'):
        value,base,sha,reader=release_fixture(operation=JOB,start=NOW+5000,end=NOW+7400);value['status']='PREPARED';value['deployReceipt']=None
        r.update(release=value,returnUrl='https://fixture.invalid/pay')
        if stage=='DEPLOY':r.update(roleAclSha256='a'*64,runtimeEnvironmentSha256='b'*64)
    p['resources']=r;p['inventory']=t.vectors(p);return p


class Ports:
    proof=True
    def __init__(self,p,archive):
        self.p=p;self.archive=archive;self.members={k:False for k,_ in t.GRANTS}
        self.calls=[];self.overrides={};self.fail=None;self.closed=False;self.repository_revision=0
        self.bucket_revision=0
        self.policy={'version':1,'etag':'aW5pdA==','bindings':[],
                     'auditConfigs':[{'service':'allServices','auditLogConfigs':[{'logType':'ADMIN_READ'}]}]}
        self.role={'name':t.QUOTA_ROLE,'title':'Signmons Build Quota Use','stage':'GA','etag':'cm9sZQ==',
                   'includedPermissions':[t.QUOTA_PERMISSION]}
    def bucket_policy(self):
        return {'kind':'storage#policy','resourceId':t.BUCKET_RESOURCE,'version':3,
                'etag':base64.b64encode(('revision-'+str(self.bucket_revision)).encode()).decode(),
                'bindings':[{'role':t.BUCKET_ROLE,'members':[t.MEMBER]}] if self.members['bucket'] else []}
    def set_bucket_member(self, present):
        self.members['bucket']=present
        self.bucket_revision+=1
        return self.bucket_policy()
    def project_write(self, removing):
        self.policy=b.project_edit(self.policy,self.p,removing)
        self.policy['etag']='cmVtb3ZlZA==' if removing else 'YWRkZWQ='
        self.members['project']=not removing
        return copy.deepcopy(self.policy)
    def repository_policy(self):
        return {'version':3,'etag':base64.b64encode(('fixture-repository-'+str(self.repository_revision)).encode()).decode(),
                'bindings':[{'role':'roles/artifactregistry.writer','members':[t.MEMBER]}] if self.members['repository'] else []}
    def set_repository_member(self,present):
        self.members['repository']=present;self.repository_revision+=1
        return {'policySha256':t.repository_policy_digest(self.repository_policy())}
    def build(self,status='SUCCESS'):
        raw=artifact.build_request(self.p['operationId'],self.p['resources']['resolvedInputs'],'123')
        return raw|{'id':BUILD_ID,'projectId':'signmons','status':status,'createTime':iso(NOW+420),
             'results':{'buildStepImages':['sha256:'+'c'*64]*2,'images':[{'name':raw['images'][0],'digest':'sha256:'+'a'*64}]},
             'sourceProvenance':{'resolvedStorageSource':raw['source']['storageSource']}}
    def call(self,name,variables,deadline,cleanup):
        self.calls.append((name,cleanup))
        if self.fail==(name,cleanup):raise RuntimeError('PRIVATE_SENTINEL')
        if name in self.overrides:
            value=self.overrides[name];return value() if callable(value) else copy.deepcopy(value)
        if name=='owner_refresh':return {'completed':True}
        if name=='owner_permissions':return {'permissions':list(t.PERMISSIONS[variables['kind']])}
        if name=='project':return {'projectId':'signmons','projectNumber':'123456789012','lifecycleState':'ACTIVE'}
        if name=='quota_role':return copy.deepcopy(self.role)
        if name=='quota_account':return {'name':'projects/signmons/serviceAccounts/'+t.IDENTITY,
                                         'projectId':'signmons','email':t.IDENTITY,'uniqueId':'123456789123'}
        if name=='quota_service':return {'enabled':True}
        if name=='quota_explanation':return {'state':'MISSING_ALLOW_NO_DENY'}
        if name=='project_policy':return copy.deepcopy(self.policy)
        if name in ('project_add','project_remove'):return self.project_write(name=='project_remove')
        if name=='repository_policy':return self.repository_policy()
        if name=='repository_add':return self.set_repository_member(True)
        if name=='repository_remove':return self.set_repository_member(False)
        if name=='bucket_policy':return self.bucket_policy()
        if name in ('bucket_add','bucket_remove'):return self.set_bucket_member(name=='bucket_add')
        if name=='principal_permissions':return {'permissions':(['artifactregistry.repositories.uploadArtifacts','artifactregistry.repositories.downloadArtifacts'] if variables['kind']=='repository' else ['logging.logEntries.create','serviceusage.services.use'])}
        return {'owner':[{'account':c.OWNER,'status':'ACTIVE'}],'owner_token':{'ready':True},'cache':{'horizonVerified':True},
                'identity':{'email':t.IDENTITY,'disabled':False},'bucket':{'name':'signmons_cloudbuild'},
                'repository':{'name':t.REPOSITORY,'format':'DOCKER'},'tags':[],'object_absence':{'absent':True},
                'upload':{'bucket':'signmons_cloudbuild','name':artifact.object_name(self.p['operationId']),'generation':'123','size':str(len(self.archive))},
                'source':self.archive,'principal_source':self.archive,'build_token':{'principal':t.IDENTITY,'expiresAt':NOW+1020},
                'submit':{'name':'projects/signmons/locations/global/operations/test','metadata':{'@type':'type.googleapis.com/google.devtools.cloudbuild.v1.BuildOperationMetadata','build':self.build('QUEUED')}},
                'poll':self.build(),'cancel':{},'reconcile':{'builds':[self.build()]},
                'registry':{'name':t.REPOSITORY+'/packages/signmons-calldesk-backend/tags/sa1-'+self.p['operationId'].replace('-',''),
                            'version':t.REPOSITORY+'/packages/signmons-calldesk-backend/versions/sha256:'+'a'*64}}[name]
    def close(self):self.closed=True


class ContractTests(unittest.TestCase):
    def test_disabled_and_adopted_strict_receipts(self):
        value, base, sha, reader = release_fixture()
        self.assertEqual(c.validate_release(c.DISABLED, base, sha), c.DISABLED)
        self.assertEqual(c.validate_release(value, base, sha, reader), value)
        for key in value:
            bad = copy.deepcopy(value); bad.pop(key)
            with self.subTest(key=key), self.assertRaises(c.Stop):
                c.validate_release(bad, base, sha, reader)
        for key in ('image','sourceCommit','archiveSha256','baseBindingSha256','revision'):
            bad = copy.deepcopy(value); bad[key] = 'foreign'
            with self.subTest(key=key), self.assertRaises(c.Stop):
                c.validate_release(bad, base, sha, reader)
        with self.assertRaises(c.Stop):
            c.validate_release(value, base, sha, lambda _: b'{}')
    def test_release_cannot_substitute_another_well_formed_source_digest(self):
        value,base,sha,reader=release_fixture()
        for key,n in (('sourceCommit',40),('archiveSha256',64)):
            bad=copy.deepcopy(value);bad[key]='0'*n
            with self.assertRaisesRegex(c.Stop,'RELEASE_PROVENANCE'):c.validate_release(bad,base,sha,reader)

    def test_receipt_false_bool_or_unknown_never_adopts(self):
        value, base, sha, reader = release_fixture()
        for field, wrong in [('grantsAbsent',False),('grantsAbsent',1),('status','UNKNOWN'),('image',IMAGE+'x')]:
            bad = copy.deepcopy(value); raw = json.loads(reader(bad['buildReceipt'])); raw[field] = wrong
            encoded = c.canonical(raw).encode(); bad['buildReceipt']['sha256'] = c.digest(encoded)
            with self.subTest(field=field, wrong=wrong), self.assertRaises(c.Stop):
                c.validate_release(bad, base, sha, lambda r: encoded if r['path']==bad['buildReceipt']['path'] else reader(r))
    def test_prepared_deployment_has_no_retirement_circularity(self):
        value, base, sha, reader = release_fixture(); value['status']='PREPARED'; value['deployReceipt']=None
        self.assertEqual(c.validate_release(value,base,sha,reader,for_deployment=True),value)
        with self.assertRaises(c.Stop):c.validate_release(value,base,sha,reader)
    def test_scope_edges_and_cleanup_no_current_time_dependency(self):
        value,base,sha,reader=release_fixture(); scope=value['scope']
        for field,wrong in [('version',True),('operationId','x'),('jobId','AAAAAAAA-2222-4333-8444-555555555555'),('revision','foreign'),
                            ('notBefore','2026-02-30T00:00:00Z'),('expiresAt',iso(NOW)),('expiresAt',iso(NOW+4501))]:
            bad=copy.deepcopy(scope);bad[field]=wrong
            with self.subTest(field=field,wrong=wrong),self.assertRaises(c.Stop):c.validate_scope(bad)
        native={'operationId':OP,'jobId':JOB,'window':{'start':iso(NOW),'workEnd':iso(NOW+2400)}}
        resources={'candidate':scope['revision'],'image':IMAGE}
        c.match_native(value,native,resources)
        for field in ('operationId','jobId'):
            bad=copy.deepcopy(native);bad[field]=BUILD_ID
            with self.assertRaises(c.Stop):c.match_native(value,bad,resources)
        native['window']['workEnd']=iso(NOW+2401)
        with self.assertRaises(c.Stop):c.match_native(value,native,resources)
        c.match_native(value,native,resources,{'workEnd':iso(NOW+2000)})
    def test_json_duplicates_and_nonfinite(self):
        for raw in (b'{"x":1,"x":2}',b'{"x":NaN}',b'\xff',b'{'*131073,b'['*40+b'0'+b']'*40,b'{"n":1e999}'):
            with self.assertRaises(c.Stop):c.strict_json(raw)
    def test_manifest_tamper_at_every_new_dependency(self):
        actual=c.local_bytes
        for name in c.OWN_FILES:
            with self.subTest(name=name), patch.object(c,'local_bytes',side_effect=lambda path,n=name: b'changed' if Path(path)==c.HERE/n else actual(path)),self.assertRaises(c.Stop):
                c.verify_local()
        c.verify_local()


class BuildTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.original=artifact.reconstruct();cls.archive=upload_fixture()[0]
    def setUp(self):
        for key,value in [('PROJECT_PIN','123456789012'),('ACCOUNT_PIN','123456789123')]:
            mocked=patch.object(t,key,c.digest(value));mocked.start();self.addCleanup(mocked.stop)
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name).resolve();self.root.chmod(0o700)
        self.p=plan();self.ports=Ports(self.p,self.archive);self.now=NOW;self.elapsed=0
    def driver(self,ports=None,mode='run'):
        return b.Build(self.p,ports or self.ports,self.root,clock=lambda:self.now,
                       monotonic=lambda:self.elapsed,pause=self.pause,mode=mode)
    def pause(self,seconds):self.now+=seconds;self.elapsed+=seconds
    def test_archive_exact_and_repeatable(self):
        self.assertEqual(c.digest(self.original),artifact.SHA256);self.assertNotEqual(self.archive,self.original)
        self.assertEqual(artifact.reconstruct(),self.original);self.assertEqual(artifact.render_upload(INPUTS['node'])[0],self.archive)
        def entries(raw):
            with tarfile.open(fileobj=io.BytesIO(raw),mode='r:gz') as archive:
                return {r.name:(r.mode,archive.extractfile(r).read()) for r in archive}
        before,after=entries(self.original),entries(self.archive);self.assertEqual(set(before),set(after))
        changed=[n for n in before if before[n]!=after[n]];self.assertEqual(changed,['Dockerfile'])
        self.assertEqual(before['Dockerfile'][0],after['Dockerfile'][0]);self.assertEqual(after['Dockerfile'][1].count(INPUTS['node'].encode()),2)
    def test_archive_rejects_link_traversal_or_blob_drift(self):
        original=json.loads((c.HERE/'build-inputs.json').read_text())
        for field,value in [('mode',0o120777),('gitBlob','0'*40),('sha256','0'*64)]:
            bad=copy.deepcopy(original);bad['files']['Dockerfile'][field]=value
            with self.subTest(field=field),self.assertRaises(c.Stop):artifact.reconstruct(manifest=bad)
        bad=copy.deepcopy(original);bad['files']['../Dockerfile']=bad['files'].pop('Dockerfile')
        with self.assertRaises(c.Stop):artifact.reconstruct(manifest=bad)
    def test_success_one_submission_cleanup_and_receipt(self):
        d=self.driver();r=d.run();self.assertEqual(r['status'],'BUILD_AWAITING_INDEPENDENT');r=self.driver().closeout();self.assertEqual(r['status'],'BUILT');self.assertTrue(r['grantsAbsent'])
        self.assertFalse(any(self.ports.members.values()));self.assertEqual(self.ports.calls.count(('submit',False)),1)
        with self.assertRaises(c.Stop):d.adoption_receipt(r)
        with self.assertRaises(FileExistsError):self.driver().run()
        self.assertEqual(self.ports.calls.count(('submit',False)),1)
    def test_owner_permission_wire_before_grants(self):
        from urllib.parse import parse_qs, urlsplit
        expected = {
            'project': ('cloudresourcemanager.googleapis.com/v1/projects/signmons:testIamPermissions',
                        ['cloudbuild.builds.' + v for v in ('create', 'get', 'list', 'update')] +
                        ['resourcemanager.projects.getIamPolicy', 'resourcemanager.projects.setIamPolicy',
                         'serviceusage.services.use']),
            'bucket': ('storage.googleapis.com/storage/v1/b/signmons_cloudbuild/iam/testPermissions',
                       ['storage.buckets.get', 'storage.buckets.getIamPolicy', 'storage.buckets.setIamPolicy',
                        'storage.objects.create', 'storage.objects.get']),
            'repository': ('artifactregistry.googleapis.com/v1/projects/signmons/locations/us-east5/'
                           'repositories/signmons:testIamPermissions',
                           ['artifactregistry.repositories.get', 'artifactregistry.repositories.getIamPolicy',
                            'artifactregistry.repositories.setIamPolicy', 'artifactregistry.dockerimages.get',
                            'artifactregistry.tags.list', 'artifactregistry.tags.get']),
            'identity': ('iam.googleapis.com/v1/projects/-/serviceAccounts/signmons-build@signmons.iam.'
                         'gserviceaccount.com:testIamPermissions',
                         ['iam.serviceAccounts.get', 'iam.serviceAccounts.actAs', 'iam.serviceAccounts.getAccessToken']),
        }
        cases = [('complete', None, None)]
        for kind, (_, required) in expected.items():
            cases.extend((permission, kind, {'permissions': [p for p in required if p != permission]})
                         for permission in required)
        cases.extend([('null', 'identity', {'permissions': None}), ('missing', 'project', {}),
                      ('wrong kind', 'bucket', {'permissions': t.PERMISSIONS['bucket'], 'kind': 'wrong'}),
                      ('extra', 'repository', {'permissions': t.PERMISSIONS['repository'], 'unknown': True}),
                      ('duplicate', 'identity', {'permissions': t.PERMISSIONS['identity'] * 2}),
                      ('invalid member', 'identity', {'permissions': [None, 1]}),
                      ('403', 'identity', {}), ('interrupt', 'identity', {}), ('late', 'identity', {})])
        for label, failing, payload in cases:
            with self.subTest(case=label), tempfile.TemporaryDirectory(dir=self.root) as root:
                ports = Ports(self.p, self.archive)
                self.now, self.elapsed = NOW, 0
                original, wire = ports.call, []

                def call(name, variables, deadline, cleanup):
                    if name != 'owner_permissions':
                        return original(name, variables, deadline, cleanup)
                    ports.calls.append((name, cleanup))
                    kind = variables['kind']
                    native = object.__new__(t.NativeTransport)
                    native.active, native.closed, native.p = (name, variables), False, self.p
                    native.owner_token = 'FIXTURE_OWNER'
                    def response(method, url, body, headers, end):
                        wire.append((kind, method, url, body, headers))
                        value = {'permissions': expected[kind][1][::-1]}
                        if kind == 'bucket':
                            value['kind'] = 'storage#testIamPermissionsResponse'
                        if kind == failing:
                            if label == 'interrupt':
                                raise KeyboardInterrupt()
                            if label == 'late':
                                self.pause(1200)
                            else:
                                value = payload
                        status = 403 if kind == failing and label == '403' else 200
                        return status, {}, c.canonical(value).encode()
                    with patch.object(t, 'bounded_http', side_effect=response):
                        return native.http_call(name, variables, deadline)

                ports.call = call
                driver = b.Build(self.p, ports, Path(root), clock=lambda: self.now,
                                 monotonic=lambda: self.elapsed, pause=self.pause)
                result = driver.run()
                kinds = list(expected)
                self.assertEqual([w[0] for w in wire], kinds[:kinds.index(failing)+1] if failing else kinds)
                for kind, method, url, body, headers in wire:
                    endpoint, permissions = expected[kind]
                    self.assertEqual(headers['Authorization'], 'Bearer FIXTURE_OWNER')
                    self.assertEqual(headers['x-goog-user-project'], 'signmons')
                    self.assertEqual(url.split('?')[0], 'https://' + endpoint)
                    if kind == 'bucket':
                        self.assertEqual((method, body), ('GET', None))
                        self.assertEqual(parse_qs(urlsplit(url).query), {'permissions': permissions})
                    else:
                        self.assertEqual((method, json.loads(body)), ('POST', {'permissions': permissions}))
                names = [name for name, _ in ports.calls]
                self.assertLess(names.index('cache'), names.index('owner_permissions'))
                self.assertEqual(ports.calls.count(('owner_permissions', False)), len(wire))
                if failing:
                    self.assertEqual(result['status'], 'BUILD_UNCONFIRMED')
                    self.assertEqual(driver.j['intents'], [])
                    self.assertNotIn('preflight', driver.j)
                    self.assertFalse(any(n.endswith(('_add', '_remove')) or n in ('build_token', 'upload', 'submit')
                                         for n in names))
                    self.assertEqual(set(result['cleanup'].values()), {'NOT_OWNED'})
                else:
                    self.assertEqual(result['status'], 'BUILD_AWAITING_INDEPENDENT')
                    self.assertEqual(names[:names.index('bucket_add')].count('owner_permissions'), 4)

    def test_owner_check_leaves_insufficient_time_before_first_write(self):
        original = self.ports.call
        def slow(name, variables, deadline, cleanup):
            answer = original(name, variables, deadline, cleanup)
            if name == 'owner_permissions' and variables['kind'] == 'identity':
                self.pause(450)
            return answer
        self.ports.call = slow
        driver = self.driver()
        self.assertEqual(driver.run()['status'], 'BUILD_UNCONFIRMED')
        self.assertEqual(driver.j['intents'], [])
        self.assertNotIn(('bucket_add', False), self.ports.calls)
        self.assertEqual(self.elapsed, 450)

    def test_legacy_build_inventory_excludes_required_owner_check(self):
        old = copy.deepcopy(self.p)
        del old['inventory']['owner_permissions']
        with self.assertRaisesRegex(c.Stop, 'BUILD_INVENTORY'):
            t.validate_plan(old)

    def test_build_identity_sdk_output_shape(self):
        cases = (
            ('omitted', {'email': t.IDENTITY}, True),
            ('enabled', {'email': t.IDENTITY, 'disabled': False}, True),
            ('disabled', {'email': t.IDENTITY, 'disabled': True}, False),
            ('null', {'email': t.IDENTITY, 'disabled': None}, False),
            ('number', {'email': t.IDENTITY, 'disabled': 0}, False),
            ('string', {'email': t.IDENTITY, 'disabled': 'false'}, False),
            ('wrong account', {'email': 'other@example.invalid'}, False),
            ('missing email', {'disabled': False}, False),
            ('extra field', {'email': t.IDENTITY, 'extra': False}, False),
            ('non-object', [{'email': t.IDENTITY}], False),
        )
        for label, identity, passes in cases:
            with self.subTest(shape=label), tempfile.TemporaryDirectory(dir=self.root) as root:
                ports = Ports(self.p, self.archive)
                ports.overrides['identity'] = identity
                self.now, self.elapsed = NOW, 0
                driver = b.Build(self.p, ports, Path(root), clock=lambda: self.now,
                                 monotonic=lambda: self.elapsed, pause=self.pause, mode='run')
                result = driver.run()
                self.assertEqual(ports.calls.count(('identity', False)), 1)
                if passes:
                    self.assertEqual(result['status'], 'BUILD_AWAITING_INDEPENDENT')
                    self.assertEqual(ports.calls.count(('submit', False)), 1)
                else:
                    self.assertEqual(result['status'], 'BUILD_UNCONFIRMED')
                    self.assertFalse(any(name.endswith('_add') or name in ('upload', 'submit')
                                         for name, _ in ports.calls))

    def test_all_command_failures_contain_and_never_retry(self):
        probe=self.driver();probe.run();names={n for n,_ in self.ports.calls}
        for name in names:
            for cleanup in ([True] if name.endswith('_remove') else [False]):
                with self.subTest(name=name),tempfile.TemporaryDirectory() as root:
                    old=self.root;self.root=Path(root).resolve();self.now=NOW;self.elapsed=0;self.root.chmod(0o700)
                    ports=Ports(self.p,self.archive);ports.fail=(name,cleanup)
                    result=self.driver(ports).run();self.root=old
                    self.assertIn((name,cleanup),ports.calls)
                    self.assertLessEqual(ports.calls.count(('submit',False)),1)
                    self.assertNotIn(result['status'],('BUILT','BUILD_AWAITING_INDEPENDENT'))
                    self.assertNotIn('PRIVATE_SENTINEL',''.join(p.read_text() for p in Path(root).glob('*.json')))
                    for kind in ports.members:
                        if name!=kind+'_remove':self.assertFalse(ports.members[kind])
    def test_audit_configs_preserve_membership_and_input(self):
        audits=[{'service':'allServices','auditLogConfigs':[{'logType':x,'exemptedMembers':['user:fixture@example.invalid']}
                 for x in ('LOG_TYPE_UNSPECIFIED','ADMIN_READ','DATA_READ','DATA_WRITE')]}]
        role=t.GRANTS[0][1];binding={'role':role,'members':[t.MEMBER]}
        for rows,expected in (([],'ABSENT'),([binding],'EXACT'),
                ([dict(binding,condition={'title':'x','expression':'true'})],'CONDITIONAL')):
            raw={'bindings':rows,'auditConfigs':audits};before=copy.deepcopy(raw)
            self.assertEqual(b.policy_membership(raw,role),expected);self.assertEqual(raw,before)
        with self.assertRaises(c.Stop):b.policy_membership({'bindings':[binding,binding],'auditConfigs':audits},role)
        self.assertEqual(b.policy_membership({'auditConfigs':[]},role),'ABSENT')
        malformed=[None,{},[None],[{}],[{'service':1}],[{'service':'allServices','extra':True}],
                   [{'service':'allServices','auditLogConfigs':None}]]
        for log in (None,{}, {'logType':1},{'logType':'UNKNOWN'},{'logType':'DATA_READ','extra':True},
                    {'logType':'DATA_READ','exemptedMembers':None},{'logType':'DATA_READ','exemptedMembers':[1]}):
            malformed.append([{'service':'allServices','auditLogConfigs':[log]}])
        for value in malformed:
            with self.subTest(value=value),self.assertRaises(c.Stop):b.policy_membership({'auditConfigs':value},role)
        with self.assertRaises(c.Stop):b.policy_membership({'unexpected':[]},role)

    def test_audit_configs_survive_build_and_cleanup_membership_checks(self):
        original=Ports.call
        def with_audit(ports,name,variables,deadline,cleanup):
            value=original(ports,name,variables,deadline,cleanup)
            if name=='project_policy':  # Storage returns a storage#policy without project audit settings.
                value['auditConfigs']=[{'service':'allServices','auditLogConfigs':[{'logType':'ADMIN_READ'}]}]
            return value
        with patch.object(Ports,'call',new=with_audit):result=self.driver().run()
        self.assertEqual(result['status'],'BUILD_AWAITING_INDEPENDENT')
        self.assertFalse(any(self.ports.members.values()))
        for kind,_ in t.GRANTS:
            self.assertIn((kind+'_add',False),self.ports.calls)
            self.assertIn((kind+'_remove',True),self.ports.calls)

    def test_bucket_unacknowledged_grant_never_removed(self):
        for case in ('lost_ack','rejected_then_other_grant','same_etag','wrong_delta',
                     'readback_drift','late','journal_failure','interrupted_before_proof'):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as folder:
                self.root=Path(folder).resolve();self.now=NOW;self.elapsed=0
                ports=Ports(self.p,self.archive)
                driver=self.driver(ports)
                def add():
                    prior=ports.bucket_policy()
                    if case=='rejected_then_other_grant':
                        # Our write did not apply. Another writer grants the same access.
                        ports.set_bucket_member(True)
                        raise c.Stop('HTTP_REFUSED')
                    answer=ports.set_bucket_member(True)
                    if case=='lost_ack':raise TimeoutError()
                    if case=='same_etag':answer['etag']=prior['etag']
                    if case=='wrong_delta':answer['bindings'][0]['members'].append('user:other@example.invalid')
                    if case=='readback_drift':ports.bucket_revision+=1
                    if case=='late':self.pause(1201)
                    return answer
                ports.overrides['bucket_add']=add
                if case=='journal_failure':
                    save=driver.save
                    def fail_save():
                        if driver.j['bucketGrantSha256']:raise OSError()
                        save()
                    driver.save=fail_save
                if case=='interrupted_before_proof':
                    reserve=driver.reserve
                    def stop(path,record):
                        if path.name=='bucket-grant.json':raise KeyboardInterrupt()
                        reserve(path,record)
                    driver.reserve=stop
                result=driver.run()
                later=self.driver(ports,mode='closeout').closeout()
                for item in (result,later):
                    self.assertEqual(item['cleanup']['bucket'],'UNKNOWN')
                    self.assertIn('bucket',item['residuals'])
                    self.assertEqual(item['status'],'BUILD_UNCONFIRMED')
                self.assertTrue(ports.members['bucket'])
                self.assertEqual(ports.calls.count(('bucket_add',False)),1)
                self.assertFalse(any(n in ('bucket_remove','repository_add','upload') for n,_ in ports.calls))

    def test_bucket_restart_requires_matching_durable_proof(self):
        for case in ('owned','bucket_replaced','missing_marker','missing_field','other_operation','missing_journal_hash'):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as folder:
                self.root=Path(folder).resolve();self.now=NOW;self.elapsed=0
                ports=Ports(self.p,self.archive)
                driver=self.driver(ports)
                driver.cleanup=lambda:None
                driver.run()
                self.assertTrue(all(ports.members.values()))
                marker=self.root/'bucket-grant.json'
                self.assertEqual(driver.read(marker),driver.bucket_proof())
                if case=='bucket_replaced':
                    ports.set_bucket_member(False)
                    ports.set_bucket_member(True)
                if case=='missing_marker':marker.unlink()
                if case=='missing_field':del driver.j['bucketBeforeSha256'];driver.save()
                if case=='missing_journal_hash':driver.j['bucketGrantSha256']=None;driver.save()
                if case=='other_operation':driver.disk.atomic(marker,dict(driver.bucket_proof(),operationId=JOB))
                later=self.driver(ports,mode='closeout').closeout()
                owned=case=='owned'
                self.assertEqual(ports.calls.count(('bucket_remove',True)),int(owned))
                self.assertEqual(ports.members['bucket'],not owned)
                self.assertFalse(ports.members['repository'] or ports.members['project'])
                self.assertEqual(later['cleanup']['bucket'],'VERIFIED_ABSENT' if owned else 'UNKNOWN')
                self.assertEqual(later['status'],'BUILT' if owned else 'BUILD_UNCONFIRMED')
                count=len(ports.calls)
                with self.assertRaises(FileExistsError):self.driver(ports,mode='closeout').closeout()
                self.assertEqual(len(ports.calls),count)

    def test_bucket_inverse_uncertainty_and_restored_drift_block_success(self):
        for case in ('lost_remove','malformed_remove','readback_drift','later_etag','later_row'):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as folder:
                self.root=Path(folder).resolve();self.now=NOW;self.elapsed=0
                ports=Ports(self.p,self.archive)
                def remove():
                    answer=ports.set_bucket_member(False)
                    if case=='lost_remove':raise TimeoutError()
                    if case=='malformed_remove':answer.pop('etag')
                    if case=='readback_drift':ports.bucket_revision+=1
                    return answer
                ports.overrides['bucket_remove']=remove
                result=self.driver(ports).run()
                if case=='later_etag':ports.bucket_revision+=1
                if case=='later_row':
                    value=ports.bucket_policy()
                    value['bindings'].append({'role':'roles/viewer','members':['user:later@example.invalid']})
                    ports.overrides['bucket_policy']=value
                self.assertEqual(result['grantsAbsent'],case.startswith('later_'))
                later=self.driver(ports,mode='closeout').closeout()
                self.assertEqual(later['cleanup']['bucket'],'UNKNOWN')
                self.assertEqual(later['status'],'BUILD_UNCONFIRMED')
                self.assertEqual(ports.calls.count(('bucket_remove',True)),1)
                self.assertFalse(any(ports.members.values()))

    def test_bucket_shape_and_unrelated_bindings(self):
        role=t.BUCKET_ROLE
        prior={'role':role,'members':['user:prior@example.invalid','user:second@example.invalid']}
        conditional={'role':role,'members':['user:reader@example.invalid'],
                     'condition':{'title':'other','expression':'true','description':'keep'}}
        before=dict(self.ports.bucket_policy(),bindings=[prior,conditional])
        added=t.bucket_edit(before,False)
        self.assertEqual(added['bindings'][0]['members'],prior['members']+[t.MEMBER])
        self.assertEqual(added['bindings'][1],conditional)
        added['bindings'][0]['members'].reverse()
        added['bindings'].reverse()
        self.assertEqual(t.bucket_stamp(t.bucket_edit(added,True)),t.bucket_stamp(before))
        bad=[None,[],dict(before,version=True),dict(before,version=1),dict(before,version=2),
             dict(before,kind='other'),dict(before,resourceId='projects/_/buckets/other'),
             dict(before,etag=' '),dict(before,etag=None),dict(before,auditConfigs=[]),
             dict(before,bindings=None),dict(before,bindings=[prior,prior]),
             dict(before,bindings=[dict(prior,members=['x','x'])]),
             dict(before,bindings=[dict(prior,condition=None)]),
             dict(before,bindings=[dict(conditional,condition={'title':'x'})]),
             dict(before,bindings=[dict(conditional,members=[t.MEMBER])])]
        bad.extend({k:v for k,v in before.items() if k!=key} for key in before)
        for value in bad:
            with self.subTest(value=value),self.assertRaises(c.Stop):t.bucket_edit(value,False)
        changed=dict(before,etag='bmV3')
        self.ports.overrides['bucket_policy']=iter([before,changed]).__next__
        self.assertEqual(self.driver().run()['status'],'BUILD_UNCONFIRMED')
        self.assertNotIn(('bucket_add',False),self.ports.calls)

    def test_bucket_build_limits_include_last_poll_and_both_closeouts(self):
        self.p['limits']={'cli':28,'https':220,'sql':0,'cache':2}
        for key in ('https','cli','cache'):
            lower=copy.deepcopy(self.p);lower['limits'][key]-=1
            with self.assertRaisesRegex(c.Stop,'STAGE_BRANCH_BUDGET'):t.validate_plan(lower)
        self.assertEqual(t.vectors(plan('BUILD_QUALIFY'))['bucket_policy']['kind'],'cli')
        self.assertTrue(all(self.p['inventory']['bucket_'+op]['kind']=='https'
                            for op in ('policy','add','remove')))
        def poll():
            return self.ports.build('SUCCESS' if self.ports.calls.count(('poll',False))==164 else 'WORKING')
        self.ports.overrides['poll']=poll
        result=self.driver().run()
        forward=[self.p['inventory'][n]['kind'] for n,cleanup in self.ports.calls if not cleanup]
        self.assertEqual(self.ports.calls.count(('owner_permissions', False)), 4)
        self.assertEqual(self.ports.calls.count(('poll', False)), 164)
        self.assertEqual(self.elapsed, 420 + 1336)
        self.assertEqual((forward.count('cli'),forward.count('https'),forward.count('cache')),(16,192,1))
        self.assertEqual(result['status'],'BUILD_AWAITING_INDEPENDENT')
        final=self.driver(mode='closeout').closeout()
        self.assertEqual(final['status'],'BUILT')
        self.assertTrue(all(final['counts'][k]<=v for k,v in self.p['limits'].items()))
        self.assertTrue((self.root/'bucket-grant.json').is_file())
        with patch.object(launch,'canonical_root',return_value=self.root):
            launch.purge(self.p,self.root,clock=lambda:NOW+3400)
        self.assertFalse(self.root.exists())

    def test_bucket_native_wire_uses_final_read_etag_and_refuses_races(self):
        for race in ('none','add','remove'):
            with self.subTest(race=race), tempfile.TemporaryDirectory() as folder:
                self.root=Path(folder).resolve();self.now=NOW;self.elapsed=0
                ports=Ports(self.p,self.archive)
                driver=self.driver(ports)
                native=object.__new__(t.NativeTransport)
                native.p=self.p;native.context={};native.closed=False;native.operation=driver
                native.owner_token='SYNTHETIC_OWNER_TOKEN_1234567890'
                original=ports.call
                prior={'role':t.BUCKET_ROLE,'members':['user:prior@example.invalid']}
                other={'role':'roles/storage.objectAdmin','members':['user:admin@example.invalid'],
                       'condition':{'title':'keep','expression':'true'}}
                stored=dict(ports.bucket_policy(),bindings=[prior,other])
                writes=[]
                reads=[]
                def http(method,url,body,headers,deadline,limit=1048576):
                    base='https://storage.googleapis.com/storage/v1/b/signmons_cloudbuild/iam'
                    self.assertEqual(headers['Authorization'],'Bearer '+native.owner_token)
                    self.assertEqual(headers['x-goog-user-project'],'signmons')
                    key=native.active[0]
                    if method=='GET':
                        reads.append(url)
                        self.assertEqual(url,base+'?optionsRequestedPolicyVersion=3')
                        self.assertIsNone(body)
                    else:
                        self.assertEqual((method,url),('PUT',base))
                        sent=json.loads(body)
                        self.assertEqual(set(sent),{'version','bindings','etag'})
                        self.assertEqual(sent['version'],3)
                        self.assertEqual(sent['etag'],stored['etag'])
                        writes.append(key)
                        if key=='bucket_'+race:
                            # A second writer changed the policy after the last GET.
                            stored['etag']='Y29uY3VycmVudA=='
                        if sent['etag']!=stored['etag']:
                            return 412,{},b'PRIVATE_SENTINEL'
                        members=prior['members']+([t.MEMBER] if key=='bucket_add' else [])
                        self.assertEqual(sent['bindings'],[dict(prior,members=members),other])
                        stored.update(bindings=sent['bindings'],etag='YWRk' if key=='bucket_add' else 'Z29uZQ==')
                    return 200,{},c.canonical(stored).encode()
                def dispatch(name,v,end,cleanup):
                    if name not in ('bucket_policy','bucket_add','bucket_remove'):
                        return original(name,v,end,cleanup)
                    ports.calls.append((name,cleanup))
                    native.active=(name,v)
                    try:return native.http_call(name,v,end,cleanup=cleanup)
                    finally:native.active=None
                ports.call=dispatch
                with patch.object(t,'bounded_http',side_effect=http):
                    driver.run()
                    worker=self.driver(ports,mode='closeout')
                    native.context.clear();native.operation=worker
                    result=worker.closeout()
                self.assertEqual(writes,['bucket_add'] if race=='add' else ['bucket_add','bucket_remove'])
                self.assertEqual(result['status'],'BUILT' if race=='none' else 'BUILD_UNCONFIRMED')
                self.assertEqual(t.MEMBER in stored['bindings'][0]['members'],race=='remove')
                self.assertEqual(stored['bindings'][1],other)
                self.assertFalse(ports.members['repository'] or ports.members['project'])
                if race=='none':self.assertEqual(len(reads),6)
                if race=='add':self.assertNotIn(('upload',False),ports.calls)
                private=''.join(x.read_text() for x in self.root.glob('*.json'))
                for part in ('PRIVATE_SENTINEL','prior@example.invalid','admin@example.invalid',native.owner_token):
                    self.assertNotIn(part,private)

    def test_repository_cleanup_requires_acknowledged_persisted_policy_digest(self):
        observed=[]
        def remove():
            journal=json.loads((self.root/'journal.json').read_text())
            observed.append(journal.get('repositoryGrantSha256'))
            self.assertEqual(observed[-1],t.repository_policy_digest(self.ports.repository_policy()))
            return self.ports.set_repository_member(False)
        self.ports.overrides['repository_remove']=remove
        result=self.driver().run()
        self.assertEqual(result['status'],'BUILD_AWAITING_INDEPENDENT')
        self.assertEqual(len(observed),1);self.assertRegex(observed[0],r'^[0-9a-f]{64}$')
        self.assertEqual(self.ports.calls.count(('repository_remove',True)),1)
        self.assertEqual(result['cleanup']['repository'],'VERIFIED_ABSENT')
        journal=json.loads((self.root/'journal.json').read_text())
        self.assertEqual(journal['repositoryGrantSha256'],observed[0])
        self.assertNotIn('fixture-repository',c.canonical(journal))
        self.assertNotIn('etag',c.canonical(journal))

    def test_repository_unconfirmed_add_never_authorizes_removal(self):
        for case in ('rejected','timeout_applied','interrupt_applied','missing_ack','wrong_ack','unpersisted_proof'):
            with self.subTest(case=case),tempfile.TemporaryDirectory(dir=self.root) as root:
                self.now,self.elapsed=NOW,0;ports=Ports(self.p,self.archive)
                def add():
                    if case=='rejected':raise c.Stop('PROCESS_UNCONFIRMED')
                    acknowledgement = ports.set_repository_member(True)
                    if case=='timeout_applied':raise c.Stop('PROCESS_TIMEOUT')
                    if case=='interrupt_applied':raise KeyboardInterrupt()
                    if case=='unpersisted_proof':return acknowledgement
                    return {} if case=='missing_ack' else {'policySha256':'0'*64}
                ports.overrides['repository_add']=add
                driver=b.Build(self.p,ports,Path(root),clock=lambda:self.now,monotonic=lambda:self.elapsed,pause=self.pause)
                if case=='unpersisted_proof':
                    original_save = driver.save
                    def fail_proof_save():
                        if driver.j['repositoryGrantSha256'] is not None:
                            driver.persistence = False
                            raise OSError('SYNTHETIC_NO_PROOF_PERSISTENCE')
                        original_save()
                    driver.save = fail_proof_save
                result=driver.run()
                self.assertEqual(result['status'],'BUILD_UNCONFIRMED')
                self.assertEqual(ports.calls.count(('repository_add',False)),1)
                self.assertFalse(any(name=='repository_remove' or name in ('upload','submit') for name,_ in ports.calls))
                self.assertEqual(ports.members['repository'],case!='rejected')
                self.assertEqual(result['cleanup']['repository'],'VERIFIED_ABSENT' if case=='rejected' else 'UNKNOWN')
                journal=json.loads((Path(root)/'journal.json').read_text());self.assertIsNone(journal.get('repositoryGrantSha256'))
                before=len(ports.calls)
                later=b.Build(self.p,ports,Path(root),clock=lambda:self.now,monotonic=lambda:self.elapsed,pause=self.pause).closeout()
                self.assertFalse(any(name=='repository_remove' for name,_ in ports.calls[before:]))
                self.assertEqual(later['cleanup']['repository'],'VERIFIED_ABSENT' if case=='rejected' else 'UNKNOWN')

    def test_repository_post_grant_etag_drift_does_not_establish_ownership(self):
        def policy():
            if self.ports.calls.count(('repository_policy',False))==2:self.ports.repository_revision+=1
            return self.ports.repository_policy()
        self.ports.overrides['repository_policy']=policy
        result=self.driver().run()
        self.assertEqual(result['status'],'BUILD_UNCONFIRMED');self.assertTrue(self.ports.members['repository'])
        self.assertEqual(result['cleanup']['repository'],'UNKNOWN')
        self.assertIsNone(json.loads((self.root/'journal.json').read_text()).get('repositoryGrantSha256'))
        self.assertFalse(any(name in ('repository_remove','upload','submit') for name,_ in self.ports.calls))

    def test_repository_cleanup_drift_preserves_later_policy(self):
        def poll():
            self.ports.repository_revision+=1
            return self.ports.build()
        self.ports.overrides['poll']=poll
        result=self.driver().run();proof=json.loads((self.root/'journal.json').read_text())['repositoryGrantSha256']
        self.assertNotEqual(proof,t.repository_policy_digest(self.ports.repository_policy()))
        self.assertEqual(result['status'],'BUILD_UNCONFIRMED');self.assertEqual(result['cleanup']['repository'],'UNKNOWN')
        self.assertTrue(self.ports.members['repository']);self.assertNotIn(('repository_remove',True),self.ports.calls)
        before=len(self.ports.calls);later=self.driver().closeout()
        self.assertEqual(later['cleanup']['repository'],'UNKNOWN');self.assertTrue(self.ports.members['repository'])
        self.assertFalse(any(name=='repository_remove' for name,_ in self.ports.calls[before:]))

    def test_repository_verified_grant_still_cleans_after_interruption(self):
        self.ports.overrides['submit']=lambda:(_ for _ in ()).throw(KeyboardInterrupt())
        result=self.driver().run()
        self.assertEqual(result['failure'],'INTERRUPTED');self.assertEqual(result['cleanup']['repository'],'VERIFIED_ABSENT')
        self.assertEqual(self.ports.calls.count(('repository_add',False)),1)
        self.assertEqual(self.ports.calls.count(('repository_remove',True)),1)
        self.assertFalse(self.ports.members['repository'])
        self.assertRegex(json.loads((self.root/'journal.json').read_text())['repositoryGrantSha256'],r'^[0-9a-f]{64}$')

    def test_repository_remove_timeout_after_apply_recovers_by_absence_only(self):
        def remove():
            self.ports.set_repository_member(False)
            raise c.Stop('PROCESS_TIMEOUT')
        self.ports.overrides['repository_remove']=remove
        result=self.driver().run()
        self.assertEqual(result['status'],'BUILD_UNCONFIRMED');self.assertFalse(self.ports.members['repository'])
        self.assertEqual(self.ports.calls.count(('repository_remove',True)),1)
        before=len(self.ports.calls);later=self.driver().closeout()
        self.assertEqual(later['cleanup']['repository'],'VERIFIED_ABSENT')
        self.assertTrue(later['grantsAbsent'])
        self.assertFalse(any(name=='repository_remove' for name,_ in self.ports.calls[before:]))

    def test_preexisting_and_conditional_grants_preserved(self):
        self.ports.members['bucket']=True
        result=self.driver().run();self.assertNotIn(result['status'],('BUILT','BUILD_AWAITING_INDEPENDENT'));self.assertTrue(self.ports.members['bucket'])
        self.assertFalse(any(n.endswith(('_add','_remove')) for n,_ in self.ports.calls))
        with self.assertRaises(c.Stop):b.policy_membership({'bindings':None},t.GRANTS[0][1])
        self.assertEqual(b.policy_membership({'bindings':[{'role':t.GRANTS[0][1],'members':[t.MEMBER],
                         'condition':{'title':'x','expression':'true'}}]},t.GRANTS[0][1]),'CONDITIONAL')
    def test_sdk_tag_resource_names_and_collision(self):
        package='projects/signmons/locations/us-east5/repositories/signmons/packages/signmons-calldesk-backend'
        row={'tag':package+'/tags/old-fixture','version':package+'/versions/sha256:'+'b'*64}
        self.ports.overrides['tags']=[row]
        self.assertEqual(self.driver().run()['status'],'BUILD_AWAITING_INDEPENDENT')
        with tempfile.TemporaryDirectory() as root:
            self.root=Path(root).resolve();self.now=NOW;self.elapsed=0;self.root.chmod(0o700);ports=Ports(self.p,self.archive)
            ports.overrides['tags']=[{**row,'tag':package+'/tags/'+'sa1-'+OP.replace('-','')}]
            self.assertNotEqual(self.driver(ports).run()['status'],'BUILT')
            self.assertFalse(any(n.endswith('_add') for n,_ in ports.calls))

    def test_bad_source_registry_status_and_returned_ids(self):
        cases=[('submit',None),('submit',{'id':'foreign','projectId':'signmons'}),('source',b'bad'),
               ('registry',{}),('poll',{'id':BUILD_ID,'projectId':'foreign'}),
               ('poll',{'id':BUILD_ID,'projectId':'signmons','status':'FAILURE'}),('tags',[{'tag':'unknown','version':None}])]
        for name,value in cases:
            with self.subTest(name=name),tempfile.TemporaryDirectory() as root:
                old=self.root;self.root=Path(root).resolve();self.now=NOW;self.elapsed=0;self.root.chmod(0o700)
                ports=Ports(self.p,self.archive);ports.overrides[name]=value
                r=self.driver(ports).run();self.root=old
                self.assertNotEqual(r['status'],'BUILT');self.assertFalse(any(ports.members.values()))
    def test_concurrent_lock_and_deadline(self):
        d=self.driver();d.lock_entry()
        try:
            with self.assertRaises(c.Stop):self.driver().run()
        finally:d.unlock()
        self.pause(1201)
        with self.assertRaises(c.Stop):self.driver().run()
        self.assertEqual(self.ports.calls,[])
    def test_rollback_and_monotonic_stall(self):
        d=self.driver();self.now-=1
        with self.assertRaises(c.Stop):d.gate()
        self.now=NOW;self.elapsed=2800
        with self.assertRaises(c.Stop):d.gate()
    def test_sigterm_runs_owned_cleanup_and_restores_handler(self):
        handler=signal.getsignal(signal.SIGTERM)
        self.ports.overrides['submit']=lambda:os.kill(os.getpid(),signal.SIGTERM)
        r=self.driver().run()
        self.assertEqual(r['failure'],'INTERRUPTED');self.assertFalse(any(self.ports.members.values()))
        self.assertEqual(signal.getsignal(signal.SIGTERM),handler)
    def test_polling_is_finite_and_cleanup_reserved(self):
        self.ports.overrides['poll']=self.ports.build('WORKING')
        r=self.driver().run()
        self.assertEqual(self.ports.calls.count(('poll',False)),164)
        self.assertEqual(r['status'],'BUILD_UNCONFIRMED');self.assertTrue(r['grantsAbsent'])
        self.assertLessEqual(r['calls'],sum(self.p['limits'].values()))
    def test_native_operation_cannot_move_attempt_to_another_root(self):
        p=copy.deepcopy(self.p);p['execution']='EXTERNAL'
        native=object.__new__(t.NativeTransport);native.p=p;native.mode='run'
        with self.assertRaisesRegex(c.Stop,'BUILD_CANONICAL_ROOT'):b.Build(p,native,self.root)
    def test_preflight_deadline_is_not_extended_by_a_late_response(self):
        def owner():
            self.pause(1201)
            return [{'account':'debynyhan@signmons.com','status':'ACTIVE'}]
        self.ports.overrides['owner']=owner
        r=self.driver().run();self.assertEqual(r['status'],'BUILD_UNCONFIRMED')
        self.assertEqual(self.ports.calls,[('owner',False)])

    def test_interruption_and_journal_failure_cleanup(self):
        self.ports.overrides['submit']=lambda:(_ for _ in ()).throw(KeyboardInterrupt())
        d=self.driver();r=d.run();self.assertEqual(r['failure'],'INTERRUPTED');self.assertFalse(any(self.ports.members.values()))
    def test_persistence_failure_does_not_skip_cleanup(self):
        d=self.driver();original=d.save
        def save():
            if d.j['submitted']:d.persistence=False;raise OSError('PRIVATE_SENTINEL')
            original()
        d.save=save;r=d.run();self.assertIn('PERSISTENCE_UNKNOWN',r['residuals']);self.assertFalse(any(self.ports.members.values()))
    def test_independent_readback_never_removes_later_membership(self):
        self.driver().run();self.ports.members['bucket']=True;self.ports.closed=False
        before=len(self.ports.calls);r=self.driver().closeout()
        self.assertTrue(self.ports.members['bucket']);self.assertEqual(r['cleanup']['bucket'],'UNKNOWN')
        self.assertFalse(any(n.endswith('_remove') or n=='submit' for n,_ in self.ports.calls[before:]))
        with self.assertRaises(FileExistsError):self.driver().closeout()
    def test_cleanup_failure_is_unknown_and_call_budget_shared(self):
        self.ports.fail=('bucket_remove',True);r=self.driver().run()
        self.assertEqual(r['cleanup']['bucket'],'UNKNOWN');count=r['calls'];self.ports.fail=None
        r2=self.driver().closeout();self.assertGreaterEqual(r2['calls'],count)
        self.assertTrue(self.ports.members['bucket']);self.assertEqual(r2['cleanup']['bucket'],'UNKNOWN')
    def test_native_refuses_proof_and_missing_approval_before_process(self):
        with patch.object(t.subprocess,'run',side_effect=AssertionError('native process')), self.assertRaises(c.Stop):
            t.NativeTransport(self.p)
    def test_native_rejects_extra_inventory_without_process(self):
        p=copy.deepcopy(self.p);p['inventory']['arbitrary']=['auth','print-access-token']
        with self.assertRaises(c.Stop):t.validate_plan(p)
    def test_joint_change_preserves_unrelated_rows_and_audits(self):
        self.ports.policy['version']=3
        self.ports.policy['bindings']=[
            {'role':b.LOG_WRITER,'members':['user:prior@example.invalid']},
            {'role':'roles/viewer','members':['user:reader@example.invalid'],
             'condition':{'title':'other','expression':'true'}}]
        before=copy.deepcopy(self.ports.policy)
        def add():
            answer=self.ports.project_write(False)
            self.assertEqual(answer['bindings'][0]['members'],['user:prior@example.invalid',t.MEMBER])
            self.assertEqual(answer['bindings'][-1],{'role':t.QUOTA_ROLE,'members':[t.MEMBER],
                'condition':{'title':'SA1-quota-'+OP,'expression':
                    "request.time >= timestamp('"+iso(NOW)+"') && request.time < timestamp('"+iso(NOW+3480)+"')"}})
            answer['bindings'][0]['members'].reverse()
            answer['bindings'].reverse()
            return answer
        self.ports.overrides['project_add']=add
        self.assertEqual(self.driver().run()['status'],'BUILD_AWAITING_INDEPENDENT')
        self.assertEqual(self.driver().closeout()['status'],'BUILT')
        self.assertEqual(self.ports.policy,dict(before,etag=self.ports.policy['etag']))
        self.assertEqual(self.ports.calls.count(('project_remove',True)),1)
        private=''.join(x.read_text() for x in self.root.glob('*.json'))
        for part in ('prior@example.invalid','allServices','request.time','cmVtb3ZlZA==','123456789123'):
            self.assertNotIn(part,private)

    def test_invalid_role_identity_service_and_policy_stop_before_grants(self):
        cases=[('quota_role',dict(self.ports.role,**bad)) for bad in (
            {'includedPermissions':[t.QUOTA_PERMISSION,'extra']},{'stage':'BETA'},{'deleted':True},{'etag':''})]
        cases.extend([('quota_account',{'email':t.IDENTITY}),('quota_service',{'enabled':False}),
                      ('quota_explanation',{'state':'UNKNOWN'}),('project_policy',{'etag':None}),
                      ('project_policy',dict(self.ports.policy,bindings=[{'role':t.QUOTA_ROLE,'members':['other']}]))])
        for name,value in cases:
            with self.subTest(name=name,value=value), tempfile.TemporaryDirectory() as folder:
                self.root=Path(folder).resolve()
                ports=Ports(self.p,self.archive);ports.overrides[name]=value
                result=self.driver(ports).run()
                self.assertEqual(result['status'],'BUILD_UNCONFIRMED')
                self.assertFalse(any(n.endswith('_add') for n,_ in ports.calls))

    def test_two_matching_reads_required_before_project_edit(self):
        reads=iter([self.ports.policy,dict(self.ports.policy,etag='YQ==')])
        self.ports.overrides['project_policy']=lambda:next(reads)
        result=self.driver().run()
        self.assertEqual(result['status'],'BUILD_UNCONFIRMED')
        self.assertNotIn(('project_add',False),self.ports.calls)
        self.assertFalse(any(self.ports.members.values()))

    def test_lost_or_partial_project_write_never_replays_or_infers_ownership(self):
        for case in ('lost_add','wrong_ack','lost_remove','same_etag','drift_after_ack','journal_failure'):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as folder:
                self.root=Path(folder).resolve();self.elapsed=0;self.now=NOW
                ports=Ports(self.p,self.archive)
                def write():
                    previous=ports.policy['etag']
                    answer=ports.project_write(case=='lost_remove')
                    if case.startswith('lost'):raise TimeoutError()
                    if case=='wrong_ack':answer['bindings'].pop()
                    if case=='same_etag':answer['etag']=previous
                    if case=='drift_after_ack':ports.policy['etag']='YWJj'
                    return answer
                ports.overrides['project_remove' if case=='lost_remove' else 'project_add']=write
                driver=self.driver(ports)
                if case=='journal_failure':
                    save=driver.save
                    def fail_save():
                        if driver.j['projectGrantSha256']:raise OSError()
                        save()
                    driver.save=fail_save
                result=driver.run()
                self.assertEqual(result['cleanup']['project'],'UNKNOWN')
                self.assertFalse(ports.members['bucket'] or ports.members['repository'])
                later=self.driver(ports).closeout()
                self.assertEqual(later['cleanup']['project'],'UNKNOWN')
                self.assertEqual(ports.calls.count(('project_remove',True)),int(case=='lost_remove'))
                self.assertEqual(ports.calls.count(('project_add',False)),1)
                if case!='lost_remove':self.assertNotIn(('upload',False),ports.calls)

    def test_restart_requires_full_policy_etag_and_role_match(self):
        for case in ('unchanged','etag','audit','membership','role','missing_proof','after_cleanup'):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as folder:
                self.root=Path(folder).resolve();self.elapsed=0;self.now=NOW
                ports=Ports(self.p,self.archive);driver=self.driver(ports)
                if case!='after_cleanup':driver.cleanup=lambda:None
                driver.run()
                if case in ('etag','after_cleanup'):ports.policy['etag']='bGF0ZXI='
                if case=='audit':ports.policy['auditConfigs']=[]
                if case=='membership':ports.policy['bindings'][-1]['members'].append('user:other@example.invalid')
                if case=='role':ports.role['etag']='bGF0ZXI='
                if case=='missing_proof':driver.j['projectGrantSha256']=None;driver.save()
                count=len(ports.calls)
                result=self.driver(ports,mode='closeout').closeout()
                self.assertEqual(result['status']=='BUILT',case=='unchanged')
                self.assertEqual(('project_remove',True) in ports.calls[count:],case=='unchanged')
                self.assertEqual(result['cleanup']['project']=='UNKNOWN',case!='unchanged')
                self.assertFalse(ports.members['bucket'] or ports.members['repository'])

    def test_effective_permissions_and_lifetime_gate_precede_upload(self):
        for case in ('omitted','quota_missing','late','extra','denied'):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as folder:
                self.root=Path(folder).resolve();self.elapsed=0;self.now=NOW
                ports=Ports(self.p,self.archive)
                def permissions():
                    if ports.calls.count(('principal_permissions',False))==1:
                        return {'permissions':['artifactregistry.repositories.uploadArtifacts',
                                               'artifactregistry.repositories.downloadArtifacts']}
                    if case=='late':self.pause(540)
                    if case=='denied':raise c.Stop('HTTP_REFUSED')
                    if case=='omitted':return {}
                    values=['logging.logEntries.create',t.QUOTA_PERMISSION]
                    if case=='quota_missing':values.pop()
                    if case=='extra':values.append('extra')
                    return {'permissions':values}
                ports.overrides['principal_permissions']=permissions
                result=self.driver(ports).run()
                self.assertTrue(result['grantsAbsent'])
                self.assertEqual(ports.calls.count(('principal_permissions',False)),2)
                self.assertFalse(any(n in ('upload','submit') for n,_ in ports.calls))

    def test_elapsed_poll_targets_cover_queue_and_runtime_with_latency(self):
        observations=[]
        def poll():
            observations.append(self.elapsed)
            self.pause(3)
            return self.ports.build('SUCCESS' if observations[-1]-420>=1320 else 'WORKING')
        self.ports.overrides['poll']=poll
        self.assertEqual(self.driver().run()['status'],'BUILD_AWAITING_INDEPENDENT')
        self.assertGreaterEqual(observations[-2] - 420, 1320)
        self.assertLess(observations[-3] - 420, 1320)
        for ordinal, elapsed in enumerate(observations[:-1]):
            self.assertAlmostEqual(elapsed, 420 + ordinal * 1336 / 163)
        self.assertEqual(self.driver().closeout()['status'],'BUILT')
        self.assertNotIn(('cancel',True),self.ports.calls)

    def test_slow_poll_stops_at_work_deadline_with_owned_cancel_only(self):
        def slow():
            self.pause(10)
            return self.ports.build('WORKING')
        def late_submit():
            self.pause(779)
            return {'name':'projects/signmons/locations/global/operations/test','metadata':{
                '@type':'type.googleapis.com/google.devtools.cloudbuild.v1.BuildOperationMetadata',
                'build':self.ports.build('QUEUED')}}
        self.ports.overrides={'poll':slow,'submit':late_submit}
        result=self.driver().run()
        self.assertLess(self.ports.calls.count(('poll',False)),164)
        self.assertEqual(self.ports.calls.count(('cancel',True)),1)
        self.assertEqual(result['status'],'BUILD_UNCONFIRMED')
        self.assertTrue(result['grantsAbsent'])

    def test_native_joint_project_and_explanation_wire(self):
        p=copy.deepcopy(self.p);p['execution']='EXTERNAL'
        wire=[]
        def http(method,url,body,headers,deadline,limit=1048576):
            data=json.loads(body) if body else None
            wire.append((method,url,data,headers))
            if url.endswith(':getIamPolicy'):
                self.assertEqual(data,{'options':{'requestedPolicyVersion':3}})
                value=self.ports.policy
            elif url.endswith(':setIamPolicy'):
                self.assertEqual(data['updateMask'],'bindings,etag')
                self.assertEqual(data['policy']['etag'],self.ports.policy['etag'])
                self.assertEqual(data['policy']['version'],3)
                self.assertEqual(data['policy']['auditConfigs'],self.ports.policy['auditConfigs'])
                self.assertEqual(len(data['policy']['bindings']),0 if self.ports.members['project'] else 2)
                value=self.ports.project_write(self.ports.members['project'])
                self.assertEqual(value,dict(data['policy'],etag=value['etag']))
            elif url.endswith(':troubleshoot'):
                self.assertEqual(data['accessTuple']['principal'],t.IDENTITY)
                self.assertEqual(data['accessTuple']['permission'],t.QUOTA_PERMISSION)
                self.assertEqual(headers['X-Goog-FieldMask'],t.EXPLANATION_FIELDS)
                value={'accessTuple':data['accessTuple'],'overallAccessState':'CANNOT_ACCESS',
                       'allowPolicyExplanation':{'allowAccessState':'ALLOW_ACCESS_STATE_NOT_GRANTED'},
                       'denyPolicyExplanation':{'denyAccessState':'DENY_ACCESS_STATE_NOT_DENIED',
                                                'permissionDeniable':True}}
                if len(wire)>2:value['denyPolicyExplanation'].pop('permissionDeniable')
            else:
                self.assertIn('/services/policytroubleshooter.googleapis.com?fields=name,state',url)
                value={'name':'projects/123456789012/services/policytroubleshooter.googleapis.com','state':'ENABLED'}
            return 200,{},c.canonical(value).encode()
        with patch.object(t,'authorize_native',return_value=c.validate_stage(p)),patch.object(time,'time',return_value=NOW), \
             patch.object(launch,'canonical_root',return_value=self.root),patch.object(artifact,'prepared_upload',return_value=upload_fixture()), \
             patch.object(t,'bounded_http',side_effect=http):
            native=t.NativeTransport(p)
            op=launch.Operation(p,native,self.root,clock=time.time,monotonic=time.monotonic,pause=time.sleep)
            self.addCleanup(op.close)
            op.start({});native.owner_token='SYNTHETIC_OWNER_TOKEN_1234567890'
            native.context['number']='123456789012'
            self.assertEqual(op.call('quota_service'),{'enabled':True})
            self.assertEqual(op.call('quota_explanation'),{'state':'MISSING_ALLOW_NO_DENY'})
            with self.assertRaisesRegex(c.Stop,'QUOTA_ACCESS_UNKNOWN'):op.call('quota_explanation')
            for removing in (False,True):
                old=op.call('project_policy',cleanup=removing)
                op.j['projectGrantSha256' if removing else 'projectBeforeSha256']=b.project_stamp(old)
                if not removing:
                    with self.assertRaisesRegex(c.Stop, 'BUILD_PREFLIGHT_REQUIRED'):
                        op.call('project_add')
                # Isolate serialization after testing refusal on the generic driver.
                with patch.object(op, 'require_preflight', return_value=None):
                    ack=op.call('project_remove' if removing else 'project_add',cleanup=removing)
                self.assertEqual(ack,op.call('project_policy',cleanup=removing))
            self.assertFalse(self.ports.members['project'])
            self.assertEqual(len(wire),9)
            for method,url,_,headers in wire[3:]:
                self.assertEqual(method,'POST')
                self.assertTrue(url.startswith('https://cloudresourcemanager.googleapis.com/v1/projects/signmons:'))
                self.assertEqual(headers['Authorization'],'Bearer '+native.owner_token)

    def test_owner_refresh_has_no_capture_and_cannot_repeat(self):
        from types import SimpleNamespace
        vector=self.p['inventory']['owner_refresh']
        self.assertEqual(vector['args'],['config','config-helper','--account='+c.OWNER,
                                         '--min-expiry=3570s','--format=json','--quiet','--verbosity=none'])
        self.assertEqual(t.owned_process([sys.executable,'-I','-B','-c','print("PRIVATE_SENTINEL")'],
                                        time.monotonic()+3,{},discard_output=True),b'')
        native=object.__new__(t.NativeTransport)
        native.p=self.p;native.active=('owner_refresh',{});native.mode='run'
        native.times=c.validate_stage(self.p);native.counts={'cli':0};native.context={}
        with patch.object(native,'clock_gate',return_value=NOW),patch.object(native,'environment',return_value={}), \
             patch.object(t,'load',return_value=SimpleNamespace(local_environment_gate=lambda:None)), \
             patch.object(t,'owned_process',return_value=b'PRIVATE_SENTINEL') as helper:
            self.assertEqual(native._dispatch('owner_refresh',{},NOW+45),{'completed':True})
            self.assertTrue(helper.call_args.kwargs['discard_output'])
            self.assertEqual(helper.call_args.args[0],[t.GCLOUD,*vector['args']])
        driver=self.driver()
        driver.call('owner_refresh')
        with self.assertRaises(c.Stop):driver.call('owner_refresh')
        with self.assertRaises(c.Stop):driver.call('owner_refresh',cleanup=True)
        self.assertEqual(self.ports.calls,[('owner_refresh',False)])

    def test_cleanup_review_is_not_a_future_credential_claim(self):
        p = dict(self.p, execution='EXTERNAL')
        review = dict(visibility='COMPLETE_ALLOW_DENY_NO_CONFLICT',
                      cleanup='REQUIRE_VERIFICATION_BEFORE_GRANTS', cleanupAuthorityReviewed=True,
                      role=t.QUOTA_ROLE, principal=t.MEMBER, accountIdSha256=t.ACCOUNT_PIN,
                      quotaStart=p['window']['start'], quotaEnd=p['window']['purgeEnd'], ownerRefreshOnce=True)
        approval = dict(owner=p['owner'], decision='APPROVE_EXACT_SA1_BUILD', externalActionAuthorized=True,
                        operationId=OP, scopeSha256=c.digest({k:v for k,v in p.items() if k!='decision'}))

        def check(fields, phase):
            data = c.canonical(dict(approval, coordinatedReview=fields)).encode()
            ref = dict(commit='0'*40, path='APP013_P08_SA1_TEST.json', sha256=c.digest(data))
            # Stop at the first source check. The local integration replay also validates all pins.
            with patch.object(c, 'read_receipt', return_value=data), \
                 patch.object(c, 'verify_local', side_effect=c.Stop('SOURCE_BOUNDARY')):
                t.authorize_native(dict(p, decision=ref), phase)

        old = dict(review, cleanup='VERIFIED_THROUGH_PURGE')
        del old['cleanupAuthorityReviewed']
        for phase in ('run','closeout'):
            with self.assertRaisesRegex(c.Stop, 'SOURCE_BOUNDARY'):
                check(review, phase)
            for bad in [old, dict(review, cleanupAuthorityReviewed=1), dict(review, visibility='UNKNOWN'),
                        dict(review, cleanup='VERIFIED_THROUGH_PURGE'), dict(review, quotaEnd=iso(NOW+1)),
                        *({k:v for k,v in review.items() if k != field} for field in review)]:
                with self.subTest(phase=phase, keys=list(bad)), self.assertRaisesRegex(c.Stop, 'BUILD_OWNER_APPROVAL'):
                    check(bad, phase)

    def test_preflight_proof_precedes_intents_and_cannot_be_reused(self):
        driver = self.driver()
        seen = []
        original = driver.save
        def observe():
            original()
            if driver.j.get('preflight') and not driver.j['intents']:
                seen.append(driver.read(self.root/'journal.json')['preflight'])
                self.assertEqual(self.ports.calls.count(('owner_permissions', False)), 4)
                self.assertFalse(any(n.endswith('_add') for n,_ in self.ports.calls))
        driver.save = observe
        self.assertEqual(driver.run()['status'], 'BUILD_AWAITING_INDEPENDENT')
        self.assertEqual(seen, [dict(operationId=OP, planSha256=c.digest(self.p),
                                   permissionSetsSha256=c.digest(t.PERMISSIONS),
                                   credentialVerifiedPast=iso(NOW+3480), submissionCutoff=iso(NOW+1200))])
        fresh = self.driver()
        fresh.j = driver.j
        with self.assertRaisesRegex(c.Stop, 'BUILD_PREFLIGHT_REQUIRED'):
            fresh.call('bucket_add')
        self.assertEqual(self.driver(mode='closeout').closeout()['status'], 'BUILT')

    def test_preflight_refuses_unproven_forward_calls(self):
        driver = self.driver()
        for name in ('bucket_add','repository_add','project_add','build_token','upload','submit'):
            with self.subTest(name=name), self.assertRaisesRegex(c.Stop, 'BUILD_PREFLIGHT_REQUIRED'):
                driver.call(name)
        self.assertEqual(self.ports.calls, [])
        self.assertEqual(list(self.root.glob('call-*.json')), [])

    def test_preflight_evidence_must_survive_before_intent(self):
        for case in ('missing','foreign','short','permissions','plan','attempt','interrupted','late','write_error'):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as folder:
                self.root = Path(folder).resolve()
                self.now, self.elapsed = NOW, 0
                ports = Ports(self.p, self.archive)
                driver = self.driver(ports)
                save = driver.save
                def fault():
                    save()
                    if driver.j.get('preflight') and not driver.j['failure']:
                        if case == 'interrupted':
                            raise KeyboardInterrupt()
                        if case == 'write_error':
                            raise OSError('PRIVATE_SENTINEL')
                        if case == 'late':
                            return self.pause(450)
                        path = self.root/('attempt.json' if case == 'attempt' else 'journal.json')
                        record = driver.read(path)
                        if case == 'missing':
                            del record['preflight']
                        elif case == 'attempt':
                            record['operationId'] = BUILD_ID
                        else:
                            field = dict(foreign='operationId', short='credentialVerifiedPast',
                                         permissions='permissionSetsSha256', plan='planSha256')[case]
                            record['preflight'][field] = '0'*64
                        driver.disk.atomic(path, record)
                driver.save = fault
                self.assertEqual(driver.run()['status'], 'BUILD_UNCONFIRMED')
                self.assertEqual(driver.j['intents'], [])
                self.assertFalse(any(n.endswith(('_add','_remove')) or n in ('build_token','upload','submit')
                                     for n,_ in ports.calls))

    def test_cleanup_after_interruption_with_damaged_preflight_proof(self):
        for case in ('intact','lost','conflict'):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as folder:
                self.root = Path(folder).resolve()
                self.now, self.elapsed = NOW, 0
                ports = Ports(self.p, self.archive)
                driver = self.driver(ports)
                ports.overrides['build_token'] = lambda: (_ for _ in ()).throw(KeyboardInterrupt())
                with patch.object(driver, 'cleanup', side_effect=KeyboardInterrupt), self.assertRaises(KeyboardInterrupt):
                    driver.run()
                self.assertTrue(all(ports.members.values()))
                path = self.root/'journal.json'
                journal = driver.read(path)
                if case == 'lost':
                    del journal['preflight']
                if case == 'conflict':
                    journal['preflight']['planSha256'] = '0'*64
                driver.disk.atomic(path, journal)
                result = self.driver(ports, mode='closeout').closeout()
                self.assertEqual(result['status'], 'BUILD_UNCONFIRMED')
                self.assertEqual(result['residuals'], [] if case == 'intact' else ['PREFLIGHT_UNCONFIRMED'])
                self.assertTrue(result['grantsAbsent'])
                self.assertFalse(any(ports.members.values()))
                self.assertEqual(ports.calls.count(('owner_refresh',False)), 1)
                self.assertNotIn(('upload',False), ports.calls)

    def test_legacy_decision_cannot_authorize_coordinated_build(self):
        p=copy.deepcopy(self.p);p['execution']='EXTERNAL'
        prior={'owner':'Debynyhan Banks','decision':'APPROVE_EXACT_SA1_BUILD','externalActionAuthorized':True,
               'operationId':p['operationId'],'scopeSha256':c.digest({k:v for k,v in p.items() if k!='decision'})}
        raw=c.canonical(prior).encode()
        with patch.object(c,'receipt_reference',return_value={'sha256':c.digest(raw)}), \
             patch.object(c,'read_receipt',return_value=raw),self.assertRaisesRegex(c.Stop,'BUILD_OWNER_APPROVAL'):
            t.authorize_native(p,'run')

    def test_native_fixed_upload_and_build_request_boundary(self):
        p=copy.deepcopy(self.p);p['execution']='EXTERNAL';wire=[]
        def http(method,url,body,headers,deadline,limit=1048576):
            wire.append((method,url,body,headers));return 200,{},b'{}'
        with patch.object(t,'authorize_native',return_value=c.validate_stage(p)),patch.object(time,'time',return_value=NOW), \
             patch.object(launch,'canonical_root',return_value=self.root),patch.object(artifact,'prepared_upload',return_value=upload_fixture()), \
             patch.object(t,'bounded_http',side_effect=http):
            native=t.NativeTransport(p);op=launch.Operation(p,native,self.root,clock=time.time,monotonic=time.monotonic,pause=time.sleep)
            op.start({});native.owner_token='SYNTHETIC_OWNER_TOKEN_1234567890'
            with self.assertRaisesRegex(c.Stop, 'BUILD_PREFLIGHT_REQUIRED'):
                op.call('upload')
            self.assertFalse(wire)
            # Only the wire fixture may stand in for the separate Build state machine.
            with patch.object(op, 'require_preflight', return_value=None):
                op.call('upload');op.call('submit',{'generation':'123'})
            self.assertEqual(wire[0][0],'POST');self.assertIn('ifGenerationMatch=0',wire[0][1]);self.assertEqual(wire[0][2],self.archive)
            self.assertEqual(json.loads(wire[1][2]),artifact.build_request(OP,INPUTS,'123'))
            self.assertTrue(wire[1][1].startswith('https://cloudbuild.googleapis.com/v1/projects/signmons/locations/global/builds?'))
            self.assertFalse(any(url.endswith('/b') for _,url,_,_ in wire))
            with patch.object(op, 'require_preflight', return_value=None), self.assertRaisesRegex(c.Stop, 'MUTATION_CONSUMED'):
                op.call('upload')
            with self.assertRaises(c.Stop):op.call('poll',{'buildId':BUILD_ID,'url':'https://evil.invalid'})
            with self.assertRaises(c.Stop):native._request('POST','https://storage.googleapis.com/storage/v1/b',{},time.monotonic()+1)
            self.assertEqual(len(wire),2);op.close();self.assertIsNone(native.upload_bytes)
    def test_uncertain_create_empty_or_ambiguous_reconciliation_consumed(self):
        for response in ({'builds':[]},{'builds':[self.ports.build(),self.ports.build()]},{'nextPageToken':'next'}):
            with self.subTest(response=response.keys()),tempfile.TemporaryDirectory() as root:
                self.root=Path(root).resolve();self.now=NOW;self.elapsed=0;ports=Ports(self.p,self.archive);ports.overrides['submit']=None;ports.overrides['reconcile']=response
                result=self.driver(ports).run();self.assertIn('PROVIDER_TERMINAL_UNKNOWN',result['residuals'])
                result=self.driver(ports).closeout();self.assertIn('PROVIDER_TERMINAL_UNKNOWN',result['residuals'])
                self.assertLessEqual(sum(n=='reconcile' for n,_ in ports.calls),3);self.assertEqual(ports.calls.count(('submit',False)),1)
    def test_builder_source_generation_and_request_drift_refused(self):
        for field in ('source','steps','timeout','queueTtl','serviceAccount','results','createTime'):
            with self.subTest(field=field),tempfile.TemporaryDirectory() as root:
                self.root=Path(root).resolve();self.now=NOW;self.elapsed=0;ports=Ports(self.p,self.archive);raw=ports.build();raw[field]={} if field in ('source','results') else [] if field=='steps' else 'foreign'
                ports.overrides['poll']=raw;self.assertEqual(self.driver(ports).run()['status'],'BUILD_UNCONFIRMED')
    def test_insufficient_shared_budget_refuses_before_dispatch(self):
        for kind in ('cli','https','cache'):
            p=copy.deepcopy(self.p);p['limits'][kind]=1
            with self.assertRaisesRegex(c.Stop,'STAGE_BRANCH_BUDGET'):t.validate_plan(p)

    def test_credential_coverage_before_mutation_and_independent_read_is_reserved(self):
        normal=self.driver().run();self.assertEqual(normal['status'],'BUILD_AWAITING_INDEPENDENT')
        self.assertEqual(self.ports.calls[:4],[('owner',False),('owner_refresh',False),('owner_token',False),('cache',False)])
        self.assertEqual(normal['counts']['cache'],1)
        before=len(self.ports.calls);independent=self.driver(mode='closeout')
        result=independent.closeout();self.assertEqual(result['status'],'BUILT')
        self.assertEqual(self.ports.calls[before:before+3],[('owner',True),('owner_token',True),('cache',True)])
        self.assertEqual(result['counts']['cache'],2)
        count=len(self.ports.calls)
        with self.assertRaises(c.Stop):independent.call('cache',cleanup=True)
        self.assertEqual(len(self.ports.calls),count)

    def test_missing_invalid_or_failed_coverage_cannot_create_build_resources(self):
        for value in (None,{'horizonVerified':False},{'horizonVerified':1},RuntimeError('PRIVATE_SENTINEL'),KeyboardInterrupt()):
            with self.subTest(value=type(value).__name__),tempfile.TemporaryDirectory() as folder:
                self.root=Path(folder).resolve();self.now=NOW;self.elapsed=0
                ports=Ports(self.p,self.archive)
                ports.overrides['cache']=(lambda value=value:(_ for _ in ()).throw(value)) if isinstance(value,BaseException) else value
                result=self.driver(ports).run();self.assertEqual(result['status'],'BUILD_UNCONFIRMED')
                self.assertEqual(result['counts']['cache'],1);self.assertFalse(any(ports.members.values()))
                self.assertFalse(any(n.endswith(('_add','_remove')) or n in ('upload','submit','build_token') for n,_ in ports.calls))
                self.assertNotIn('PRIVATE_SENTINEL',''.join(x.read_text() for x in self.root.glob('*.json')))

    def test_failed_independent_coverage_is_consumed_without_cleanup_dispatch(self):
        d=self.driver();d.cleanup=lambda:{'status':'INERT_SKIP_NORMAL_FOR_RECOVERY_TEST'};d.run()
        self.assertTrue(all(self.ports.members.values()));before=len(self.ports.calls)
        self.ports.fail=('cache',True)
        with self.assertRaises(RuntimeError):self.driver(mode='closeout').closeout()
        self.assertEqual(self.ports.calls[before:],[('owner',True),('owner_token',True),('cache',True)])
        self.assertTrue(all(self.ports.members.values()));self.assertTrue((self.root/'independent-attempt.json').exists())
        self.assertFalse((self.root/'independent-result.json').exists())
        self.ports.fail=None
        with self.assertRaises(FileExistsError):self.driver(mode='closeout').closeout()

    def test_cache_phase_boundaries_are_durable_even_without_forward_cache(self):
        d=self.driver();d.start({})
        with self.assertRaisesRegex(c.Stop,'CACHE_PHASE_CONSUMED'):d.call('cache',cleanup=True)
        d.close();independent=self.driver(mode='closeout');independent.resume()
        self.assertEqual(independent.call('cache',cleanup=True),{'horizonVerified':True})
        with self.assertRaisesRegex(c.Stop,'CACHE_PHASE_CONSUMED'):independent.call('cache',cleanup=True)
        independent.close();again=self.driver(mode='closeout')
        with self.assertRaisesRegex(c.Stop,'CACHE_PHASE_CONSUMED'):again.call('cache',cleanup=True)
        again.close()
    def test_explicit_stage_and_owned_purge_after_admission_closes(self):
        launch.validate(self.p,'BUILD');launch.validate(self.p,'BUILD_CLOSEOUT')
        with self.assertRaises(c.Stop):launch.validate(self.p,'DEPLOY')
        d=self.driver();d.start({});d.close()
        with patch.object(launch,'canonical_root',return_value=self.root):
            with self.assertRaises(c.Stop):launch.purge(self.p,self.root,clock=lambda:NOW)
            foreign=self.root/'foreign';foreign.write_text('preserve')
            with self.assertRaises(c.Stop):launch.purge(self.p,self.root,clock=lambda:NOW+3400)
            self.assertEqual(foreign.read_text(),'preserve');foreign.unlink()
            interrupted=self.root/'journal.tmp';interrupted.write_bytes(b'{"partial":');interrupted.chmod(0o600)
            launch.purge(self.p,self.root,clock=lambda:NOW+3400)
            self.assertFalse(self.root.exists())
        self.root.mkdir(mode=0o700);self.now=NOW+3400
        with self.assertRaises(c.Stop):self.driver().start({})


class ProcessTests(unittest.TestCase):
    def test_http_dripping_or_slow_close_stays_inside_original_deadline(self):
        class Response:
            code=200;headers={}
            def read(self,limit):return b'{}'
            def close(self):pass
        for phase in ('read','close'):
            response=Response();setattr(response,phase,lambda *a:time.sleep(.3))
            opener=type('Opener',(),{'open':lambda *a,**kw:response})()
            start=time.monotonic()
            with patch.object(t.urllib.request,'build_opener',return_value=opener),self.assertRaises(Exception):
                t.bounded_http('GET','https://fixture.invalid',None,{},start+.12)
            self.assertLess(time.monotonic()-start,.2)
    def test_bounded_local_process_success_and_invalid_output(self):
        raw=t.owned_process([sys.executable,'-I','-B','-c','print("{}")'],time.monotonic()+3,{})
        self.assertEqual(c.strict_json(raw),{})
        for code in ('import time;time.sleep(5)','print("x"*10000)','import sys;sys.stderr.write("PRIVATE_SENTINEL");sys.exit(1)'):
            started=time.monotonic()
            with self.subTest(code=code),self.assertRaises((c.Stop,subprocess.TimeoutExpired)):
                t.owned_process([sys.executable,'-I','-B','-c',code],time.monotonic()+.2,{},1024)
            self.assertLess(time.monotonic()-started,.3)


if __name__=='__main__':unittest.main()
