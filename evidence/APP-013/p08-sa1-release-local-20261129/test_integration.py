"""Actual existing admissions and rendering with injected synthetic evidence only."""
import copy
import datetime as dt
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch
from types import SimpleNamespace
from concurrent.futures import ThreadPoolExecutor
import contract as c
from test_release import release_fixture, iso, IMAGE, OP, JOB, NOW
import deployment

for folder in ('p08-https-output-category-local-20261029/source', 'p08-native-entry-local-20261101/source',
               'p08-connected-packet-20261110'):
    sys.path.insert(0,str(c.APP/folder))
import qualification_launch as q
import test_qualification_launch as tq
import authority as a
import entry
import test_packet as tp


class IntegrationTests(unittest.TestCase):
    def setUp(self):
        self.value,self.base,self.sha,self.reader=release_fixture()
        self.cfg={**self.base,'state':'DIAGNOSTIC','candidate':self.value['revision'],'release':self.value}
    def bind(self,value=None):
        value=value or self.value
        cfg={**self.base,'state':'DIAGNOSTIC','candidate':value['revision'],'release':value}
        self.enterContext(patch.object(q.candidate_binding._release,'read_receipt',side_effect=self.reader))
        self.enterContext(patch.object(q,'CANDIDATE_CONFIG',cfg))
        self.enterContext(patch.object(q,'REVISION',value['revision']))
        return cfg
    def test_actual_producer_dependency_allowlist_is_exact(self):
        manifest=q.model.verify_local_manifest()
        original=q.model.json.loads
        for change in ('missing','extra','hash'):
            bad=copy.deepcopy(manifest)
            name='p08-sa1-release-local-20261129/contract.py'
            if change=='missing':bad['producerDependencies'].pop(name)
            elif change=='extra':bad['producerDependencies']['foreign.py']='0'*64
            else:bad['producerDependencies'][name]='0'*64
            with self.subTest(change=change),patch.object(q.model.json,'loads',return_value=bad),self.assertRaises(Exception):
                q.model.verify_local_manifest()
        self.assertEqual(q.model.verify_local_manifest(),manifest)

    def test_default_binding_and_exact_environment_regression(self):
        self.assertEqual(q.candidate_binding.current(),self.base)
        case=tq.CurrentProofTests();self.addCleanup(case.doCleanups);case.setUp()
        q.environment_digest(case.environment)
        with self.assertRaises(Exception):q.environment_digest(case.environment+[{'name':'SIGNMONS_AUTH_DIAGNOSTIC_SCOPE','value':c.canonical(self.value['scope'])}])
        self.bind();rows=case.environment+[{'name':'SIGNMONS_AUTH_DIAGNOSTIC_SCOPE','value':c.canonical(self.value['scope'])}]
        self.assertEqual(q.environment_digest(rows),q.model.digest(rows))
        for transform in (lambda x:x+[x[-1]],lambda x:x[:-1],lambda x:[{**r,'extra':True} if r['name']=='SIGNMONS_AUTH_DIAGNOSTIC_SCOPE' else r for r in x],
                          lambda x:x[:-1]+[{'name':'SIGNMONS_AUTH_DIAGNOSTIC_SCOPE','value':json.dumps(self.value['scope'])}]):
            with self.assertRaises(Exception):q.environment_digest(transform(copy.deepcopy(rows)))
        with ThreadPoolExecutor(max_workers=4) as pool:
            self.assertEqual(len(set(pool.map(q.environment_digest,[rows]*8))),1)
    def test_binding_rebind_and_image_pins(self):
        cfg=self.bind();binding=q.candidate_binding
        restore=a.load('p08-restoration-local-20261028/source/restore.py','sa1_fixture_restore')
        pins=binding.resource_pins(restore,cfg);self.assertEqual(pins['image'],IMAGE)
        self.assertEqual(pins['secretVersions'][binding.STRIPE],self.base['stripeVersion'])
        binding.apply_restore(restore,cfg);self.assertEqual(restore.IMAGE,IMAGE)
        with self.assertRaises(ValueError):binding.apply_restore(restore,self.base)
        self.assertEqual(binding.resource_pins(a.load('p08-restoration-local-20261028/source/restore.py','sa1_old_fixture'),self.base)['candidate'],self.base['candidate'])
    def test_actual_current_adapter_proof_uses_adopted_image_and_environment(self):
        case=tq.CurrentProofTests();self.addCleanup(case.doCleanups);case.setUp()
        p=case.scope['plan']
        self.value,self.base,self.sha,self.reader=release_fixture(p['operationId'],p['jobId'],
              int(c.timestamp(p['window']['start'])),int(c.timestamp(p['window']['workEnd'])))
        cfg=self.bind();restore=a.load('p08-restoration-local-20261028/source/restore.py','sa1_current_restore')
        case.scope['resources']=q.candidate_binding.resource_pins(restore,cfg)
        case.b['candidateImage']=cfg['release']['image']
        case.p['nativeScopeSha256']=q.model.digest(case.scope)
        case.environment.append({'name':'SIGNMONS_AUTH_DIAGNOSTIC_SCOPE','value':c.canonical(self.value['scope'])})
        case.io.override['stripe_state']={'name':'projects/123456789012/secrets/signmons-staging-stripe-secret-key/versions/'+self.base['stripeVersion'],'state':'DISABLED'}
        original_module=q.current_module
        def current_module(name):
            module=original_module(name)
            if name=='authority':
                original_load=module.load
                def load(relative,label):
                    loaded=original_load(relative,label)
                    if relative=='p08-key-correction-20261110/binding.py':
                        loaded._release.read_receipt=self.reader
                        loaded._release.current_release=lambda base,sha:copy.deepcopy(self.value)
                    return loaded
                module.load=load
            return module
        with patch.object(q,'current_module',side_effect=current_module):
            result=case.run_proof()
        self.assertEqual(result['status'],'CURRENT_EVIDENCE_LOCAL_VERIFIED',result)
        self.assertEqual(sum(k=='cli' for k,_ in case.io.calls),27)
    def test_actual_qualification_capability_matches_prospective_operation(self):
        fixture=tq.ExternalBindingTests();self.addCleanup(fixture.doCleanups);fixture.setUp()
        p=fixture.e['nativeScope']['plan']
        self.value,self.base,self.sha,self.reader=release_fixture(p['operationId'],p['jobId'],
              int(c.timestamp(p['window']['start'])),int(c.timestamp(p['window']['workEnd'])))
        cfg=self.bind();restore=a.load('p08-restoration-local-20261028/source/restore.py','sa1_qcap_restore')
        fixture.e['nativeScope']['resources']=q.candidate_binding.resource_pins(restore,cfg)
        fixture.e['plan']['nativeScopeSha256']=q.model.digest(fixture.e['nativeScope']);fixture.bind_decision()
        self.assertEqual(fixture.cap().counts,{'cli':0,'https':0,'sql':0,'cache':0})
        self.value['scope']['operationId']=OP
        with self.assertRaises(Exception):fixture.cap()
        self.assertEqual(fixture.case.io.calls,[])
    def test_actual_packet_native_admission_and_expired_cleanup_readback(self):
        fixture=tp.PacketTests();self.addCleanup(fixture.doCleanups);fixture.setUp()
        p=fixture.t.e['plan'];start=int(c.timestamp(p['window']['start']));end=int(c.timestamp(p['window']['workEnd']))
        self.value,self.base,self.sha,self.reader=release_fixture(p['operationId'],p['jobId'],start,end)
        cfg=self.bind()
        # Every dynamic binding load retains the real validator and uses only synthetic receipt reads.
        original=a.load
        def load(relative,name):
            m=original(relative,name)
            if relative=='p08-key-correction-20261110/binding.py':
                m._release.read_receipt=self.reader
                m._release.current_release=lambda base,sha:copy.deepcopy(self.value)
            return m
        with patch.object(a,'load',side_effect=load):
            qualification=tp.packet.construct_values(fixture.spec,fixture.values,'we_synthetic',fixture.cap)
            scope=qualification['nativeScope'];self.assertEqual(scope['resources']['image'],IMAGE)
            candidate={**fixture.t.e['qualification'],'scopeSha256':a.digest(scope)}
            native=tp.packet.native_envelope(qualification,candidate);native['execution']='PROOF_ONLY'
            native['decision']={'decision':'APPROVE_LOCAL_NATIVE_ENTRY_PROOF','scopeSha256':a.digest(native)}
            cap=a.Capability(native,fixture.t.root)
            self.assertEqual(cap.modules['restore'].IMAGE,IMAGE)
            late=a.Capability(native,fixture.t.root,mode='readback',clock=lambda:end+1)
            self.assertEqual(late.mode,'readback')
            with self.assertRaises(Exception):a.Capability(native,fixture.t.root,clock=lambda:end+1)
            rows=[{'name':'SIGNMONS_AUTH_DIAGNOSTIC_SCOPE','value':c.canonical(self.value['scope'])}]
            native['qualification']['runtimeEnvironmentSha256']=a.digest(rows)
            runtime=SimpleNamespace(retired=lambda p,d:True,cloud=lambda args,d:{'spec':{
                'serviceAccountName':cap.modules['restore'].IDENTITY,'containers':[{'image':IMAGE,'env':rows}]}})
            obj=SimpleNamespace(cap=SimpleNamespace(e=native,gate=lambda cleanup: end+200),plan=p,runtime=runtime)
            with patch.object(entry,'restore',cap.modules['restore']):self.assertTrue(entry.Ports.runtime_closeout(obj))
            native['resources']['candidate']='foreign'
            with self.assertRaises(Exception):a.Capability(native,fixture.t.root)
    def test_compiled_application_scope_parser_matches_python(self):
        scope=self.value['scope'];vectors=[scope,{**scope,'version':True},{**scope,'expiresAt':iso(NOW+4501)},
                 {**scope,'notBefore':'2026-02-30T00:00:00Z'},{**scope,'operationId':'foreign'},
                 {**scope,'revision':'foreign'},{**scope,'expiresAt':iso(NOW+4500)}]
        # Deployment precedes this future authentication interval; the compiled parser sees the same exact literal.
        vectors.append({**scope,'notBefore':iso(NOW+5000),'expiresAt':iso(NOW+7400)})
        script="const fs=require('fs');const {parseAuthDiagnosticScope}=require('./dist/auth/auth-diagnostic.js');process.stdout.write(JSON.stringify(JSON.parse(fs.readFileSync(0,'utf8')).map(x=>{try{parseAuthDiagnosticScope(JSON.stringify(x));return true}catch{return false}})))"
        r=subprocess.run(['node','-e',script],cwd=c.BACKEND,input=json.dumps(vectors),text=True,capture_output=True,check=True)
        expected=[]
        for v in vectors:
            try:c.validate_scope(v);expected.append(True)
            except c.Stop:expected.append(False)
        self.assertEqual(json.loads(r.stdout),expected)


class DeploymentTests(unittest.TestCase):
    def setUp(self):
        self.value,self.base,self.sha,self.reader=release_fixture();self.value['status']='PREPARED';self.value['deployReceipt']=None
        self.calls=[];self.store={};self.health='200'
        def cloud(args,kwargs):
            self.calls.append(args)
            return self.store.get('service' if args[:2]==['run','services'] else 'revision',{})
        self.d=deployment.Deployment(self.value,self.base,self.sha,'https://fixture.invalid/pay',cloud,lambda a,k:self.health,self.reader)
        self.d.deploy();m=self.d.delegate.m
        env=[{'name':k,'value':v} for k,v in m.PLAIN_ENV.items()]+[{'name':k,'valueFrom':{'secretKeyRef':{'name':v[0],'key':v[1]}}} for k,v in self.d.delegate.secret_map.items()]
        self.store['service']={'metadata':{'annotations':{'run.googleapis.com/ingress':'all'}},'status':{'traffic':[{'revisionName':m.NORMAL,'percent':100},{'revisionName':m.REVISION,'tag':m.TAG,'url':m.ORIGIN,'percent':0}]}}
        self.store['revision']={'metadata':{'annotations':{'autoscaling.knative.dev/maxScale':'1','run.googleapis.com/cpu-throttling':'true','run.googleapis.com/startup-cpu-boost':'true'}},'spec':{'serviceAccountName':m.SERVICE_ACCOUNT,'timeoutSeconds':60,'containerConcurrency':40,'containers':[{'image':m.IMAGE,'env':env,'resources':{'limits':{'cpu':'1','memory':'512Mi'}}}]},'status':{'imageDigest':m.IMAGE,'conditions':[{'type':'Ready','status':'True'}]}}
    def test_actual_argv_sdk_parser_and_readback(self):
        args=self.calls[0];self.assertIn('--no-traffic',args);self.assertIn('--image='+IMAGE,args)
        raw=next(v.split('=',1)[1] for v in args if v.startswith('--set-env-vars='))
        sdk=Path('/opt/homebrew/bin/gcloud').resolve().parents[1]/'lib'
        with patch.object(sys,'path',[str(sdk),str(sdk/'third_party'),*sys.path]):
            from googlecloudsdk.calliope.arg_parsers import ArgDict
            parsed=ArgDict()(raw)
        self.assertEqual(parsed,self.d.delegate.m.PLAIN_ENV)
        self.assertEqual(parsed['SIGNMONS_AUTH_DIAGNOSTIC_SCOPE'],c.canonical(self.value['scope']))
        self.assertTrue(self.d.readback()['environmentExact'])
        with self.assertRaises(c.Stop):self.d.deploy()
    def test_duplicate_extra_missing_env_and_wrong_image(self):
        original=copy.deepcopy(self.store['revision'])
        for change in ('duplicate','extra','missing','image','identity','secret'):
            self.store['revision']=copy.deepcopy(original);r=self.store['revision'];rows=r['spec']['containers'][0]['env']
            if change=='duplicate':rows[-1]=rows[0]
            if change=='extra':rows.append({'name':'FOREIGN','value':'x'})
            if change=='missing':rows.pop()
            if change=='image':r['status']['imageDigest']='foreign'
            if change=='identity':r['spec']['serviceAccountName']='foreign'
            if change=='secret':rows[-1]['valueFrom']['secretKeyRef']['key']='latest'
            with self.subTest(change=change),self.assertRaises(Exception):self.d.readback()
    def test_traffic_health_and_delimiter_refused(self):
        self.store['service']['status']['traffic'][0]['percent']=99
        with self.assertRaises(Exception):self.d.readback()
        self.store['service']['status']['traffic'][0]['percent']=100;self.health='503'
        with self.assertRaises(Exception):self.d.readback()
        with self.assertRaises(c.Stop):deployment.Deployment(self.value,self.base,self.sha,'https://fixture.invalid/~x',lambda *a:None,lambda *a:'200',self.reader)


if __name__=='__main__':unittest.main()
