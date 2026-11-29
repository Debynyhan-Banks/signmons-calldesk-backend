"""Actual collectors and fixed HTTP boundary with inert provider responses only."""
import copy
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from types import SimpleNamespace
import contract as c
import transport as t
import qualification as q
from test_release import plan,OP,BUILD_ID,NOW,INPUTS,iso


class Ports:
    proof=True
    def __init__(self,p):self.p=p;self.calls=[];self.overrides={};self.closed=False
    def call(self,name,v,end,cleanup):
        self.calls.append((name,v,cleanup))
        if name in self.overrides:
            value=self.overrides[name]
            if isinstance(value,BaseException):raise value
            return copy.deepcopy(value)
        if name=='services':return {'name':'projects/123456789012/services/'+v['service'],'state':'ENABLED'}
        if name=='owner_permissions':return {'permissions':t.PERMISSIONS[v['kind']]}
        if name=='registry_metadata':return {'next':'done','image':INPUTS[v['image']]}
        if name.endswith('_policy'):
            return {'bindings':[{'role':'roles/cloudbuild.serviceAgent','members':['serviceAccount:service-123456789012@gcp-sa-cloudbuild.iam.gserviceaccount.com']}] if name=='project_policy' else []}
        return {'owner':[{'account':c.OWNER,'status':'ACTIVE'}],'cache':{'horizonVerified':True},
                'project':{'projectId':'signmons','projectNumber':'123456789012','lifecycleState':'ACTIVE'},
                'billing':{'projectId':'signmons','billingEnabled':True,'billingAccountName':'billingAccounts/ABC-DEF-GHI'},
                'billing_account':{'open':True},'identity':{'email':t.IDENTITY,'disabled':False},
                'service_agent':{'email':'service-123456789012@gcp-sa-cloudbuild.iam.gserviceaccount.com','disabled':False},
                'bucket':{'name':'signmons_cloudbuild','projectNumber':'123456789012','location':'US','storageClass':'STANDARD'},
                'repository':{'name':t.REPOSITORY,'format':'DOCKER','cleanupPolicies':{}},'tags':[],'object_absence':{'absent':True}}[name]
    def close(self):self.closed=True


class CollectorTests(unittest.TestCase):
    def run_case(self,overrides=None):
        with tempfile.TemporaryDirectory() as root:
            p=plan('BUILD_QUALIFY');ports=Ports(p);ports.overrides=overrides or {}
            obj=q.BuildQualification(p,ports,Path(root).resolve(),clock=lambda:NOW,monotonic=lambda:0,pause=lambda _:None)
            result=obj.run();files=''.join(x.read_text() for x in Path(root).glob('*.json'))
            self.assertNotIn('PRIVATE_SENTINEL',files);self.assertTrue(ports.closed)
            return result,ports
    def test_prerequisites_only_and_receipt_binding(self):
        result,ports=self.run_case();self.assertEqual(result['status'],'BUILD_PREREQUISITES_QUALIFIED')
        receipt=result['receipt'];self.assertEqual(receipt['observations']['buildPrincipalAccess'],'PENDING_POST_GRANT')
        self.assertEqual(result['counts'],{'cli':12,'https':14,'sql':0,'cache':1})
        p=plan();p['operationId']=BUILD_ID;p['resources']['qualificationResourcesSha256']=receipt['resourcesSha256']
        receipt['execution']='EXTERNAL';c.qualification_receipt(p,receipt,c.validate_stage(p))
        for change in ('targetOperationId','qualifiedUntil','sourceManifestSha256'):
            bad=copy.deepcopy(receipt);bad[change]=OP if change=='targetOperationId' else iso(NOW) if change=='qualifiedUntil' else '0'*64
            with self.assertRaises(c.Stop):c.qualification_receipt(p,bad,c.validate_stage(p))
        self.assertFalse(any(n.endswith(('_add','_enable')) for n,_,_ in ports.calls))
    def test_every_collection_failure_is_unknown(self):
        _,ports=self.run_case()
        for name in {name for name,_,_ in ports.calls}:
            with self.subTest(name=name):
                result,_=self.run_case({name:RuntimeError('PRIVATE_SENTINEL')})
                self.assertEqual(result['status'],'QUALIFICATION_UNKNOWN');self.assertIsNone(result['receipt'])
    def test_missing_null_wrong_principal_and_retention(self):
        for name,value in [('owner',[]),('cache',{'horizonVerified':1}),('billing_account',{'open':1}),
                           ('owner_permissions',{'permissions':[]}),('service_agent',{'email':t.IDENTITY,'disabled':False}),
                           ('bucket',None),('repository',{'name':t.REPOSITORY,'format':'DOCKER','cleanupPolicies':None}),
                           ('project_policy',{'bindings':[]}),('services',{'state':'DISABLED'}),('registry_metadata',{'next':'done','image':'floating'})]:
            with self.subTest(name=name):self.assertEqual(self.run_case({name:value})[0]['status'],'QUALIFICATION_UNKNOWN')
    def test_credential_isolation_and_no_stage_chaining(self):
        _,ports=self.run_case()
        self.assertFalse(any(n in ('owner_token','build_token','submit','upload') for n,_,_ in ports.calls))
        p=plan('BUILD_QUALIFY');p['inventory']['submit']={'kind':'https','descriptor':'foreign'}
        with self.assertRaises(c.Stop):t.validate_plan(p)
    def test_retention_metadata_is_typed_and_unreviewed_kms_dependency_blocks(self):
        bucket={'name':'signmons_cloudbuild','projectNumber':'123456789012','location':'US','storageClass':'STANDARD'}
        repo={'name':t.REPOSITORY,'format':'DOCKER'}
        result=q.build_resources(bucket,repo,'123456789012')
        self.assertFalse(result['bucketRetentionPresent']);self.assertEqual(result['costDisposition'],'CONTINUING_STORAGE_IMAGE_LOG_COSTS_POSSIBLE')
        for extra in ({'retentionPolicy':{'retentionPeriod':None}},{'versioning':{'enabled':1}},
                      {'encryption':{'defaultKmsKeyName':'foreign'}},{'lifecycle':{'rule':[{'action':{'type':'unknown'},'condition':{}}]}},
                      {'softDeletePolicy':{'retentionDurationSeconds':None}}):
            with self.subTest(extra=extra),self.assertRaises(c.Stop):q.build_resources(bucket|extra,repo,'123456789012')
        for extra in ({'kmsKeyName':'foreign'},{'cleanupPolicyDryRun':1},{'cleanupPolicies':{'rule':{'action':'UNKNOWN'}}}):
            with self.subTest(extra=extra),self.assertRaises(c.Stop):q.build_resources(bucket,repo|extra,'123456789012')
    def test_raw_json_bounds(self):
        for raw in (b'null',b'{"x":1,"x":2}',b'['*40+b'0'+b']'*40,b'x'*1048577):
            with self.subTest(raw=raw[:20]):
                if raw==b'null':self.assertIsNone(c.strict_json(raw))
                else:
                    with self.assertRaises(c.Stop):c.strict_json(raw)


class RegistryTests(unittest.TestCase):
    def exchange(self,key,challenge=True,mutate=None):
        r=q.REGISTRIES[key];config=c.canonical({'architecture':'amd64','os':'linux'}).encode();cd='sha256:'+c.digest(config)
        manifest={'schemaVersion':2,'mediaType':q.MEDIA[2],'config':{'digest':cd},'layers':[]}
        child=c.canonical(manifest).encode();md='sha256:'+c.digest(child)
        index={'schemaVersion':2,'mediaType':q.MEDIA[0],'manifests':[{'mediaType':q.MEDIA[2],'digest':md,'platform':{'architecture':'amd64','os':'linux'}}]}
        if mutate:mutate(index,manifest)
        raw=c.canonical(index).encode()
        responses=[]
        if challenge:
            responses += [(401,{'www-authenticate':'Bearer realm="'+r['realm']+'",service="'+r['service']+'",scope="repository:'+r['repo']+':pull"'},b'PRIVATE_SENTINEL'),
                          (200,{},c.canonical({'token':'SYNTHETIC_PUBLIC_TOKEN_1234567890'}).encode())]
        responses += [(200,{'docker-content-digest':'sha256:'+c.digest(raw)},raw),(200,{'docker-content-digest':md},child),(200,{},config)]
        native=SimpleNamespace(context={});calls=[]
        def wire(method,url,body,headers,deadline):
            calls.append((method,url,body,headers));return responses.pop(0)
        with patch.object(t,'bounded_http',side_effect=wire):
            step='manifest'
            for _ in range(5):
                result=q.registry_exchange(native,{'image':key,'step':step},10);step=result['next']
                if step=='done':break
        self.assertEqual(step,'done');self.assertEqual(result['image'],r['image']+'@'+md)
        self.assertLessEqual(len(calls),5);self.assertFalse(any('/layers/' in u for _,u,_,_ in calls))
        self.assertTrue(all(method=='GET' and body is None for method,_,body,_ in calls))
        self.assertNotIn('SYNTHETIC_PUBLIC_TOKEN',str(native.context));return calls
    def test_actual_registry_protocol_both_hosts(self):
        for key in q.REGISTRIES:
            with self.subTest(key=key):self.exchange(key);self.exchange(key,False)
    def test_ambiguous_platform_and_challenge_refused(self):
        with self.assertRaises(c.Stop):self.exchange('node',mutate=lambda index,_:index['manifests'].append(copy.deepcopy(index['manifests'][0])))
        for challenge in ('Bearer realm="https://evil.invalid",service="registry.docker.io",scope="repository:library/node:pull"','Basic bad'):
            with patch.object(t,'bounded_http',return_value=(401,{'www-authenticate':challenge},b'')),self.assertRaises(c.Stop):
                q.registry_exchange(SimpleNamespace(context={}),{'image':'node','step':'manifest'},10)
    def test_no_arbitrary_exchange_or_redirect(self):
        for variables in ({'image':'foreign','step':'manifest'},{'image':'node','step':'config'},{'image':'node','step':'manifest','url':'https://evil.invalid'}):
            with patch.object(t,'bounded_http',side_effect=AssertionError('dispatch')),self.assertRaises(c.Stop):q.registry_exchange(SimpleNamespace(context={}),variables,10)
        with patch.object(t,'bounded_http',return_value=(302,{'location':'https://evil.invalid'},b'')),self.assertRaises(c.Stop):
            q.registry_exchange(SimpleNamespace(context={}),{'image':'node','step':'manifest'},10)


if __name__=='__main__':unittest.main()
