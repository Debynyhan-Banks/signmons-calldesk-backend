"""Deployment uses actual restore/ACL/renderer callbacks with inert cloud and SQL fixtures."""
import copy
import json
import os
from pathlib import Path
import signal
import time
import tempfile
import unittest
from unittest.mock import patch
import contract as c
import deployment
import lifecycle as l
import qualification as q
import transport as t
import launch
from test_release import plan,release_fixture,NOW,iso,OP,JOB
from test_qualification import Ports as QualificationPorts


class Ports(QualificationPorts):
    def __init__(self,p):
        super().__init__(p);self.fail=None;self.mutations=[];self.variables=[]
        self.restore,self.legacy,self.base,self.sha=l.modules();_,io=l.native_modules();self.acl=io.load_acl()
        self.receipt_reader=release_fixture(operation=JOB,start=NOW+5000,end=NOW+7400)[3]
        self.resources=l.rows(self.restore,p);self.states={i:False for i in range(len(self.resources))}
        self.env=deployment.render_inventory(p['resources']['release'],self.base,p['resources']['returnUrl'])[2]
        acl=self.acl.expected_retired_acl()
        for row in acl:
            if row['kind']=='database':row['object']=self.legacy.DB_NAME
        self.role={'role':self.acl.RETIRED_ROLE,'database':self.legacy.DB_NAME,'user':self.legacy.DB_ADMIN,'count':1,'login':False,'limit':0,
                   'expires':'1970-01-01T00:00:00+00:00','expiryFinite':True,'expired':True,'unsafe':False,'memberships':0,
                   'membershipEdges':[],'serverVersion':160000,'owned':0,'sessions':0,'schemaCreate':False,'databaseTemp':False,'acl':acl}
        if p['stage']=='DEPLOY':
            p['resources']['roleAclSha256']=self.acl.classify_role_acl(acl,self.legacy.DB_NAME,self.acl.expected_retired_acl())[0]['roleAclSha256']
            p['resources']['runtimeEnvironmentSha256']=c.digest(self.env)
    def service(self):
        traffic=[{'revisionName':self.restore.NORMAL,'percent':100}]
        if any(self.states[i] for i,(kind,_) in enumerate(self.resources) if kind=='tag'):
            traffic.append({'revisionName':self.p['resources']['release']['revision'],'percent':0,'tag':self.restore.TAG,'url':self.legacy.ORIGIN})
        return {'metadata':{'annotations':{'run.googleapis.com/ingress':'all'}},'status':{'traffic':traffic}}
    def revision(self):
        image=self.p['resources']['release']['image']
        return {'metadata':{'annotations':{'autoscaling.knative.dev/maxScale':'1','run.googleapis.com/cpu-throttling':'true','run.googleapis.com/startup-cpu-boost':'true'}},
                'spec':{'serviceAccountName':self.restore.IDENTITY,'timeoutSeconds':60,'containerConcurrency':40,
                        'containers':[{'image':image,'env':self.env,'resources':{'limits':{'cpu':'1','memory':'512Mi'}}}]},
                'status':{'imageDigest':image,'conditions':[{'type':'Ready','status':'True'}]}}
    def call(self,name,v,end,cleanup):
        if name in self.overrides:
            self.calls.append((name,v,cleanup));value=self.overrides[name]
            if isinstance(value,BaseException):raise value
            return value() if callable(value) else copy.deepcopy(value)
        if self.fail==(name,cleanup):self.calls.append((name,v,cleanup));raise RuntimeError('PRIVATE_SENTINEL')
        if name in ('owner','cache','project','billing','billing_account','services'):return super().call(name,v,end,cleanup)
        self.calls.append((name,v,cleanup))
        if name=='owner_token':return {'ready':True}
        if name=='sessions':return '{"sessionsAbsent":true}'
        if name=='owner_permissions':return {'permissions':l.permissions(self.restore)[v['kind']]}
        if name=='revisions':return [{'metadata':{'name':self.restore.NORMAL}}]
        if name=='deploy':
            self.mutations.append(name)
            for i,(kind,_) in enumerate(self.resources):
                if kind=='tag':self.states[i]=True
            return {}
        if name=='deployed_service':return self.service()
        if name=='deployed_revision':return self.revision()
        if name.startswith('health_'):return '200'
        i=int(name[1:3]);kind,resource=self.resources[i]
        if name.endswith(('_enable','_disable')):
            self.mutations.append(name);self.states[i]=name.endswith('_enable');return '' if kind=='role' else {}
        enabled=self.states[i]
        if kind=='role':
            value=copy.deepcopy(self.role)
            if enabled:value.update(login=True,limit=6,expires=self.p['window']['workEnd'],expired=False)
            return c.canonical(value)
        if kind=='identity':return {'email':resource,'disabled':not enabled}
        if kind=='version':return {'state':'ENABLED' if enabled else 'DISABLED'}
        if kind=='secretBinding':return {'bindings':[{'role':'roles/secretmanager.secretAccessor','members':['serviceAccount:'+self.restore.IDENTITY]}] if enabled else []}
        if kind=='tag':return self.service()
        raise AssertionError(name)


class LifecycleTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.root=Path(self.temp.name).resolve()
        self.p=plan('DEPLOY');self.ports=Ports(self.p);self.now=NOW;self.elapsed=0
    def pause(self,seconds):self.now+=seconds;self.elapsed+=seconds
    def driver(self,mode='run'):
        return l.DeploymentLifecycle(self.p,self.ports,self.root,clock=lambda:self.now,monotonic=lambda:self.elapsed,pause=self.pause,mode=mode)
    def test_actual_full_lifecycle_and_independent_retirement(self):
        d=self.driver();result=d.run();self.assertEqual(result['status'],'DEPLOY_AWAITING_INDEPENDENT',result)
        self.assertFalse(any(self.ports.states.values()));self.assertEqual(self.now,NOW+420)
        result=self.driver('closeout').closeout();self.assertEqual(result['status'],'DEPLOYED_RETIRED',result)
        self.assertEqual(self.ports.mutations.count('deploy'),1)
        self.assertLessEqual(result['counts']['cli'],140);self.assertLessEqual(result['counts']['sql'],16)
        with self.assertRaises(c.Stop):d.adoption_receipt()
        with self.assertRaises(c.Stop):self.driver().run()
        with self.assertRaises(FileExistsError):self.driver('closeout').closeout()
        with self.assertRaises(c.Stop):d.co.adapter.authenticate(None,None)
    def test_each_activation_failure_and_cleanup_failure(self):
        for key in self.p['inventory']:
            if not key.endswith(('_enable','_disable')):continue
            with self.subTest(key=key),tempfile.TemporaryDirectory() as root:
                self.root=Path(root).resolve();self.ports=Ports(self.p);self.now=NOW;self.elapsed=0
                self.ports.fail=(key,key.endswith('_disable'))
                result=self.driver().run();self.assertNotEqual(result['status'],'DEPLOY_AWAITING_INDEPENDENT')
                self.assertLessEqual(self.ports.mutations.count('deploy'),1)
                self.assertNotIn('PRIVATE_SENTINEL',''.join(p.read_text() for p in self.root.glob('*.json')))
                self.ports.fail=None;result2=self.driver('closeout').closeout()
                self.assertNotEqual(result2['status'],'DEPLOYED_RETIRED')
                self.assertTrue(all(result2['counts'][k]<=self.p['limits'][k] for k in self.p['limits']))
    def test_deploy_lost_response_and_late_tag_never_adopt(self):
        def lost():
            for i,(kind,_) in enumerate(self.ports.resources):
                if kind=='tag':self.ports.states[i]=True
            raise TimeoutError('PRIVATE_SENTINEL')
        self.ports.overrides['deploy']=lost
        result=self.driver().run();self.assertIn('LATE_DEPLOYMENT_UNKNOWN',result['residuals'])
        result=self.driver('closeout').closeout();self.assertIn('LATE_DEPLOYMENT_UNKNOWN',result['residuals'])
        self.assertEqual(sum(n=='deploy' for n,_,_ in self.ports.calls),1)
    def test_every_observation_failure_and_health(self):
        for key in self.p['inventory']:
            if not (key.endswith('_read') or key in ('deployed_service','deployed_revision','health_liveness','health_readiness','revisions')):continue
            with self.subTest(key=key),tempfile.TemporaryDirectory() as root:
                self.root=Path(root).resolve();self.ports=Ports(self.p);self.now=NOW;self.elapsed=0;self.ports.fail=(key,False)
                self.assertEqual(self.driver().run()['status'],'DEPLOY_UNCONFIRMED')
    def test_later_membership_preserved(self):
        self.driver().run();index=next(i for i,(kind,_) in enumerate(self.ports.resources) if kind=='secretBinding')
        self.ports.states[index]=True;before=len(self.ports.mutations)
        result=self.driver('closeout').closeout();self.assertTrue(self.ports.states[index]);self.assertTrue(result['residuals'])
        self.assertEqual(len(self.ports.mutations),before)
    def test_interrupted_absence_record_cannot_remove_a_later_binding(self):
        d=self.driver();index=next(i for i,(kind,_) in enumerate(self.ports.resources) if kind=='secretBinding')
        original=d.reserve
        def reserve(path,value):
            if path.name==f'retire-{index:02d}-absent.json':raise OSError('PRIVATE_SENTINEL')
            return original(path,value)
        d.reserve=reserve;result=d.run();self.assertTrue(result['residuals'])
        self.ports.states[index]=True;before=len(self.ports.mutations)
        result=self.driver('closeout').closeout();self.assertTrue(result['residuals']);self.assertTrue(self.ports.states[index])
        self.assertEqual(len(self.ports.mutations),before)
    def test_interrupt_and_lock_and_cutoff(self):
        d=self.driver();d.lock_entry()
        try:
            with self.assertRaises(c.Stop):self.driver().run()
        finally:d.unlock()
        handler=signal.getsignal(signal.SIGTERM);self.ports.overrides['deploy']=lambda:os.kill(os.getpid(),signal.SIGTERM)
        self.assertEqual(self.driver().run()['failure'],'INTERRUPTED');self.assertEqual(signal.getsignal(signal.SIGTERM),handler)
        with tempfile.TemporaryDirectory() as root:
            self.root=Path(root).resolve();self.now=NOW+301
            with self.assertRaises(c.Stop):self.driver().run()
    def test_no_generic_native_capability_from_proof(self):
        d=self.driver()
        with self.assertRaises(c.Stop):l.StageIO(d.co)
        self.assertEqual(self.ports.calls,[])
    def test_native_sql_uses_stage_reservation_owned_stdin_and_hidden_input(self):
        # Authority evidence is synthetic here; the real stage capability, gates, counters,
        # NativeIO.sql and owned-process override execute against an inert process boundary.
        p=copy.deepcopy(self.p);p['execution']='EXTERNAL'
        calls=[]
        def process(argv,deadline,env,limit=1048576,input_bytes=None):
            calls.append((argv,deadline,dict(env),input_bytes));return b'{"sessionsAbsent":true}'
        with patch.object(t,'authorize_native',return_value=c.validate_stage(p)),patch.object(time,'time',return_value=NOW) as wall, \
             patch.object(time,'monotonic',return_value=0) as mono, \
             patch.object(launch,'canonical_root',return_value=self.root),patch.object(c,'read_receipt',side_effect=self.ports.receipt_reader), \
             patch.object(t,'owned_process',side_effect=process):
            native=t.NativeTransport(p);op=launch.Operation(p,native,self.root,clock=time.time,monotonic=time.monotonic,pause=time.sleep)
            op.start({'intents':[],'deployed':False});co=l.Composition(op);native.owner_token='SYNTHETIC_OWNER_TOKEN_1234567890'
            with patch.object(native.stage_io.io.legacy,'private_input',return_value='SYNTHETIC_HIDDEN_PASSWORD') as prompt:
                co.close_sessions();prompt.assert_called_once()
            self.assertEqual(op.counts['sql'],1);self.assertEqual(len(calls),1)
            self.assertEqual(calls[0][3],co.sql['sessions'].encode());self.assertEqual(calls[0][2]['PGSSLMODE'],'verify-full')
            self.assertLessEqual(calls[0][1]-time.monotonic(),8)
            self.assertNotIn('SYNTHETIC_HIDDEN_PASSWORD',''.join(x.read_text() for x in self.root.glob('*.json')))
            with self.assertRaises(c.Stop):native.stage_io.cap.spend('sql',True)
            with self.assertRaises(c.Stop):native.call('sessions',{},NOW+100,True)
            with self.assertRaises(c.Stop):native.stage_io.io._run(['/bin/echo','foreign'],'sql',b'foreign',{})
            native.stage_io.io.password=''
            with patch.object(native.stage_io.io.legacy,'private_input',side_effect=EOFError()),self.assertRaises(EOFError):co.close_sessions()
            self.assertEqual(len(calls),1)
            wall.return_value=NOW+2399;mono.return_value=2399
            with patch.object(native.stage_io.io.legacy,'private_input',side_effect=AssertionError('PROMPT_AFTER_RESERVE_EXHAUSTION')),self.assertRaisesRegex(c.Stop,'HIDDEN_INPUT_DEADLINE'):
                co.close_sessions()
            self.assertEqual(len(calls),1);self.assertIsNone(native.stage_io.cap.input_end)
            op.close();self.assertEqual(native.stage_io.io.password,'')
    def test_session_failure_prevents_retirement_receipt(self):
        self.ports.overrides['sessions']='{"sessionsAbsent":false}'
        result=self.driver().run();self.assertIn('SQL_SESSION_CLOSEOUT_UNKNOWN',result['residuals'])
        result=self.driver('closeout').closeout();self.assertFalse(result['independentRetirementVerified'])
    def test_independent_first_retirement_fits_actual_maximum_durations(self):
        d=self.driver();d.cleanup=lambda:{'status':'INERT_SKIP_NORMAL_FOR_RECOVERY_TEST'};d.run()
        self.assertTrue(any(self.ports.states.values()));self.now=NOW+2400;self.elapsed=2400
        independent=self.driver('closeout');self.assertEqual(l.cleanup_seconds(independent.co,independent.j or d.j)+sum(t.call_seconds(n,self.p['inventory'][n],True) for n in ('owner','owner_token','cache')),594)
        original=self.ports.call
        def bounded(name,v,end,cleanup):
            value=original(name,v,end,cleanup);self.pause(t.call_seconds(name,self.p['inventory'][name],cleanup));return value
        self.ports.call=bounded
        result=independent.closeout();self.assertEqual(result['status'],'DEPLOYED_RETIRED',result)
        self.assertEqual(self.now,NOW+2994);self.assertTrue(all(result['counts'][k]<=self.p['limits'][k] for k in self.p['limits']))
    def test_qualification_actual_retired_projection_and_future_window(self):
        p=plan('DEPLOY_QUALIFY');ports=Ports(p)
        with tempfile.TemporaryDirectory() as root:
            result=q.DeploymentQualification(p,ports,Path(root).resolve(),clock=lambda:NOW,monotonic=lambda:0,pause=lambda _:None).run()
        self.assertEqual(result['status'],'DEPLOY_PREREQUISITES_QUALIFIED',result)
        self.assertEqual(result['receipt']['observations']['credentialCoverageScope'],'THIS_QUALIFICATION_ONLY')
        self.assertEqual(result['receipt']['observations']['credentialCoveredUntil'],p['window']['purgeEnd'])
        self.assertEqual(ports.mutations,[]);self.assertEqual(result['counts']['sql'],2)
        for field in ('unsafe','schemaCreate','databaseTemp'):
            with self.subTest(field=field),tempfile.TemporaryDirectory() as root:
                ports=Ports(p);ports.role[field]=True
                result=q.DeploymentQualification(p,ports,Path(root).resolve(),clock=lambda:NOW,monotonic=lambda:0,pause=lambda _:None).run()
                self.assertEqual(result['status'],'QUALIFICATION_UNKNOWN')
        bad=copy.deepcopy(self.p);bad['resources']['release']['scope']['notBefore']=iso(NOW+3959)
        with self.assertRaises(c.Stop):t.validate_plan(bad)

    def test_credential_checks_precede_activation_and_independent_retirement(self):
        result=self.driver().run();self.assertEqual(result['status'],'DEPLOY_AWAITING_INDEPENDENT')
        self.assertEqual([(n,cl) for n,_,cl in self.ports.calls[:3]],[('owner',False),('owner_token',False),('cache',False)])
        self.assertEqual(result['counts']['cache'],1)
        before=len(self.ports.calls);independent=self.driver('closeout');result=independent.closeout()
        self.assertEqual(result['status'],'DEPLOYED_RETIRED');self.assertEqual(result['counts']['cache'],2)
        self.assertEqual([(n,cl) for n,_,cl in self.ports.calls[before:before+3]],[('owner',True),('owner_token',True),('cache',True)])
        count=len(self.ports.calls)
        with self.assertRaises(c.Stop):independent.call('cache',cleanup=True)
        self.assertEqual(len(self.ports.calls),count)

    def test_failed_or_invalid_coverage_leaves_zero_activation_mutations(self):
        for value in (None,{'horizonVerified':False},{'horizonVerified':1},RuntimeError('PRIVATE_SENTINEL'),KeyboardInterrupt()):
            with self.subTest(value=type(value).__name__),tempfile.TemporaryDirectory() as root:
                self.root=Path(root).resolve();self.now=NOW;self.elapsed=0;self.ports=Ports(self.p)
                self.ports.overrides['cache']=(lambda value=value:(_ for _ in ()).throw(value)) if isinstance(value,BaseException) else value
                result=self.driver().run();self.assertEqual(result['status'],'DEPLOY_UNCONFIRMED')
                self.assertEqual(self.ports.mutations,[]);self.assertEqual(result['counts']['cache'],1)
                self.assertNotIn('PRIVATE_SENTINEL',''.join(x.read_text() for x in self.root.glob('*.json')))

    def test_failed_independent_coverage_preserves_unretired_residuals(self):
        d=self.driver();d.cleanup=lambda:{'status':'INERT_SKIP_NORMAL_FOR_RECOVERY_TEST'};d.run()
        self.assertTrue(any(self.ports.states.values()));before=len(self.ports.calls);mutations=len(self.ports.mutations)
        self.ports.fail=('cache',True)
        with self.assertRaises(RuntimeError):self.driver('closeout').closeout()
        self.assertEqual([(n,cl) for n,_,cl in self.ports.calls[before:]],[('owner',True),('owner_token',True),('cache',True)])
        self.assertEqual(len(self.ports.mutations),mutations);self.assertFalse((self.root/'independent-result.json').exists())
        self.ports.fail=None
        with self.assertRaises(FileExistsError):self.driver('closeout').closeout()

    def test_independent_maximum_branch_refuses_six_seconds_late(self):
        d=self.driver();d.cleanup=lambda:{'status':'INERT_SKIP_NORMAL_FOR_RECOVERY_TEST'};d.run()
        self.now=NOW+2406;self.elapsed=2406;before=len(self.ports.calls)
        with self.assertRaisesRegex(c.Stop,'INDEPENDENT_BRANCH_TIME'):self.driver('closeout').closeout()
        self.assertEqual(len(self.ports.calls),before);self.assertTrue(any(self.ports.states.values()))


if __name__=='__main__':unittest.main()
