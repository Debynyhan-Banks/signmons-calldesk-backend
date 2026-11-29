"""Local proof only: no provider executable, credentials, SQL or browser."""
import copy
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
from unittest.mock import patch

import contract as c
import artifact
import build as b
import transport as t
import deployment

OP = '11111111-2222-4333-8444-555555555555'
BUILD_ID = '22222222-3333-4444-8555-666666666666'
JOB = '33333333-4444-4555-8666-777777777777'
NOW = 1795950000
IMAGE = c.IMAGE_PREFIX + '@sha256:' + 'a' * 64


def iso(value):
    return dt.datetime.fromtimestamp(value, dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def release_fixture(operation=OP, job=JOB, start=NOW, end=NOW+2400):
    raw = (c.APP/'p08-key-correction-20261110/candidate.json').read_bytes()
    base = json.loads(raw)
    scope = {'version': 1, 'operationId': operation, 'jobId': job,
             'revision': 'signmons-calldesk-staging-sa1' + operation.replace('-', '')[:12],
             'notBefore': iso(start), 'expiresAt': iso(end)}
    common = {'sourceCommit': artifact.SOURCE, 'archiveSha256': artifact.SHA256, 'image': IMAGE}
    receipts = {}
    for kind, extra in [('BUILD', {'status': 'BUILT', 'sourceVerified': True, 'registryDigestVerified': True, 'grantsAbsent': True}),
                        ('DEPLOY', {'status': 'DEPLOYED_RETIRED', 'revision': scope['revision'], 'scopeSha256': c.digest(scope),
                                    'readyObserved': True, 'independentRetirementVerified': True})]:
        receipts[f'APP013_P08_SA1_{kind}_FIXTURE.json'] = c.canonical(common | extra | {'operationId': BUILD_ID, 'execution': 'EXTERNAL'}).encode()
    def ref(kind):
        name = f'APP013_P08_SA1_{kind}_FIXTURE.json'
        return {'commit': '1'*40, 'path': name, 'sha256': c.digest(receipts[name])}
    value = common | {'version': 1, 'status': 'ADOPTED', 'baseBindingSha256': c.digest(raw),
                      'revision': scope['revision'], 'scope': scope, 'buildReceipt': ref('BUILD'), 'deployReceipt': ref('DEPLOY')}
    return value, base, c.digest(raw), lambda reference: receipts[reference['path']]


def plan():
    p = {'version': 1, 'execution': 'PROOF_ONLY', 'owner': 'Debynyhan Banks', 'operationId': OP,
         'sourceCommit': artifact.SOURCE, 'toolCommit': '0'*40,
         'sourceManifestSha256': c.digest((c.HERE/'source-manifest.json').read_bytes()),
         'archiveSha256': artifact.SHA256, 'configSha256': t.CONFIG,
         'archivePath': '/private/tmp/sa1-proof/source.tar.gz', 'configPath': '/private/tmp/sa1-proof/build.yaml',
         'tag': 'sa1-'+OP.replace('-', ''), 'machine': 'e2-highcpu-8', 'providerTimeoutSeconds': 1200,
         'window': {k: iso(NOW + delta) for k, delta in [('start', -10), ('cutoff', 120), ('workEnd', 1500), ('cleanupEnd', 1800)]},
         'allowanceUsd': 1, 'maxCalls': 60, 'maxPolls': 3, 'pollSeconds': 1,
         'qualification': None, 'sdkReview': None, 'decision': None}
    p['inventory'] = t.vectors(p)
    return p


class Ports:
    proof = True
    def __init__(self, p, archive):
        self.p = p; self.archive = archive; self.members = {k: False for k, _ in t.GRANTS}
        self.calls = []; self.overrides = {}; self.fail = None; self.closed = False
    def call(self, name, variables, deadline, cleanup):
        self.calls.append((name, cleanup))
        if self.fail == (name, cleanup):
            raise RuntimeError('PRIVATE_SENTINEL')
        if name in self.overrides:
            value = self.overrides[name]
            return value() if callable(value) else copy.deepcopy(value)
        for kind, role in t.GRANTS:
            if name == kind+'_policy':
                return {'bindings': [{'role': role, 'members': [t.MEMBER]}] if self.members[kind] else []}
            if name == kind+'_add':
                self.members[kind] = True; return {}
            if name == kind+'_remove':
                self.members[kind] = False; return {}
        return {'owner': [{'account':'debynyhan@signmons.com', 'status':'ACTIVE'}],
                'identity': {'email':t.IDENTITY, 'disabled':False}, 'bucket':{'name':'signmons_cloudbuild'},
                'repository':{'name':'projects/signmons/locations/us-east5/repositories/signmons','format':'DOCKER'},
                'tags':[], 'submit':{'id':BUILD_ID, 'projectId':'signmons'},
                'poll':{'id':BUILD_ID, 'projectId':'signmons', 'status':'SUCCESS',
                        'images':[c.IMAGE_PREFIX+':'+self.p['tag']],
                        'serviceAccount':'projects/signmons/serviceAccounts/'+t.IDENTITY,
                        'results':{'images':[{'name':c.IMAGE_PREFIX+':'+self.p['tag'],'digest':'sha256:'+'a'*64}]},
                        'sourceProvenance':{'resolvedStorageSource':{'bucket':'signmons_cloudbuild','object':'source/fixture.gz','generation':'123'}}},
                'source':self.archive, 'registry':{'image_summary':{'fully_qualified_digest':IMAGE,'digest':'sha256:'+'a'*64}}}[name]
    def close(self):
        self.closed = True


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
        for raw in (b'{"x":1,"x":2}',b'{"x":NaN}',b'\xff',b'{'*131073):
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
        cls.archive=artifact.reconstruct()
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name).resolve();self.root.chmod(0o700)
        self.p=plan();self.ports=Ports(self.p,self.archive);self.now=NOW;self.elapsed=0
    def driver(self,ports=None):
        return b.Build(self.p,ports or self.ports,self.root,clock=lambda:self.now,
                       monotonic=lambda:self.elapsed,pause=self.pause)
    def pause(self,seconds):self.now+=seconds;self.elapsed+=seconds
    def test_archive_exact_and_repeatable(self):
        self.assertEqual(c.digest(self.archive),artifact.SHA256)
        self.assertEqual(artifact.reconstruct(),self.archive)
    def test_archive_rejects_link_traversal_or_blob_drift(self):
        original=json.loads((c.HERE/'build-inputs.json').read_text())
        for field,value in [('mode',0o120777),('gitBlob','0'*40),('sha256','0'*64)]:
            bad=copy.deepcopy(original);bad['files']['Dockerfile'][field]=value
            with self.subTest(field=field),self.assertRaises(c.Stop):artifact.reconstruct(manifest=bad)
        bad=copy.deepcopy(original);bad['files']['../Dockerfile']=bad['files'].pop('Dockerfile')
        with self.assertRaises(c.Stop):artifact.reconstruct(manifest=bad)
    def test_success_one_submission_cleanup_and_receipt(self):
        d=self.driver();r=d.run();self.assertEqual(r['status'],'BUILT');self.assertTrue(r['grantsAbsent'])
        self.assertFalse(any(self.ports.members.values()));self.assertEqual(self.ports.calls.count(('submit',False)),1)
        with self.assertRaises(c.Stop):d.adoption_receipt(r)
        with self.assertRaises(FileExistsError):self.driver().run()
        self.assertEqual(self.ports.calls.count(('submit',False)),1)
    def test_all_command_failures_contain_and_never_retry(self):
        names=list(t.vectors(self.p))
        for name in names:
            for cleanup in ([True] if name.endswith('_remove') else [False]):
                with self.subTest(name=name),tempfile.TemporaryDirectory() as root:
                    old=self.root;self.root=Path(root).resolve();self.root.chmod(0o700)
                    ports=Ports(self.p,self.archive);ports.fail=(name,cleanup)
                    result=self.driver(ports).run();self.root=old
                    self.assertLessEqual(ports.calls.count(('submit',False)),1)
                    self.assertNotEqual(result['status'],'BUILT')
                    self.assertNotIn('PRIVATE_SENTINEL',''.join(p.read_text() for p in Path(root).glob('*.json')))
                    for kind in ports.members:
                        if name!=kind+'_remove':self.assertFalse(ports.members[kind])
    def test_preexisting_and_conditional_grants_preserved(self):
        self.ports.members['bucket']=True
        result=self.driver().run();self.assertNotEqual(result['status'],'BUILT');self.assertTrue(self.ports.members['bucket'])
        self.assertFalse(any(n.endswith(('_add','_remove')) for n,_ in self.ports.calls))
        with self.assertRaises(c.Stop):b.policy_membership({'bindings':None},t.GRANTS[0][1])
        self.assertEqual(b.policy_membership({'bindings':[{'role':t.GRANTS[0][1],'members':[t.MEMBER],
                         'condition':{'title':'x','expression':'true'}}]},t.GRANTS[0][1]),'CONDITIONAL')
    def test_sdk_tag_resource_names_and_collision(self):
        package='projects/signmons/locations/us-east5/repositories/signmons/packages/signmons-calldesk-backend'
        row={'tag':package+'/tags/old-fixture','version':package+'/versions/sha256:'+'b'*64}
        self.ports.overrides['tags']=[row]
        self.assertEqual(self.driver().run()['status'],'BUILT')
        with tempfile.TemporaryDirectory() as root:
            self.root=Path(root).resolve();self.root.chmod(0o700);ports=Ports(self.p,self.archive)
            ports.overrides['tags']=[{**row,'tag':package+'/tags/'+self.p['tag']}]
            self.assertNotEqual(self.driver(ports).run()['status'],'BUILT')
            self.assertFalse(any(n.endswith('_add') for n,_ in ports.calls))

    def test_bad_source_registry_status_and_returned_ids(self):
        cases=[('submit',None),('submit',{'id':'foreign','projectId':'signmons'}),('source',b'bad'),
               ('registry',{}),('poll',{'id':BUILD_ID,'projectId':'foreign'}),
               ('poll',{'id':BUILD_ID,'projectId':'signmons','status':'FAILURE'}),('tags',[{'tag':'unknown','version':None}])]
        for name,value in cases:
            with self.subTest(name=name),tempfile.TemporaryDirectory() as root:
                old=self.root;self.root=Path(root).resolve();self.root.chmod(0o700)
                ports=Ports(self.p,self.archive);ports.overrides[name]=value
                r=self.driver(ports).run();self.root=old
                self.assertNotEqual(r['status'],'BUILT');self.assertFalse(any(ports.members.values()))
    def test_concurrent_lock_and_deadline(self):
        d=self.driver();d.lock_entry()
        try:
            with self.assertRaises(c.Stop):self.driver().run()
        finally:d.unlock()
        self.pause(121)
        with self.assertRaises(c.Stop):self.driver().run()
        self.assertEqual(self.ports.calls,[])
    def test_rollback_and_monotonic_stall(self):
        d=self.driver();self.now-=1
        with self.assertRaises(c.Stop):d.gate()
        self.now=NOW;self.elapsed=2000
        with self.assertRaises(c.Stop):d.gate()
    def test_sigterm_runs_owned_cleanup_and_restores_handler(self):
        handler=signal.getsignal(signal.SIGTERM)
        self.ports.overrides['submit']=lambda:os.kill(os.getpid(),signal.SIGTERM)
        r=self.driver().run()
        self.assertEqual(r['failure'],'INTERRUPTED');self.assertFalse(any(self.ports.members.values()))
        self.assertEqual(signal.getsignal(signal.SIGTERM),handler)
    def test_polling_is_finite_and_cleanup_reserved(self):
        self.ports.overrides['poll']={'id':BUILD_ID,'projectId':'signmons','status':'WORKING'}
        r=self.driver().run()
        self.assertEqual(self.ports.calls.count(('poll',False)),self.p['maxPolls'])
        self.assertEqual(r['status'],'BUILD_UNCONFIRMED');self.assertTrue(r['grantsAbsent'])
        self.assertLessEqual(r['calls'],self.p['maxCalls'])
    def test_native_operation_cannot_move_attempt_to_another_root(self):
        p=copy.deepcopy(self.p);p['execution']='EXTERNAL'
        with self.assertRaisesRegex(c.Stop,'BUILD_CANONICAL_ROOT'):t.validate_plan(p)
    def test_preflight_deadline_is_not_extended_by_a_late_response(self):
        def owner():
            self.pause(181)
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


class ProcessTests(unittest.TestCase):
    def test_bounded_local_process_success_and_invalid_output(self):
        raw=t.owned_process([sys.executable,'-I','-B','-c','print("{}")'],time.monotonic()+3,{})
        self.assertEqual(c.strict_json(raw),{})
        for code in ('import time;time.sleep(5)','print("x"*10000)','import sys;sys.stderr.write("PRIVATE_SENTINEL");sys.exit(1)'):
            started=time.monotonic()
            with self.subTest(code=code),self.assertRaises((c.Stop,subprocess.TimeoutExpired)):
                t.owned_process([sys.executable,'-I','-B','-c',code],time.monotonic()+.2,{},1024)
            self.assertLess(time.monotonic()-started,.3)


if __name__=='__main__':unittest.main()
