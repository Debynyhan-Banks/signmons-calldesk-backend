"""Actual collectors and fixed HTTP boundary with inert provider responses only."""
import copy
import json
from pathlib import Path
import tempfile
import unittest
import contextlib
import datetime as dt
import io
import os
import socket
import sqlite3
import sys
import time
from unittest.mock import patch
from types import SimpleNamespace
import contract as c
import transport as t
import qualification as q
import launch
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
        if name=='repository_policy':return {'version':1,'etag':'BwE='}
        if name.endswith('_policy'):
            return {'bindings':[{'role':'roles/cloudbuild.serviceAgent','members':['serviceAccount:service-123456789012@gcp-sa-cloudbuild.iam.gserviceaccount.com']}] if name=='project_policy' else []}
        return {'owner':[{'account':c.OWNER,'status':'ACTIVE'}],'cache':{'horizonVerified':True},
                'project':{'projectId':'signmons','projectNumber':'123456789012','lifecycleState':'ACTIVE'},
                'billing':{'projectId':'signmons','billingEnabled':True,'billingAccountName':'billingAccounts/ABCDEF-123456-ABCDEF'},
                'billing_account':{'open':True},'identity':{'email':t.IDENTITY,'disabled':False},
                'bucket':{'name':'signmons_cloudbuild','projectNumber':'123456789012','location':'US','storageClass':'STANDARD'},
                'repository':{'name':t.REPOSITORY,'format':'DOCKER','cleanupPolicies':{}},'tags':[],'object_absence':{'absent':True}}[name]
    def close(self):self.closed=True


class CollectorTests(unittest.TestCase):
    def test_storage_permission_kind_through_actual_http_and_collector(self):
        original=Ports.call
        for kind in t.PERMISSIONS:
            expected=list(t.PERMISSIONS[kind])
            cases=[({'permissions':expected},True),
                   ({'kind':'storage#testIamPermissionsResponse','permissions':expected},kind=='bucket'),
                   ({'kind':'wrong','permissions':expected},False),
                   ({'kind':None,'permissions':expected},False),
                   ({'permissions':expected,'unknown':True},False),
                   ({'permissions':expected[:-1]},False),({'permissions':expected+expected[:1]},False),
                   ({'permissions':None},False),({},False)]
            for payload,success in cases:
                def boundary(ports,name,variables,end,cleanup):
                    if name!='owner_permissions' or variables['kind']!=kind:
                        return original(ports,name,variables,end,cleanup)
                    ports.calls.append((name,variables,cleanup))
                    native=object.__new__(t.NativeTransport)
                    native.active=(name,variables);native.closed=False;native.p=ports.p;native.owner_token='SYNTHETIC_OWNER_TOKEN';native.build_token=''
                    with patch.object(t,'bounded_http',return_value=(200,{},c.canonical(payload).encode())) as http:
                        value=native.http_call(name,variables,0)
                    self.assertEqual(http.call_count,1)
                    if kind=='bucket':
                        self.assertEqual(http.call_args.args[0],'GET')
                        self.assertIn('/iam/testPermissions?',http.call_args.args[1])
                    return value
                with self.subTest(kind=kind,payload=payload),patch.object(Ports,'call',new=boundary):
                    result,ports=self.run_case()
                    self.assertEqual(result['status']=='BUILD_PREREQUISITES_QUALIFIED',success)
                    if not success:
                        self.assertIsNone(result['receipt'])
                        self.assertFalse(any(x[0]=='registry_metadata' for x in ports.calls))

    def test_owner_repository_tag_read_required_in_single_qualification_request(self):
        # Independent of t.PERMISSIONS so a missing entry cannot silently shrink the fixture.
        expected = ['artifactregistry.repositories.get', 'artifactregistry.repositories.getIamPolicy',
                    'artifactregistry.repositories.setIamPolicy', 'artifactregistry.dockerimages.get',
                    'artifactregistry.tags.list', 'artifactregistry.tags.get']
        original = Ports.call

        def boundary(ports, name, variables, end, cleanup):
            if name != 'owner_permissions' or variables['kind'] != 'repository':
                return original(ports, name, variables, end, cleanup)
            ports.calls.append((name, variables, cleanup))
            native = object.__new__(t.NativeTransport)
            native.active, native.closed, native.p = (name, variables), False, ports.p
            native.owner_token = 'SYNTHETIC_OWNER_TOKEN'
            return native.http_call(name, variables, 0)

        cases = [('complete', 200, {'permissions': expected[::-1]}),
                 ('missing tag read', 200, {'permissions': expected[:-1]}),
                 ('missing field', 200, {}), ('null', 200, {'permissions': None}),
                 ('duplicate', 200, {'permissions': expected + [expected[-1]]}),
                 ('refused', 403, {'permissions': expected})]
        for label, status, payload in cases:
            with self.subTest(case=label), patch.object(Ports, 'call', new=boundary), \
                    patch.object(t, 'bounded_http', return_value=(status, {}, c.canonical(payload).encode())) as http:
                result, ports = self.run_case()
                http.assert_called_once()
                method, url, body, headers, _ = http.call_args.args
                self.assertEqual((method, url), ('POST', 'https://artifactregistry.googleapis.com/v1/'
                                                'projects/signmons/locations/us-east5/repositories/signmons:testIamPermissions'))
                self.assertEqual(headers['Authorization'], 'Bearer SYNTHETIC_OWNER_TOKEN')
                self.assertEqual(headers['x-goog-user-project'], 'signmons')
                self.assertEqual(json.loads(body), {'permissions': expected})
                if label == 'complete':
                    self.assertEqual(result['status'], 'BUILD_PREREQUISITES_QUALIFIED')
                    self.assertTrue(result['receipt']['checks']['ownerEffectiveAccess'])
                    self.assertEqual(result['counts'], {'cli': 10, 'https': 15, 'sql': 0, 'cache': 1})
                else:
                    self.assertEqual(result['status'], 'QUALIFICATION_UNKNOWN')
                    self.assertIsNone(result['receipt'])
                    self.assertEqual(ports.calls[-1], ('owner_permissions', {'kind': 'repository'}, False))
                    self.assertFalse(any(n in ('registry_metadata', 'upload', 'submit') or n.endswith('_add')
                                         for n, _, _ in ports.calls))

    def test_audit_configuration_qualifies_without_retaining_contents(self):
        raw=Ports(plan('BUILD_QUALIFY')).call('project_policy',{},0,False)
        raw['auditConfigs']=[{'service':'allServices','auditLogConfigs':[
            {'logType':'DATA_READ','exemptedMembers':['user:PRIVATE_SENTINEL']}]}]
        result,_=self.run_case({'project_policy':raw})
        self.assertEqual(result['status'],'BUILD_PREREQUISITES_QUALIFIED')
        self.assertNotIn('auditConfigs',c.canonical(result))

    def test_policy_read_categories_and_stopping_boundary(self):
        class Hostile(Exception):
            def __str__(self):raise AssertionError('PRIVATE_SENTINEL')
        class ForeignStop(c.Stop):pass
        cases=[(c.Stop(x),x) for x in ('PROCESS_TIMEOUT','PROCESS_UNCONFIRMED','PROCESS_OUTPUT_LIMIT',
               'PROCESS_CLOSEOUT_UNCONFIRMED','PROCESS_DEADLINE')]
        cases += [(c.Stop(x),'JSON_INVALID') for x in ('JSON_INVALID','JSON_SIZE','JSON_DUPLICATE','JSON_NONFINITE','JSON_DEPTH')]
        cases += [(c.Stop(x),'CLOCK_OR_DEADLINE') for x in ('BUILD_CLOCK','NATIVE_CLOCK','BUILD_DEADLINE')]
        cases += [(KeyboardInterrupt(),'INTERRUPTED'),(Hostile(),'UNKNOWN'),(ForeignStop('PROCESS_TIMEOUT'),'UNKNOWN'),
                  (c.Stop('PRIVATE_SENTINEL'),'UNKNOWN'),(c.Stop(123),'UNKNOWN'),(c.Stop('PROCESS_TIMEOUT','PRIVATE_SENTINEL'),'UNKNOWN')]
        for kind,_ in t.GRANTS:
            for error,code in cases:
                with self.subTest(kind=kind,code=code):
                    result,ports=self.run_case({kind+'_policy':error})
                    self.assertEqual(result['residuals'],['QUALIFICATION_UNCONFIRMED','POLICY_CHECK_'+kind.upper()+'_READ_'+code])
                    self.assertIsNone(result['receipt']);self.assertEqual(ports.calls[-1][0],kind+'_policy')
                    self.assertNotIn('bucket',[x[0] for x in ports.calls])

    def test_policy_validation_categories_and_existing_grants(self):
        for kind,role in t.GRANTS:
            binding={'role':role,'members':[t.MEMBER]}
            for raw,code in (({'auditConfigs':None},'POLICY_OUTPUT'),({'bindings':[binding]},'QUALIFY_GRANT_EXISTS'),
                             ({'bindings':[binding,binding]},'POLICY_DUPLICATE')):
                result,ports=self.run_case({kind+'_policy':raw})
                self.assertEqual(result['residuals'],['QUALIFICATION_UNCONFIRMED','POLICY_CHECK_'+kind.upper()+'_VALIDATE_'+code])
                self.assertEqual(ports.calls[-1][0],'project_policy');self.assertIsNone(result['receipt'])
        result,_=self.run_case({'project_policy':{'bindings':[]}})
        self.assertEqual(result['residuals'],['QUALIFICATION_UNCONFIRMED','POLICY_CHECK_SERVICE_AGENT_VALIDATE_QUALIFY_SERVICE_AGENT_POLICY'])
        result,_=self.run_case({'bucket':RuntimeError('PRIVATE_SENTINEL')})
        self.assertEqual(result['residuals'],['QUALIFICATION_UNCONFIRMED'])

    def test_project_failure_categories_are_fixed_and_retained(self):
        direct=('PROCESS_TIMEOUT','PROCESS_UNCONFIRMED','PROCESS_OUTPUT_LIMIT',
                'PROCESS_CLOSEOUT_UNCONFIRMED','PROCESS_DEADLINE','PROJECT_NUMBER')
        cases=[(c.Stop(code),code) for code in direct]
        cases += [(c.Stop(code),'JSON_INVALID') for code in ('JSON_INVALID','JSON_SIZE','JSON_DUPLICATE','JSON_NONFINITE','JSON_DEPTH')]
        cases += [(c.Stop(code),'CLOCK_OR_DEADLINE') for code in ('BUILD_CLOCK','NATIVE_CLOCK','BUILD_DEADLINE')]
        cases += [(KeyboardInterrupt(),'INTERRUPTED')]
        for error,category in cases:
            with self.subTest(category=category):
                result,ports=self.run_case({'project':error})
                self.assertEqual(result['status'],'QUALIFICATION_UNKNOWN');self.assertIsNone(result['receipt'])
                self.assertEqual(result['residuals'],['QUALIFICATION_UNCONFIRMED','PROJECT_CHECK_'+category])
                self.assertEqual([n for n,_,_ in ports.calls],['owner','cache','project'])
                self.assertTrue(ports.closed)

    def test_project_failure_never_formats_untrusted_exception(self):
        class Hostile(Exception):
            def __str__(self):raise AssertionError('DO_NOT_FORMAT_PRIVATE_SENTINEL')
        class ForeignStop(c.Stop):pass
        for error in (Hostile(),RuntimeError('PRIVATE_SENTINEL'),c.Stop('PRIVATE_SENTINEL'),
                      c.Stop(),c.Stop(123),c.Stop('PROCESS_TIMEOUT','PRIVATE_SENTINEL'),ForeignStop('PROCESS_TIMEOUT')):
            result,_=self.run_case({'project':error})
            self.assertEqual(result['residuals'],['QUALIFICATION_UNCONFIRMED','PROJECT_CHECK_UNKNOWN'])
            self.assertNotIn('PRIVATE_SENTINEL',c.canonical(result))

    def test_project_diagnostic_does_not_leak_to_other_failures_or_success(self):
        result,_=self.run_case();self.assertEqual(result['residuals'],[])
        for name in ('owner','cache','billing','identity'):
            result,_=self.run_case({name:c.Stop('PROCESS_TIMEOUT')})
            self.assertEqual(result['residuals'],['QUALIFICATION_UNCONFIRMED'])
        with tempfile.TemporaryDirectory() as root:
            p=plan('DEPLOY_QUALIFY');ports=Ports(p);ports.overrides={'project':c.Stop('PROCESS_TIMEOUT')}
            obj=q.Qualification(p,ports,Path(root).resolve(),clock=lambda:NOW,monotonic=lambda:0,pause=lambda _:None)
            result=obj.run();self.assertEqual(result['residuals'],['QUALIFICATION_UNCONFIRMED']);self.assertTrue(ports.closed)

    def test_actual_project_process_and_json_failures_keep_safe_categories(self):
        original=Ports.call
        for kind,expected in (('nonzero','PROCESS_UNCONFIRMED'),('json','JSON_INVALID')):
            def boundary(ports,name,variables,end,cleanup):
                if name!='project':return original(ports,name,variables,end,cleanup)
                ports.calls.append((name,variables,cleanup))
                if kind=='nonzero':
                    t.owned_process([t.PYTHON,'-I','-B','-c','import sys;sys.stderr.write("PRIVATE_SENTINEL");sys.exit(1)'],time.monotonic()+8,{'PATH':'/usr/bin:/bin'})
                return c.strict_json(b'{PRIVATE_SENTINEL')
            with patch.object(Ports,'call',new=boundary):
                result,_=self.run_case()
                self.assertEqual(result['residuals'],['QUALIFICATION_UNCONFIRMED','PROJECT_CHECK_'+expected])

    def test_identity_default_false_keeps_receipt_and_call_counts(self):
        baseline,_=self.run_case()
        for value in ({'email':t.IDENTITY},{'email':t.IDENTITY,'disabled':False}):
            with self.subTest(value=value):
                result,ports=self.run_case({'identity':value})
                self.assertEqual(result['status'],'BUILD_PREREQUISITES_QUALIFIED')
                self.assertEqual(result['receipt'],baseline['receipt'])
                self.assertEqual(result['counts'],{'cli':10,'https':15,'sql':0,'cache':1})
                self.assertTrue(ports.closed)

    def test_managed_agent_metadata_is_never_requested(self):
        result,ports=self.run_case({'service_agent':AssertionError('UNSUPPORTED_METADATA')})
        self.assertEqual(result['status'],'BUILD_PREREQUISITES_QUALIFIED')
        self.assertNotIn('service_agent',[name for name,_,_ in ports.calls])
        for stage in ('BUILD_QUALIFY','BUILD'):
            p=plan(stage)
            self.assertNotIn('service_agent',p['inventory'])
            p['inventory']['service_agent']={'kind':'cli','args':[]}
            with self.assertRaises(c.Stop):t.validate_plan(p)

    def test_managed_agent_exact_unconditional_role_is_required(self):
        member='serviceAccount:service-123456789012@gcp-sa-cloudbuild.iam.gserviceaccount.com'
        valid={'role':'roles/cloudbuild.serviceAgent','members':[member]}
        cases=[[],[dict(valid,members=['serviceAccount:foreign'])],
               [dict(valid,role='roles/viewer')],[dict(valid,condition={})],
               [dict(valid,condition=None)],[valid,copy.deepcopy(valid)]]
        for bindings in cases:
            with self.subTest(bindings=bindings):
                result,ports=self.run_case({'project_policy':{'bindings':bindings}})
                self.assertEqual(result['status'],'QUALIFICATION_UNKNOWN')
                self.assertIsNone(result['receipt'])
                self.assertNotIn('bucket',[name for name,_,_ in ports.calls])
                self.assertTrue(ports.closed)

    def test_identity_default_does_not_accept_disabled_malformed_or_foreign(self):
        for name,email in [('identity',t.IDENTITY)]:
            values=[{'email':email,'disabled':value} for value in (True,None,0,1,'','false','true',[],{})]
            values += [{},{'disabled':False},{'email':None},{'email':'foreign','disabled':False},
                       {'email':email,'extra':False},None,[],False,{'email':email,'disabled':False,'extra':None},
                       RuntimeError('PRIVATE_SENTINEL')]
            for value in values:
                with self.subTest(name=name,value=value):
                    result,ports=self.run_case({name:value})
                    self.assertEqual(result['status'],'QUALIFICATION_UNKNOWN')
                    self.assertIsNone(result['receipt'])
                    self.assertEqual(ports.calls[-1][0],name)
                    self.assertEqual(sum(n==name for n,_,_ in ports.calls),1)
                    self.assertTrue(ports.closed)

    def test_identity_duplicate_and_malformed_cli_json_stop_at_exact_boundary(self):
        original=Ports.call
        for target in ('identity',):
            for raw in (b'{"email":"PRIVATE_SENTINEL","email":"duplicate"}',b'{',b'{"disabled":NaN}'):
                def cli_boundary(ports,name,variables,end,cleanup):
                    if name==target:
                        ports.calls.append((name,variables,cleanup))
                        return c.strict_json(raw)
                    return original(ports,name,variables,end,cleanup)
                with self.subTest(target=target,raw=raw),patch.object(Ports,'call',new=cli_boundary):
                    result,ports=self.run_case()
                    self.assertEqual(result['status'],'QUALIFICATION_UNKNOWN')
                    self.assertIsNone(result['receipt']);self.assertEqual(ports.calls[-1][0],target)

    def test_installed_iam_sdk_projection_through_identity_collector(self):
        from unittest.mock import Mock
        sdk=Path('/opt/homebrew/Caskroom/gcloud-cli/583.0.0/google-cloud-sdk');old=list(sys.path)
        try:
            with tempfile.TemporaryDirectory() as root,patch.dict(os.environ,{'CLOUDSDK_CONFIG':root,'CLOUDSDK_CORE_DISABLE_FILE_LOGGING':'true','CLOUDSDK_CORE_DISABLE_PROMPTS':'true'}), \
                 patch('socket.socket.connect',side_effect=AssertionError('NO_NETWORK')), \
                 patch('socket.getaddrinfo',side_effect=AssertionError('NO_NETWORK')), \
                 patch('subprocess.Popen',side_effect=AssertionError('NO_PROCESS')):
                sys.path[:0]=[str(sdk/'lib'),str(sdk/'lib/third_party')]
                from apitools.base.py import encoding
                from surface.iam.service_accounts.describe import Describe
                from googlecloudsdk.api_lib.iam import util
                from googlecloudsdk.generated_clients.apis.iam.v1 import iam_v1_messages as messages
                from googlecloudsdk.core.resource import resource_printer
                for target,email in [('identity',t.IDENTITY)]:
                    for kind,value in [('false',False),('true',True),('omitted',None),('null',None)]:
                        with self.subTest(target=target,kind=kind):
                            raw={'email':email}
                            if kind!='omitted':raw['disabled']=value
                            account=encoding.DictToMessage(raw,messages.ServiceAccount)
                            get=Mock(return_value=account)
                            client=SimpleNamespace(projects_serviceAccounts=SimpleNamespace(Get=get))
                            with patch.object(util,'GetClientAndMessages',return_value=(client,messages)):
                                response=Describe.Run(None,SimpleNamespace(service_account=email))
                            get.assert_called_once()
                            self.assertEqual(get.call_args.args[0].name,'projects/-/serviceAccounts/'+email)
                            out=io.StringIO();resource_printer.Print(response,'json(email,disabled)',out=out,single=True)
                            parsed=c.strict_json(out.getvalue())
                            # The SDK normalizes wire null to unset; the collector cannot recover that distinction.
                            self.assertEqual(parsed,{'email':email} if kind in ('omitted','null') else {'email':email,'disabled':value})
                            result,ports=self.run_case({target:parsed})
                            self.assertEqual(result['status'],'QUALIFICATION_UNKNOWN' if kind=='true' else 'BUILD_PREREQUISITES_QUALIFIED')
                            if kind=='true':self.assertEqual(ports.calls[-1][0],target)
                    for value in (0,1,'false','true'):
                        with self.subTest(target=target,invalid=value),self.assertRaises(Exception):
                            encoding.DictToMessage({'email':email,'disabled':value},messages.ServiceAccount)
        finally:sys.path[:]=old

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
        self.assertEqual(receipt['observations']['credentialCoverageScope'],'THIS_QUALIFICATION_ONLY')
        self.assertEqual(receipt['observations']['credentialCoveredUntil'],plan('BUILD_QUALIFY')['window']['purgeEnd'])
        self.assertGreater(c.timestamp(receipt['qualifiedUntil']),c.timestamp(receipt['observations']['credentialCoveredUntil']))
        self.assertEqual(result['counts'],{'cli':10,'https':15,'sql':0,'cache':1})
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
                           ('owner_permissions',{'permissions':[]}),('identity',{'email':'foreign','disabled':False}),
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

    def test_billing_pin_and_malformed_values_through_collector(self):
        p=plan('BUILD_QUALIFY');name='billingAccounts/ABCDEF-123456-ABCDEF'
        self.assertEqual(p['resources']['billingAccountSha256'],c.digest(name.encode()))
        with patch.dict(p['resources'],billingAccountSha256=c.digest(name)),patch(__name__+'.plan',return_value=p):
            self.assertEqual(self.run_case()[0]['status'],'QUALIFICATION_UNKNOWN')
        for value in (None,False,12,{},'',name+'/',name.lower(),'billingAccounts/--','billingAccounts/000000-000000-000000'):
            with self.subTest(value=value):
                raw={'projectId':'signmons','billingEnabled':True,'billingAccountName':value}
                self.assertEqual(self.run_case({'billing':raw})[0]['status'],'QUALIFICATION_UNKNOWN')


class RepositoryPolicyHttpTests(unittest.TestCase):
    repository_url = 'https://artifactregistry.googleapis.com/v1/' + t.REPOSITORY
    policy_url = repository_url + ':getIamPolicy?options.requestedPolicyVersion=3'
    setter_url = repository_url + ':setIamPolicy'
    writer = dict(t.GRANTS)['repository']

    def native(self, stage='BUILD'):
        native = object.__new__(t.NativeTransport)
        native.p = plan(stage)
        native.closed = False
        native.active = None
        native.context = {}
        native.owner_token = 'SYNTHETIC_OWNER_TOKEN_1234567890'
        return native

    def call(self, native, name, *, cleanup=False):
        variables = {}
        native.active = (name, variables)
        try:
            return native.http_call(name, variables, 10, cleanup=cleanup)
        finally:
            native.active = None

    @staticmethod
    def response(payload, status=200):
        return status, {}, c.canonical(payload).encode()

    def assert_get(self, wire_call):
        method, url, body, headers, deadline = wire_call.args
        self.assertEqual((method, url, body, deadline), ('GET', self.policy_url, None, 10))
        self.assertEqual(headers, {'Authorization': 'Bearer SYNTHETIC_OWNER_TOKEN_1234567890',
                                   'x-goog-user-project': 'signmons'})

    def assert_set(self, wire_call, expected):
        method, url, body, headers, deadline = wire_call.args
        self.assertEqual((method, url, deadline), ('POST', self.setter_url, 10))
        self.assertEqual(c.strict_json(body), {'policy': expected})
        self.assertEqual(headers, {'Authorization': 'Bearer SYNTHETIC_OWNER_TOKEN_1234567890',
                                   'x-goog-user-project': 'signmons', 'Content-Type': 'application/json'})

    def test_full_conditional_policy_preserved_through_add_and_remove(self):
        native = self.native()
        self.assertTrue(all(native.p['inventory'][name]['kind'] == 'https'
                            for name in ('repository_policy', 'repository_add', 'repository_remove')))
        conditional = {'role': self.writer, 'members': ['user:conditional@example.invalid'],
                       'condition': {'title': 'Unrelated', 'description': 'Preserve this condition',
                                     'expression': 'request.time < timestamp("2030-01-01T00:00:00Z")'}}
        other = {'role': 'roles/artifactregistry.reader', 'members': ['user:reader@example.invalid']}
        writer = {'role': self.writer, 'members': ['user:writer@example.invalid']}
        before = {'version': 3, 'etag': 'BwE=', 'bindings': [other, conditional, writer]}
        added_writer = dict(writer, members=[*writer['members'], t.MEMBER])
        added = {'version': 3, 'etag': 'BwI=', 'bindings': [added_writer, conditional, other]}
        removed = {'version': 3, 'etag': 'BwM=', 'bindings': [other, conditional, writer]}
        with patch.object(t, 'bounded_http', side_effect=[self.response(value)
                          for value in (before, added, added, removed)]) as http:
            observed = self.call(native, 'repository_policy')
            self.assertEqual(observed, before)
            observed['bindings'].clear()
            self.assertEqual(self.call(native, 'repository_add'), {'policySha256': t.repository_policy_digest(added)})
            self.assertEqual(self.call(native, 'repository_policy', cleanup=True), added)
            self.assertEqual(self.call(native, 'repository_remove', cleanup=True),
                             {'policySha256': t.repository_policy_digest(removed)})
        self.assertEqual(http.call_count, 4)
        self.assert_get(http.call_args_list[0])
        self.assert_set(http.call_args_list[1], dict(before, bindings=[other, conditional, added_writer]))
        self.assert_get(http.call_args_list[2])
        self.assert_set(http.call_args_list[3], dict(added, bindings=[writer, conditional, other]))

    def test_version_one_without_conditions_is_usable_but_writes_version_three(self):
        native = self.native()
        before = {'version': 1, 'etag': 'BwE='}
        added = {'version': 1, 'etag': 'BwI=', 'bindings': [{'role': self.writer, 'members': [t.MEMBER]}]}
        with patch.object(t, 'bounded_http', side_effect=[self.response(before), self.response(added)]) as http:
            self.assertEqual(self.call(native, 'repository_policy'), before)
            self.assertEqual(self.call(native, 'repository_add'), {'policySha256': t.repository_policy_digest(added)})
        self.assertEqual(http.call_count, 2)
        self.assert_get(http.call_args_list[0])
        self.assert_set(http.call_args_list[1], dict(added, version=3, etag=before['etag']))

    def test_qualification_reads_version_three_without_retaining_write_snapshot(self):
        native = self.native('BUILD_QUALIFY')
        self.assertEqual(native.p['inventory']['repository_policy']['kind'], 'https')
        self.assertNotIn('repository_add', native.p['inventory'])
        self.assertNotIn('repository_remove', native.p['inventory'])
        raw = {'etag': 'BwE='}
        with patch.object(t, 'bounded_http', return_value=self.response(raw)) as http:
            self.assertEqual(self.call(native, 'repository_policy'), raw)
            with self.assertRaisesRegex(c.Stop, 'REPOSITORY_POLICY_SNAPSHOT'):
                self.call(native, 'repository_add')
        self.assertEqual(http.call_count, 1)
        self.assert_get(http.call_args)

    def test_missing_etag_lossy_alias_and_bad_types_invalidate_prior_snapshot(self):
        valid = {'version': 3, 'etag': 'BwE='}
        lossy = {'role': self.writer + '_withcond_deadbeef', 'members': ['user:other@example.invalid']}
        cases = [({'version': 3}, 'REPOSITORY_POLICY_ETAG'),
                 (dict(valid, etag=''), 'REPOSITORY_POLICY_ETAG'),
                 (dict(valid, bindings=[lossy]), 'REPOSITORY_POLICY_VERSION'),
                 (dict(valid, etag=[]), 'POLICY_OUTPUT'),
                 (dict(valid, version=True), 'POLICY_OUTPUT'),
                 (dict(valid, bindings=None), 'POLICY_OUTPUT')]
        for raw, error in cases:
            with self.subTest(raw=raw):
                native = self.native()
                with patch.object(t, 'bounded_http', side_effect=[self.response(valid), self.response(raw)]) as http:
                    self.call(native, 'repository_policy')
                    with self.assertRaisesRegex(c.Stop, error):
                        self.call(native, 'repository_policy')
                    with self.assertRaisesRegex(c.Stop, 'REPOSITORY_POLICY_SNAPSHOT'):
                        self.call(native, 'repository_add')
                self.assertEqual(http.call_count, 2)
                for wire_call in http.call_args_list:
                    self.assert_get(wire_call)

    def test_wrong_phase_cannot_consume_read_for_a_write(self):
        for name, cleanup in (('repository_add', False), ('repository_remove', True)):
            with self.subTest(name=name):
                native = self.native()
                with patch.object(t, 'bounded_http', return_value=self.response({'etag': 'BwE='})) as http:
                    with self.assertRaisesRegex(c.Stop, 'REPOSITORY_POLICY_SNAPSHOT'):
                        self.call(native, name, cleanup=cleanup)
                    self.call(native, 'repository_policy', cleanup=not cleanup)
                    with self.assertRaisesRegex(c.Stop, 'REPOSITORY_POLICY_SNAPSHOT'):
                        self.call(native, name, cleanup=cleanup)
                self.assertEqual(http.call_count, 1)
                self.assert_get(http.call_args)

    def test_stale_or_mismatched_set_response_cannot_be_retried(self):
        before = {'version': 1, 'etag': 'BwE='}
        expected = {'version': 3, 'etag': 'BwE=', 'bindings': [{'role': self.writer, 'members': [t.MEMBER]}]}
        for response, error in ((self.response({}, 409), 'HTTP_REFUSED'),
                                (self.response({'version': 3, 'etag': 'BwI='}), 'REPOSITORY_POLICY_READBACK')):
            with self.subTest(error=error):
                native = self.native()
                with patch.object(t, 'bounded_http', side_effect=[self.response(before), response]) as http:
                    self.call(native, 'repository_policy')
                    with self.assertRaisesRegex(c.Stop, error):
                        self.call(native, 'repository_add')
                    with self.assertRaisesRegex(c.Stop, 'REPOSITORY_POLICY_SNAPSHOT'):
                        self.call(native, 'repository_add')
                self.assertEqual(http.call_count, 2)
                self.assert_get(http.call_args_list[0])
                self.assert_set(http.call_args_list[1], expected)


class NativeCredentialTests(unittest.TestCase):
    """Real Operation reservation and NativeTransport dispatch; synthetic SQLite only."""
    @contextlib.contextmanager
    def native(self,stage,expiry_offset=None,token='SYNTHETIC_OWNER_TOKEN_1234567890',claimed=None):
        p=plan(stage);p['execution']='EXTERNAL'
        acl=t.load('p08-narrow-access-check-local-20261101/source/access_check.py','sa1_test_cache')
        restore=t.load('p08-restoration-local-20261028/source/restore.py','sa1_test_restore')
        with tempfile.TemporaryDirectory(dir='/private/tmp') as folder:
            root=Path(folder).resolve();operation=root/'operation';operation.mkdir(mode=0o700)
            config=root/'synthetic-config';config.mkdir(mode=0o700);(config/'configurations').mkdir(mode=0o700)
            (config/'active_config').write_text('default\n')
            (config/'configurations/config_default').write_text('[core]\naccount = '+c.OWNER+'\nproject = signmons\n')
            end=c.timestamp(p['window']['purgeEnd'])
            expiry=end+1 if expiry_offset is None else end+expiry_offset
            db=config/'access_tokens.db';connection=sqlite3.connect(db);connection.execute(acl.CACHE_SCHEMA)
            stamp=dt.datetime.fromtimestamp(expiry,dt.timezone.utc).replace(tzinfo=None).isoformat(' ')
            connection.execute('INSERT INTO access_tokens(account_id,access_token,token_expiry) VALUES (?,?,?)',(c.OWNER,token,stamp))
            connection.execute('INSERT INTO access_tokens(account_id,access_token,token_expiry) VALUES (?,?,?)',('foreign@example.invalid','FOREIGN_SECRET_MUST_NOT_READ',stamp))
            connection.commit();connection.close();db.chmod(0o600)
            original=t.load
            def load(path,name):
                if name=='sa1_cache':return acl
                if name=='sa1_cache_environment':return SimpleNamespace(local_environment_gate=lambda:restore.local_environment_gate(env={},config_root=config))
                return original(path,name)
            with patch.object(t,'authorize_native',return_value=c.validate_stage(p)),patch.object(time,'time',return_value=NOW), \
                 patch.object(launch,'canonical_root',return_value=operation),patch.object(t,'load',side_effect=load), \
                 patch.object(acl,'CONFIG_ROOT',config),patch.dict(os.environ,{},clear=True), \
                 patch.object(socket.socket,'connect',side_effect=AssertionError('NETWORK_FORBIDDEN')), \
                 patch.object(t,'owned_process',side_effect=AssertionError('CLI_FORBIDDEN')):
                native=t.NativeTransport(p);native.owner_token=token if claimed is None else claimed
                obj=launch.Operation(p,native,operation,clock=time.time,monotonic=time.monotonic,pause=time.sleep)
                obj.start({})
                before={str(x.relative_to(config)):(x.read_bytes(),x.stat().st_mtime_ns) for x in config.rglob('*') if x.is_file()}
                try:yield p,native,obj,acl,config
                finally:
                    obj.close()
                    self.assertEqual(before,{str(x.relative_to(config)):(x.read_bytes(),x.stat().st_mtime_ns) for x in config.rglob('*') if x.is_file()})
                    self.assertNotIn(token,''.join(x.read_text() for x in operation.glob('*.json')))
                    self.assertEqual(native.owner_token,'')

    def test_stage_purge_horizon_with_real_cache_reader(self):
        for stage in c.LIMITS:
            for offset in (-1,0,1):
                with self.subTest(stage=stage,offset=offset),self.native(stage,offset) as (p,native,obj,acl,config):
                    with patch.object(acl,'read_cached_token',wraps=acl.read_cached_token) as read:
                        if offset<=0:
                            with self.assertRaisesRegex(acl.Stop,'CACHED_TOKEN_EXPIRED'):obj.call('cache')
                        else:self.assertEqual(obj.call('cache'),{'horizonVerified':True})
                        self.assertEqual(read.call_args.args,(config,c.timestamp(p['window']['purgeEnd'])))
                        self.assertEqual(read.call_count,1)
                    self.assertEqual(obj.counts['cache'],1)
                    with self.assertRaises(c.Stop):obj.call('cache')

    def test_missing_or_mismatched_current_owner_token_refuses(self):
        for stage in ('BUILD','DEPLOY'):
            for claimed in ('','DIFFERENT_SYNTHETIC_OWNER_TOKEN'):
                with self.subTest(stage=stage,claimed=claimed),self.native(stage,claimed=claimed) as (_,native,obj,acl,config):
                    with self.assertRaisesRegex(c.Stop,'OWNER_TOKEN_CACHE_MISMATCH'):obj.call('cache')
                    self.assertEqual(obj.calls,1)

    def test_native_billing_and_project_projection_preserve_distinct_hash_conventions(self):
        name='billingAccounts/ABCDEF-123456-ABCDEF'
        with self.native('BUILD_QUALIFY') as (p,native,obj,acl,config):
            number='123456789012';raw={'projectId':'signmons','projectNumber':number,'lifecycleState':'ACTIVE'}
            with patch.object(t,'owned_process',return_value=c.canonical(raw).encode()):obj.call('project')
            self.assertEqual(native.context['number'],number)
            values=[name,None,{},23,'billingAccounts/--',name.lower(),name+'/','billingAccounts/000000-000000-000000']
            for value in values:
                raw={'projectId':'signmons','billingEnabled':True,'billingAccountName':value}
                with self.subTest(value=value),patch.object(t,'owned_process',return_value=c.canonical(raw).encode()):
                    if value==name:self.assertEqual(obj.call('billing'),raw)
                    else:
                        with self.assertRaises(c.Stop):obj.call('billing')
            native.p['resources']['billingAccountSha256']=c.digest(name)
            with patch.object(t,'owned_process',return_value=c.canonical({'billingAccountName':name}).encode()):
                with self.assertRaisesRegex(c.Stop,'BILLING_ACCOUNT'):obj.call('billing')

    def test_installed_sdk_billing_serialization_and_actual_collector(self):
        sdk=Path('/opt/homebrew/Caskroom/gcloud-cli/583.0.0/google-cloud-sdk');old=list(sys.path)
        try:
            sys.path[:0]=[str(sdk/'lib'),str(sdk/'lib/third_party')]
            from apitools.base.py import encoding
            from googlecloudsdk.generated_clients.apis.cloudbilling.v1 import cloudbilling_v1_messages as messages
            from googlecloudsdk.core.resource import resource_printer
            value=encoding.DictToMessage({'projectId':'signmons','billingEnabled':True,'billingAccountName':'billingAccounts/ABCDEF-123456-ABCDEF'},messages.ProjectBillingInfo)
            with tempfile.TemporaryDirectory() as root,patch.dict(os.environ,{'CLOUDSDK_CONFIG':root,'CLOUDSDK_CORE_DISABLE_FILE_LOGGING':'true'}):
                out=io.StringIO();resource_printer.Print(value,'json(projectId,billingEnabled,billingAccountName)',out=out,single=True)
            parsed=c.strict_json(out.getvalue());result,_=CollectorTests().run_case({'billing':parsed})
            self.assertEqual(result['status'],'BUILD_PREREQUISITES_QUALIFIED')
        finally:sys.path[:]=old


class RegistryTests(unittest.TestCase):
    def exchange(self,key,challenge=True,mutate=None,redirect=None):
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
        responses += [(200,{'docker-content-digest':'sha256:'+c.digest(raw)},raw),(200,{'docker-content-digest':md},child)]
        if redirect is not None:
            responses.append((307, {'location':redirect}, b''))
        responses.append((200,{},config))
        native=SimpleNamespace(context={});calls=[]
        def wire(method,url,body,headers,deadline):
            calls.append((method,url,body,headers));return responses.pop(0)
        with patch.object(t,'bounded_http',side_effect=wire):
            step='manifest'
            for _ in range(q.REGISTRY_LIMITS[key]):
                result=q.registry_exchange(native,{'image':key,'step':step},10);step=result['next']
                if step=='done':break
        self.assertEqual(step,'done');self.assertEqual(result['image'],r['image']+'@'+md)
        self.assertLessEqual(len(calls),q.REGISTRY_LIMITS[key]);self.assertFalse(any('/layers/' in u for _,u,_,_ in calls))
        self.assertTrue(all(method=='GET' and body is None for method,_,body,_ in calls))
        self.assertNotIn('SYNTHETIC_PUBLIC_TOKEN',str(native.context));return calls
    def test_node_config_redirect_uses_one_separate_get_without_bearer(self):
        url = 'https://production.cloudfront.docker.com/config?signature=SYNTHETIC'
        calls = self.exchange('node', redirect=url)
        self.assertEqual(len(calls), 6)
        self.assertIn('Authorization', calls[-2][3])
        self.assertEqual(calls[-1], ('GET', url, None, {}))
        with self.assertRaisesRegex(c.Stop, 'REGISTRY_REDIRECT'):
            self.exchange('builder', redirect=url)

    def test_node_config_redirect_rejects_ambiguous_or_unlisted_targets(self):
        host = q.NODE_CONFIG_CDN
        for url in (None, '', '/config', '//'+host+'/config', 'http://'+host+'/config',
                    'https://'+host+'.invalid/config', 'https://user@'+host+'/config',
                    'https://'+host+':80/config', 'https://'+host+':n/config',
                    'https://'+host+'/config#', 'https://'+host+'/bad\\path',
                    'https://'+host+'/bad path', 'https://'+host+'/bad\npath'):
            with self.subTest(url=url), self.assertRaisesRegex(c.Stop, 'REGISTRY_REDIRECT_TARGET'):
                q.node_config_redirect(url)

    def test_reserved_node_hop_is_digest_checked_and_cannot_be_chained(self):
        from types import SimpleNamespace
        url = 'https://production.cloudfront.docker.com/config'
        amd64 = c.canonical({'os':'linux','architecture':'amd64'}).encode()
        arm64 = c.canonical({'os':'linux','architecture':'arm64'}).encode()
        cases = (((307, {'location':url}, b''), amd64, 'REGISTRY_REDIRECT'),
                 ((200, {}, b'{"os":"linux","architecture":"amd64","fixture":true}'), amd64, 'REGISTRY_PLATFORM'),
                 ((200, {}, arm64), arm64, 'REGISTRY_PLATFORM'))
        for response, expected, error in cases:
            native = object.__new__(t.NativeTransport)
            native.p = plan('BUILD_QUALIFY')
            v = {'image':'node','step':'config_redirect'}
            native.active = ('registry_config_redirect', v)
            native.context = {'registry_node':{'next':'config_redirect','exchanges':5,'redirect':url,
                                               'config':'sha256:'+c.digest(expected)}}
            with self.subTest(error=error), patch.object(t,'bounded_http',return_value=response) as http:
                with self.assertRaisesRegex(c.Stop,error):
                    native.http_call('registry_config_redirect',v,10)
                http.assert_called_once_with('GET',url,None,{},10)
                self.assertNotIn('redirect',native.context['registry_node'])

    def test_collector_reserves_node_config_hop_under_its_own_vector(self):
        original = Ports.call
        def port(ports, name, variables, deadline, cleanup):
            if name == 'registry_metadata' and variables == {'image':'node','step':'manifest'}:
                ports.calls.append((name, variables, cleanup))
                return {'next':'config_redirect'}
            if name == 'registry_config_redirect':
                ports.calls.append((name, variables, cleanup))
                return {'next':'done','image':INPUTS['node']}
            return original(ports,name,variables,deadline,cleanup)
        with patch.object(Ports,'call',new=port):
            result, ports = CollectorTests().run_case()
        self.assertEqual(result['status'],'BUILD_PREREQUISITES_QUALIFIED')
        self.assertEqual(result['counts']['https'],16)
        self.assertIn(('registry_config_redirect',{'image':'node','step':'config_redirect'},False),ports.calls)

    def test_actual_registry_protocol_both_hosts(self):
        for key in q.REGISTRIES:
            with self.subTest(key=key):self.exchange(key);self.exchange(key,False)
    def test_ambiguous_platform_and_challenge_refused(self):
        with self.assertRaises(c.Stop):self.exchange('node',mutate=lambda index,_:index['manifests'].append(copy.deepcopy(index['manifests'][0])))
        for challenge in ('Bearer realm="https://evil.invalid",service="registry.docker.io",scope="repository:library/node:pull"','Basic bad'):
            with patch.object(t,'bounded_http',return_value=(401,{'www-authenticate':challenge},b'')),self.assertRaises(c.Stop):
                q.registry_exchange(SimpleNamespace(context={}),{'image':'node','step':'manifest'},10)
    def test_metadata_failures_retain_fixed_categories_through_collector(self):
        original = Ports.call
        cases = (
            ((307, {'location':'https://private.invalid/PRIVATE_SENTINEL'}, b''), 'REDIRECT'),
            ((404, {}, b'PRIVATE_SENTINEL'), 'HTTP'),
            ((200, {}, b'not-json PRIVATE_SENTINEL'), 'RESPONSE_SHAPE'),
            ((200, {}, b'{"schemaVersion":2}'), 'DIGEST'),
            (c.Stop('HTTP_UNCONFIRMED'), 'TRANSPORT_UNCONFIRMED'),
            (c.Stop('HTTP_DEADLINE'), 'CLOCK_OR_DEADLINE'),
            (RuntimeError('PRIVATE_SENTINEL'), 'UNKNOWN'),
            (c.Stop('PRIVATE_SENTINEL'), 'UNKNOWN'),
            (KeyboardInterrupt(), 'INTERRUPTED'),
        )
        def port(ports, name, variables, deadline, cleanup):
            if name != 'registry_metadata':
                return original(ports, name, variables, deadline, cleanup)
            ports.calls.append((name, variables, cleanup))
            return q.registry_exchange(SimpleNamespace(context={}), variables, deadline)
        for response, category in cases:
            with self.subTest(category=category), patch.object(Ports, 'call', new=port), \
                    patch.object(t, 'bounded_http', side_effect=[response]) as http:
                result, ports = CollectorTests().run_case()
                self.assertEqual(result['status'], 'QUALIFICATION_UNKNOWN')
                self.assertIsNone(result['receipt'])
                self.assertEqual(result['residuals'], ['QUALIFICATION_UNCONFIRMED',
                                                        'REGISTRY_CHECK_NODE_MANIFEST_'+category])
                self.assertNotIn('PRIVATE_SENTINEL', c.canonical(result))
                self.assertEqual(http.call_count, 1)
                self.assertTrue(ports.closed)

    def test_diagnostic_names_builder_step_and_latest_attempt_on_exchange_limit(self):
        original = Ports.call
        for fail, expected in ((True, 'AUTHENTICATED_DIGEST'), (False, 'AUTHENTICATED_EXCHANGE_LIMIT')):
            def port(ports, name, variables, deadline, cleanup):
                if name != 'registry_metadata' or variables['image'] == 'node':
                    return original(ports, name, variables, deadline, cleanup)
                ports.calls.append((name, variables, cleanup))
                if variables['step'] == 'manifest':
                    return {'next':'authenticated'}
                if fail:
                    raise c.Stop('REGISTRY_DIGEST')
                return {'next':'authenticated'}
            with self.subTest(expected=expected), patch.object(Ports, 'call', new=port):
                result, ports = CollectorTests().run_case()
                self.assertEqual(result['residuals'], ['QUALIFICATION_UNCONFIRMED',
                                                        'REGISTRY_CHECK_BUILDER_'+expected])
                self.assertIsNone(result['receipt'])
                self.assertEqual(sum(n == 'registry_metadata' for n, _, _ in ports.calls), 3 if fail else 6)

    def test_no_arbitrary_exchange_or_redirect(self):
        for variables in ({'image':'foreign','step':'manifest'},{'image':'node','step':'config'},{'image':'node','step':'manifest','url':'https://evil.invalid'}):
            with patch.object(t,'bounded_http',side_effect=AssertionError('dispatch')),self.assertRaises(c.Stop):q.registry_exchange(SimpleNamespace(context={}),variables,10)
        with patch.object(t,'bounded_http',return_value=(302,{'location':'https://evil.invalid'},b'')),self.assertRaises(c.Stop):
            q.registry_exchange(SimpleNamespace(context={}),{'image':'node','step':'manifest'},10)


if __name__=='__main__':unittest.main()
