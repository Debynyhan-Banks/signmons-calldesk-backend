import time
import contextlib,copy,datetime as dt,hashlib,io,json,os,socket,subprocess,tempfile,unittest
from pathlib import Path
from unittest.mock import patch

import composed_qualification as model
import qualification_launch as launch
from test_composed_qualification import NOW,access,cloud,database,firebase,plan


def binding(p):
    environment=[{"name":"A"},{"name":"B"}]
    b={"mode":"P08_READ_ONLY_QUALIFICATION_LAUNCH","localPreparationSha256":launch.LOCAL_PREPARATION_SHA256,"operationProposalSha256":"9"*64,"planSha256":model.digest(p),"sourceManifestSha256":launch.source_manifest_sha256(),"externalReadAuthorized":True,"mutationsAuthorized":False,"allowanceUsd":0,"automaticRetryAllowed":False,"operationId":p["operationId"],"prospectiveOperationId":p["prospectiveOperationId"],"cliLimit":26,"httpsLimit":10,"sqlLimit":2,"candidateImage":"us-east5-docker.pkg.dev/signmons/signmons/signmons-calldesk-backend@sha256:"+"a"*64,"environmentSha256":model.digest(environment),"normalRevision":"signmons-calldesk-staging-app013dbrot2","databasePassword":"private-password"}
    b["ownerApproval"]={"decision":"APPROVE_EXACT_P08_READ_ONLY_QUALIFICATION","owner":"Debynyhan Banks","operationId":p["operationId"],"operationProposalSha256":b["operationProposalSha256"],"bindingSha256":model.digest({k:v for k,v in b.items() if k!="databasePassword"})}
    return b


UID="11111111-2222-4333-8444-555555555555"
def database_raw():
    return {"jobCount":1,"job":{"id":model.JOB,"tenantId":model.TENANT,"policySnapshot":{"intakeAdmission":{"version":1,"humanReviewed":True}},"calendarEventId":None},"tenantCount":1,"tenant":{"id":model.TENANT,"status":"ACTIVE"},"operatorCount":1,"operator":{"id":UID,"tenantId":model.TENANT,"email":launch.TARGET_EMAIL,"fullName":launch.TARGET_NAME,"role":"ADMIN","status":"DISABLED"},"calendarCount":0,"roleCount":0,"sessionCount":0}


def controlled_raw():
    raw=database_raw()
    draft={'currency':'usd','serviceFeeRequired':False,'serviceFeeCents':None,'depositRequired':True,
           'depositPolicy':{'kind':'fixed','amountCents':9900},'emergencyFeePolicy':{'kind':'none'},
           'paymentGateMode':'fail_closed','webhookValidationRequired':True}
    approved={'draft':draft,'actorId':'synthetic-owner','approvedAt':'2026-01-01T00:00:00.000Z'}
    raw['tenant']['paymentPolicy']={'version':1,'draft':copy.deepcopy(draft),'approved':approved}
    raw['job']['policySnapshot']['intakeAdmission']={'version':2,'actorId':'signmons-intake-admission-v1',
        'paymentApprovedAt':approved['approvedAt'],'paymentDigest':hashlib.sha256(json.dumps(approved,separators=(',',':')).encode()).hexdigest()}
    return raw


class AdmissionContractTests(unittest.TestCase):
    def check(self,raw):return launch.payment_admission_exact(raw['job'],raw['tenant'],1800000000)
    def test_supported_admission_and_jsonb_field_order(self):
        self.assertTrue(self.check(database_raw()))
        raw=controlled_raw();self.assertTrue(self.check(raw))
        self.assertTrue(self.check(json.loads(json.dumps(raw,sort_keys=True))))
        self.assertNotIn('humanReviewed',raw['job']['policySnapshot']['intakeAdmission'])
        raw['tenant']['paymentPolicy']['approved']['draft']['depositPolicy']['amountCents']=9900.0
        self.assertTrue(self.check(raw))
    def test_missing_stale_foreign_malformed_and_forged_admission(self):
        cases=[('version',True),('version',1),('version',3),('actorId','foreign'),('paymentApprovedAt','2026-01-02T00:00:00.000Z'),
               ('paymentDigest','0'*64),('paymentDigest',None),('humanReviewed',True)]
        for key,value in cases:
            with self.subTest(key=key,value=value):
                raw=controlled_raw();raw['job']['policySnapshot']['intakeAdmission'][key]=value;self.assertFalse(self.check(raw))
        for value in (None,[],{},True):
            raw=controlled_raw();raw['tenant']['paymentPolicy']=value;self.assertFalse(self.check(raw))
        for key,value in [('approvedAt','2099-01-01T00:00:00.000Z'),('actorId',''),('draft',None)]:
            raw=controlled_raw();raw['tenant']['paymentPolicy']['approved'][key]=value;self.assertFalse(self.check(raw))
        for key,value in [('currency','eur'),('depositRequired',1),('serviceFeeCents',False),('webhookValidationRequired',1),('extra','private-canary')]:
            raw=controlled_raw();raw['tenant']['paymentPolicy']['approved']['draft'][key]=value;self.assertFalse(self.check(raw))
        raw=database_raw();del raw['job']['policySnapshot']['intakeAdmission']['version'];self.assertFalse(self.check(raw))
    def test_digest_matches_actual_application_profile_normalization(self):
        # Compile the existing TS validator in memory; no alternate policy implementation in this oracle.
        repo=Path(__file__).resolve().parents[4]
        script="""const fs=require('fs'),ts=require('typescript'),crypto=require('crypto');
require.extensions['.ts']=(m,f)=>m._compile(ts.transpileModule(fs.readFileSync(f,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,f);
const {profile}=require('./src/tenants/organization-payment-policy.ts');
const p=profile(JSON.parse(fs.readFileSync(0,'utf8')));
process.stdout.write(crypto.createHash('sha256').update(JSON.stringify(p.approved)).digest('hex'));"""
        raw=controlled_raw();policy=raw['tenant']['paymentPolicy'];policy['approved']['actorId']='synthetic-é-owner'
        output=subprocess.run(['node','-e',script],cwd=repo,input=json.dumps(policy,sort_keys=True),text=True,capture_output=True,check=True).stdout
        raw['job']['policySnapshot']['intakeAdmission']['paymentDigest']=output
        self.assertTrue(self.check(raw))


class FakeIO:
    def __init__(self,b,p):self.b=b;self.p=p;self.calls=[];self.closed=False;self.override={}
    def cli(self,d,deadline):
        self.calls.append(("cli",d));i=d["id"]
        values={"owner":[{"account":model.OWNER,"status":"ACTIVE"}],"config":{"core":{"project":model.PROJECT},"auth":{}},"project":{"projectId":model.PROJECT,"projectNumber":"123456789012","lifecycleState":"ACTIVE"},"billing_project":{"billingAccountName":"billingAccounts/ABCDEF-123456","billingEnabled":True,"projectId":model.PROJECT},"billing_account":{"open":True},"service":{"status":{"latestReadyRevisionName":launch.REVISION,"traffic":[{"revisionName":self.b["normalRevision"],"percent":100},{"revisionName":launch.REVISION,"percent":0}]}},"revision":{"metadata":{"name":launch.REVISION},"spec":{"serviceAccountName":model.IDENTITY,"containers":[{"image":self.b["candidateImage"],"env":[{"name":"A"},{"name":"B"}]}]},"status":{"conditions":[{"type":"Ready","status":"True"}]}},"identity":{"email":model.IDENTITY,"disabled":True,"uniqueId":"123"},"project_policy":{"bindings":[]},"identity_policy":{"bindings":[]},"lookup_role":{"name":model.LOOKUP_ROLE,"includedPermissions":["firebaseauth.users.get"],"stage":"GA","deleted":False},"signing_role":{"name":model.SIGNING_ROLE,"includedPermissions":["iam.serviceAccounts.signBlob"],"stage":"GA","deleted":False},"token":{"accessToken":"x"*32}}
        if i.startswith("secret_state_"):v={"name":i,"state":"DISABLED"}
        elif i.startswith("secret_policy_"):v={"bindings":[],"etag":"x","version":1}
        else:v=values[i]
        return copy.deepcopy(self.override.get(i,v))
    def https(self,d,token,deadline):
        self.calls.append(("https",d));i=d["id"]
        if i.startswith("service_"):v={"status":200,"body":{"state":"ENABLED"}}
        elif i=="project_permissions":v={"status":200,"body":{"permissions":list(model.PERMISSIONS)}}
        elif i=="identity_permissions":v={"status":200,"body":{"permissions":list(model.PERMISSIONS)}}
        elif i=="key_absence":v={"status":404,"body":{"error":{"status":"NOT_FOUND"}}}
        else:v={"status":200,"body":{"users":[{"localId":UID,"disabled":True,"email":launch.TARGET_EMAIL,"displayName":launch.TARGET_NAME,"customAttributes":json.dumps({"tenantId":model.TENANT,"role":"admin","testOnly":True}),"validSince":str(launch.REVOCATION_LOWER_BOUND_MS//1000)}]}}
        return copy.deepcopy(self.override.get(i,v))
    def sql(self,d,password,deadline):
        self.calls.append(("sql",d));v=database_raw() if d["id"]=="qualification" else {"sessionsAbsent":True};return copy.deepcopy(self.override.get(d["id"],v))
    def close(self,deadline):self.calls.append(("close",None));self.closed=True;return True


class Tests(unittest.TestCase):
    def setUp(self):
        self.patchers=[patch.object(launch,"PROJECT_NUMBER_SHA256",model.digest("123456789012")),patch.object(launch,"BILLING_ACCOUNT_SHA256",hashlib.sha256(b"billingAccounts/ABCDEF-123456").hexdigest()),patch.object(launch,"TARGET_SHA256",hashlib.sha256(json.dumps(database_raw()["operator"],separators=(",",":")).encode()).hexdigest())]
        for item in self.patchers:item.start()
        self.p=plan();self.b=binding(self.p);self.io=FakeIO(self.b,self.p);self.tmp=tempfile.TemporaryDirectory(prefix="p08-launch-");os.chmod(self.tmp.name,0o700)
    def tearDown(self):
        self.tmp.cleanup()
        for item in reversed(self.patchers):item.stop()
    def adapter(self):return launch.Adapter(self.b,self.p,self.io,lambda:NOW)
    def test_exact_serialized_contracts_are_read_only(self):
        cli=launch.cli_contract();self.assertEqual(len(cli),26);self.assertTrue(all(x["argv"][0]==launch.GCLOUD for x in cli));self.assertFalse(any(a in {"create","delete","enable","disable","add-iam-policy-binding","remove-iam-policy-binding","set-iam-policy"} for x in cli for a in x["argv"]))
        http=(*launch.access_https_contract("123456789012",self.p["prospectiveKeyId"]),launch.firebase_https_contract(UID));self.assertEqual(len(http),10);self.assertTrue(all(x["method"] in {"GET","POST"} for x in http));self.assertFalse(any(s in x["url"] for x in http for s in (":enable",":signBlob","keyString","accounts:update")))
        sql=launch.sql_contract();self.assertEqual(len(sql),2);self.assertTrue(all(x["readOnly"] for x in sql));self.assertNotIn("UPDATE",json.dumps(sql));self.assertNotIn("DELETE FROM",json.dumps(sql));self.assertNotIn("INSERT",json.dumps(sql))
    def test_fake_transport_proves_exact_counts_and_positive_model(self):
        a=self.adapter();result=model.Coordinator(self.p,a,self.tmp.name,clock=lambda:NOW).run();self.assertEqual(result["status"],"P08_COMPOSED_QUALIFICATION_LOCAL_VERIFIED")
        self.assertEqual(sum(k=="cli" for k,_ in self.io.calls),26);self.assertEqual(sum(k=="https" for k,_ in self.io.calls),10);self.assertEqual(sum(k=="sql" for k,_ in self.io.calls),2);self.assertTrue(self.io.closed);self.assertIsNone(a.token);self.assertIsNone(a.binding["databasePassword"])
    def test_https_output_stop_records_only_fixed_descriptor_id(self):
        descriptors=(*launch.access_https_contract("123456789012",self.p["prospectiveKeyId"]),launch.firebase_https_contract(UID))
        self.assertEqual({item["id"] for item in descriptors},launch.HTTPS_DESCRIPTOR_IDS)
        for descriptor in descriptors:
            for raw,category in ((b"private-response-not-json","INVALID_JSON"),(b"\xffprivate-response","INVALID_UTF8"),(b"x"*(launch.MAX_OUTPUT+1),"OVERSIZE")):
                with self.subTest(request=descriptor["id"],category=category):
                    self.io.override[descriptor["id"]]={"status":200,"body":raw}
                    with self.assertRaises(model.Stop) as raised:self.adapter()._https(descriptor)
                    self.assertEqual(str(raised.exception),"HTTPS_OUTPUT:"+descriptor["id"]+":"+category)
                    self.assertNotIn("private-response",str(raised.exception))
            self.io.override.pop(descriptor["id"],None)
        self.io.override["service_0"]={"status":200,"body":b"private-response-not-json"}
        result=model.Coordinator(self.p,self.adapter(),self.tmp.name,clock=lambda:NOW).run()
        self.assertEqual(result["failure"],"HTTPS_OUTPUT:service_0:INVALID_JSON")
        saved=(Path(self.tmp.name)/"journal.json").read_text()
        self.assertNotIn("private-response",saved)
        self.assertNotIn("https://",saved)
        self.assertNotIn("accessToken",saved)
        self.assertEqual(self.io.calls[-1][0],"close")
    def test_https_wrong_shape_refuses_without_invented_category(self):
        descriptor=launch.access_https_contract("123456789012",self.p["prospectiveKeyId"])[1]
        self.io.override[descriptor["id"]]={"status":200,"body":b"42"}
        with self.assertRaises(model.Stop) as raised:self.adapter()._https(descriptor)
        self.assertEqual(str(raised.exception),"HTTPS_OUTPUT:"+descriptor["id"])
        self.io.override[descriptor["id"]]={"status":200,"body":b'{"state":"ENABLED"}'}
        self.assertEqual(self.adapter()._https(descriptor)["body"],{"state":"ENABLED"})
    def test_https_output_from_transport_is_labeled_and_foreign_id_refuses_before_call(self):
        descriptor=launch.access_https_contract("123456789012",self.p["prospectiveKeyId"])[0]
        self.io.https=lambda *_:(_ for _ in ()).throw(model.Stop("HTTPS_OUTPUT"))
        with self.assertRaises(model.Stop) as raised:self.adapter()._https(descriptor)
        self.assertEqual(str(raised.exception),"HTTPS_OUTPUT:"+descriptor["id"])
        self.io.https=lambda *_:(_ for _ in ()).throw(model.Stop("HTTPS_OUTPUT_OVERSIZE"))
        with self.assertRaises(model.Stop) as raised:self.adapter()._https(descriptor)
        self.assertEqual(str(raised.exception),"HTTPS_OUTPUT:"+descriptor["id"]+":OVERSIZE")
        before=len(self.io.calls)
        with self.assertRaises(model.Stop) as raised:self.adapter()._https({"id":"foreign","url":"https://invalid.example"})
        self.assertEqual(str(raised.exception),"HTTPS_DESCRIPTOR_SCOPE")
        self.assertEqual(len(self.io.calls),before)
    def test_native_https_oversize_is_fixed_category_without_response_retention(self):
        class OversizeResponse:
            status=200
            def __enter__(self):return self
            def __exit__(self,*_):return False
            def read(self,limit):return b"private-body"+b"x"*limit
            def close(self):pass
        descriptor=launch.access_https_contract("123456789012",self.p["prospectiveKeyId"])[1]
        with patch("urllib.request.build_opener",return_value=type("Opener",(),{"open":lambda self,*a,**k:OversizeResponse()})()),self.assertRaises(model.Stop) as raised:
            launch.NativeIO(lambda:NOW,self.p["operationId"]).https(descriptor,"x"*32,NOW+10)
        self.assertEqual(str(raised.exception),"HTTPS_OUTPUT_OVERSIZE")
        self.assertNotIn("private-body",str(raised.exception))
    def test_retired_traffic_accepts_absent_or_explicit_zero_candidate(self):
        normal={"revisionName":self.b["normalRevision"],"percent":100}
        for rows in ([normal], [normal,{"revisionName":"other-retired-revision","percent":0}],
                     [normal,{"revisionName":launch.REVISION,"percent":0}]):
            with self.subTest(rows=len(rows)):
                self.assertTrue(launch.traffic_retired(rows,self.b["normalRevision"]))
                self.tearDown();self.setUp()
                self.io.override["service"]={"status":{"traffic":rows}}
                result=model.Coordinator(self.p,self.adapter(),self.tmp.name,clock=lambda:NOW).run()
                self.assertEqual(result["verdict"],"QUALIFIED")
                self.assertEqual(self.io.calls[-1][0],"close")
    def test_retired_traffic_rejects_unsafe_or_ambiguous_routing(self):
        normal={"revisionName":self.b["normalRevision"],"percent":100}
        candidate={"revisionName":launch.REVISION,"percent":0}
        bad=[
            [candidate],
            [{"revisionName":self.b["normalRevision"],"percent":99},candidate],
            [normal,{"revisionName":launch.REVISION,"percent":1}],
            [normal,{"revisionName":"foreign-revision","percent":1}],
            [normal,{"revisionName":launch.REVISION}],
            [{**normal,"tag":"app013-p07-atomic"}],
            [normal,{**candidate,"tag":"app013-p07-atomic"}],
        ]
        for rows in bad:
            with self.subTest(rows=rows):
                self.tearDown();self.setUp()
                self.io.override["service"]={"status":{"traffic":rows}}
                result=model.Coordinator(self.p,self.adapter(),self.tmp.name,clock=lambda:NOW).run()
                self.assertEqual(result["verdict"],"DRIFT")
                self.assertEqual(self.io.calls[-1][0],"close")
        malformed=[[],[normal,normal],[normal,candidate,candidate],[{"revisionName":self.b["normalRevision"],"percent":True}],
                   [{"revisionName":self.b["normalRevision"],"percent":-1}],
                   [{"revisionName":self.b["normalRevision"],"percent":"100"}],
                   [{"revisionName":self.b["normalRevision"],"percent":101}],
                   [{"percent":100}],[{"revisionName":self.b["normalRevision"],"percent":100,"tag":123}],
                   [normal]*21]
        for rows in malformed:
            with self.subTest(malformed=rows):
                self.tearDown();self.setUp()
                self.io.override["service"]={"status":{"traffic":rows}}
                result=model.Coordinator(self.p,self.adapter(),self.tmp.name,clock=lambda:NOW).run()
                self.assertEqual(result["verdict"],"UNKNOWN")
                self.assertEqual(result["failure"],"SERVICE_OUTPUT")
                self.assertEqual(self.io.calls[-1][0],"close")
    def test_config_output_accepts_only_two_exact_safe_shapes(self):
        self.assertEqual(launch.config_output_shape({"core":{"project":model.PROJECT}}),"AUTH_SECTION_OMITTED")
        self.assertEqual(launch.config_output_shape({"core":{"project":model.PROJECT},"auth":{}}),"AUTH_SECTION_EMPTY")
        self.io.override["config"]={"core":{"project":model.PROJECT}}
        result=model.Coordinator(self.p,self.adapter(),self.tmp.name,clock=lambda:NOW).run();self.assertEqual(result["verdict"],"QUALIFIED")
    def test_config_output_rejects_every_other_shape(self):
        values=[
            {"core":{"project":"foreign"}},
            {"core":{}},
            {"auth":{}},
            {"core":{"project":model.PROJECT,"extra":True}},
            {"core":{"project":model.PROJECT},"auth":{"impersonate_service_account":"foreign"}},
            {"core":{"project":model.PROJECT},"auth":{},"extra":True},
            [],
            "not-json",
        ]
        for value in values:
            self.tearDown();self.setUp();self.io.override["config"]=value
            result=model.Coordinator(self.p,self.adapter(),self.tmp.name,clock=lambda:NOW).run()
            expected="CLI_OUTPUT" if value=="not-json" else "CONFIG_OUTPUT"
            self.assertEqual(result["verdict"],"UNKNOWN");self.assertEqual(result["failure"],expected);self.assertEqual(self.io.calls[-1][0],"close")
    def test_native_io_refuses_ambient_credential_and_database_overrides(self):
        cases=[
            {"GOOGLE_APPLICATION_CREDENTIALS":"foreign.json"},
            {"CLOUDSDK_AUTH_IMPERSONATE_SERVICE_ACCOUNT":"foreign@example.invalid"},
            {"CLOUDSDK_AUTH_ACCESS_TOKEN":"private"},
            {"DATABASE_URL":"postgres://foreign"},
            {"PGHOST":"foreign"},
        ]
        for values in cases:
            with self.subTest(values=tuple(values)),patch.dict(os.environ,values,clear=True),self.assertRaises(model.Stop):
                launch.NativeIO(lambda:NOW,self.p["operationId"])
    def test_native_refuses_before_process_network_or_environment(self):
        output=io.StringIO()
        with patch("subprocess.Popen",side_effect=AssertionError("no process")),patch("socket.socket",side_effect=AssertionError("no network")),patch.dict(os.environ,{"GOOGLE_APPLICATION_CREDENTIALS":"do-not-read"}),contextlib.redirect_stdout(output):
            code=launch.native()
        self.assertEqual(code,2);self.assertEqual(output.getvalue().strip(),"P08_COMPOSED_QUALIFICATION_LAUNCH_REFUSED_UNBOUND")
    def test_binding_drift_refuses_before_transport(self):
        changes={"mode":"bad","localPreparationSha256":"0"*64,"operationProposalSha256":"bad","planSha256":"0"*64,"sourceManifestSha256":"0"*64,"externalReadAuthorized":False,"mutationsAuthorized":True,"allowanceUsd":1,"automaticRetryAllowed":True,"operationId":"bad","prospectiveOperationId":"bad","cliLimit":27,"httpsLimit":11,"sqlLimit":3}
        for key,value in changes.items():
            b=copy.deepcopy(self.b);b[key]=value
            with self.subTest(key=key),self.assertRaises(model.Stop):launch.Adapter(b,self.p,self.io,lambda:NOW)
        self.assertEqual(self.io.calls,[])
    def test_each_domain_drift_and_denial_stops_with_closeout(self):
        cases=[("project",{"projectId":"other","projectNumber":"123456789012","lifecycleState":"ACTIVE"},"DRIFT"),("service_0",{"status":403,"body":{"error":{"status":"PERMISSION_DENIED"}}},"UNKNOWN"),("key_absence",{"status":200,"body":{"name":"collision"}},"NOT_READY"),("qualification",{**database_raw(),"jobCount":0},"DRIFT"),("firebase",{"status":403,"body":{"error":{"status":"PERMISSION_DENIED"}}},"UNKNOWN")]
        for key,value,verdict in cases:
            with self.subTest(key=key):
                self.tearDown();self.setUp();self.io.override[key]=value
                result=model.Coordinator(self.p,self.adapter(),self.tmp.name,clock=lambda:NOW).run();self.assertEqual(result["verdict"],verdict);self.assertEqual(self.io.calls[-1][0],"close")
    def test_malformed_extra_and_oversize_outputs_refuse_and_close(self):
        for value in ("not-json",b"x"*(launch.MAX_OUTPUT+1),{"unexpected":True}):
            self.tearDown();self.setUp();self.io.override["owner"]=value
            result=model.Coordinator(self.p,self.adapter(),self.tmp.name,clock=lambda:NOW).run();self.assertEqual(result["verdict"],"UNKNOWN");self.assertEqual(self.io.calls[-1][0],"close")
    def test_closeout_failure_never_qualifies(self):
        self.io.override["closeout"]={"sessionsAbsent":False};result=model.Coordinator(self.p,self.adapter(),self.tmp.name,clock=lambda:NOW).run();self.assertEqual(result["status"],"CONTAINMENT_UNCONFIRMED")
    def test_closeout_mode_cannot_perform_normal_reads(self):
        adapter=launch.Adapter(self.b,self.p,self.io,lambda:NOW,mode="closeout")
        self.assertTrue(adapter.closeout(adapter.times["closeoutEnd"]));self.assertEqual([kind for kind,_ in self.io.calls],["sql","close"]);self.assertEqual(self.io.calls[0][1]["id"],"closeout")
    def test_database_projection_never_synthesizes_missing_facts(self):
        changes=[("jobCount",0),("tenantCount",0),("operatorCount",0),("calendarCount",1),("roleCount",1),("sessionCount",1)]
        for key,value in changes:
            with self.subTest(key=key):
                self.tearDown();self.setUp();raw=database_raw();raw[key]=value;self.io.override["qualification"]=raw
                result=model.Coordinator(self.p,self.adapter(),self.tmp.name,clock=lambda:NOW).run();self.assertNotEqual(result["verdict"],"QUALIFIED")
        for key,value in [("email","foreign@example.invalid"),("role","OWNER"),("status","ACTIVE"),("tenantId","40000000-0000-4000-8000-000000000001")]:
            with self.subTest(operator=key):
                self.tearDown();self.setUp();raw=database_raw();raw["operator"][key]=value;self.io.override["qualification"]=raw
                result=model.Coordinator(self.p,self.adapter(),self.tmp.name,clock=lambda:NOW).run();self.assertNotEqual(result["verdict"],"QUALIFIED")
    def test_firebase_claims_and_revocation_are_parsed_and_bounded(self):
        boundary=str(launch.REVOCATION_LOWER_BOUND_MS//1000)
        for patch_value in [{"customAttributes":"{}"},{"validSince":str(int(boundary)-1)},{"validSince":"-1"},{"validSince":"1.5"},{"validSince":"9223372036854775808"},{"validSince":None},{"localId":"40000000-0000-4000-8000-000000000001"},{"tokensValidAfterTime":"2026-10-26T13:18:00Z"}]:
            self.tearDown();self.setUp();user={"localId":UID,"disabled":True,"email":launch.TARGET_EMAIL,"displayName":launch.TARGET_NAME,"customAttributes":json.dumps({"tenantId":model.TENANT,"role":"admin","testOnly":True}),"validSince":boundary};user.update(patch_value);self.io.override["firebase"]={"status":200,"body":{"users":[user]}}
            self.assertNotEqual(model.Coordinator(self.p,self.adapter(),self.tmp.name,clock=lambda:NOW).run()["verdict"],"QUALIFIED")
        self.tearDown();self.setUp();sdk_only={"localId":UID,"disabled":True,"email":launch.TARGET_EMAIL,"displayName":launch.TARGET_NAME,"customAttributes":json.dumps({"tenantId":model.TENANT,"role":"admin","testOnly":True}),"tokensValidAfterTime":"2026-10-26T13:18:00Z"};self.io.override["firebase"]={"status":200,"body":{"users":[sdk_only]}};self.assertNotEqual(model.Coordinator(self.p,self.adapter(),self.tmp.name,clock=lambda:NOW).run()["verdict"],"QUALIFIED")
    def test_exact_private_input_purge_checks_scope_mode_and_absence(self):
        directory=Path(self.tmp.name);paths=[directory/"plan.json",directory/"binding.json"]
        for path in paths:path.write_text("{}\n");os.chmod(path,0o600)
        self.assertTrue(launch.purge_private_inputs(directory,paths));self.assertTrue(all(not path.exists() for path in paths));receipt=json.loads((directory/"private-input-retirement.json").read_text());self.assertTrue(receipt["privateInputsAbsent"]);self.assertEqual(receipt["absence"],{"plan.json":True,"binding.json":True})
    def test_native_sql_executes_only_exact_read_contract_without_locked_substitution(self):
        completed=subprocess.CompletedProcess([],0,stdout=json.dumps(database_raw()).encode(),stderr=b"")
        with patch.object(launch.NativeIO,"_owned_run",return_value=completed.stdout) as run:
            value=launch.NativeIO(lambda:NOW,self.p["operationId"]).sql(launch.sql_contract()[0],"private-password",NOW+10)
        self.assertEqual(value,database_raw());argv=run.call_args.args[0];self.assertIn(launch.QUALIFICATION_SQL,argv);self.assertNotIn("private-password",argv);self.assertEqual(run.call_args.args[1]["PGSSLMODE"],"verify-full");self.assertNotIn("DATABASE_URL",run.call_args.args[1])
    def test_valid_legacy_external_binding_is_now_refused_before_credentials(self):
        directory=Path(self.tmp.name);paths=[directory/'plan.json',directory/'binding.json']
        for path,value in zip(paths,[self.p,self.b]):path.write_text(json.dumps(value));os.chmod(path,0o600)
        with patch.object(model.time,'time',return_value=NOW),patch('getpass.getpass') as password,patch.object(launch,'NativeIO') as native:
            with self.assertRaisesRegex(model.Stop,'CURRENT_NATIVE_ENTRY_UNBOUND'):
                launch.native(['--qualify',str(paths[0]),str(paths[1]),str(directory)])
            password.assert_not_called();native.assert_not_called()
        self.assertTrue(all(not path.exists() for path in paths))

    def test_bound_stop_purges_exact_inputs_before_any_password_prompt(self):
        directory=Path(self.tmp.name);paths=[directory/"plan.json",directory/"binding.json"]
        paths[0].write_text(json.dumps(self.p));bad={**self.b,"externalReadAuthorized":False};paths[1].write_text(json.dumps(bad))
        for path in paths:os.chmod(path,0o600)
        with patch("getpass.getpass",side_effect=AssertionError("credential prompt forbidden")),self.assertRaises(model.Stop):launch.native(["--qualify",str(paths[0]),str(paths[1]),str(directory)])
        self.assertTrue(all(not path.exists() for path in paths));self.assertTrue(json.loads((directory/"private-input-retirement.json").read_text())["privateInputsAbsent"])
    def test_disabled_service_and_role_definition_drift_are_not_ready_or_drift(self):
        self.io.override["service_0"]={"status":200,"body":{"state":"DISABLED"}}
        result=model.Coordinator(self.p,self.adapter(),self.tmp.name,clock=lambda:NOW).run();self.assertEqual(result["verdict"],"NOT_READY")
        self.tearDown();self.setUp();self.io.override["lookup_role"]={"name":model.LOOKUP_ROLE,"includedPermissions":["foreign.permission"],"stage":"GA","deleted":False}
        result=model.Coordinator(self.p,self.adapter(),self.tmp.name,clock=lambda:NOW).run();self.assertEqual(result["verdict"],"DRIFT")
    def test_no_private_values_in_journal(self):
        model.Coordinator(self.p,self.adapter(),self.tmp.name,clock=lambda:NOW).run();data="".join(x.read_text() for x in Path(self.tmp.name).iterdir());self.assertNotIn("private-password",data);self.assertNotIn("Bearer ",data);self.assertNotIn("x"*32,data)



class CurrentProofTests(unittest.TestCase):
    def setUp(self):
        import sys,time,uuid,shutil,importlib.util
        path=model.ROOT.parent.parent/'p08-native-entry-local-20261101/source'
        sys.path.insert(0,str(path))
        import test_entry
        # Reuse packet construction; this fixture does not execute the native run.
        self.native=test_entry.EntryTests();self.native.setUp(timing=False);self.addCleanup(self.native.doCleanups)
        self.scope={k:copy.deepcopy(self.native.e[k]) for k in ('plan','target','database','resources','limits')}
        self.now=int(time.time());self.p=plan();self.p['operationId']=str(uuid.uuid4())
        self.p['prospectiveOperationId']=self.scope['plan']['operationId'];self.p['prospectiveKeyId']='signmons-p08-'+self.p['prospectiveOperationId'].replace('-','')
        iso=lambda x:dt.datetime.fromtimestamp(self.now+x,dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        self.p['window']={k:iso(v) for k,v in {'start':-10,'cutoff':30,'readEnd':60,'closeoutEnd':400,'purgeEnd':1000}.items()}
        self.p['readInventory']=model.read_inventory(self.p)
        self.p.update(producerDecision='APPROVE_LOCAL_CURRENT_EVIDENCE_PROOF',producerManifestSha256=launch.source_manifest_sha256(),nativeScopeSha256=model.digest(self.scope))
        self.root=Path('/private/tmp/p08-current-proof-'+self.p['operationId'])
        self.addCleanup(lambda:shutil.rmtree(self.root,ignore_errors=True))
        self.raw=database_raw();self.raw['roleCount']=1;self.raw['operator']={**self.scope['target'],'status':'DISABLED'}
        # Preserve inspected ownership serialization order.
        self.raw['operator']={k:self.raw['operator'][k] for k in ('id','tenantId','email','fullName','role','status')}
        self.acl=launch.current_module('acl')
        self.environment=[{'name':k,'value':v} for k,v in {
            'NODE_ENV':'production','GOOGLE_CLOUD_PROJECT':'signmons','DEV_AUTH_ENABLED':'false','SCHEDULING_ENABLED':'false',
            'STRIPE_WEBHOOK_LIVEMODE':'false','SMS_DELIVERY_ENABLED':'false','BACKGROUND_WORKERS_ENABLED':'false',
            'STAGING_PHONE_TEST_ENABLED':'false','ENABLED_TOOLS':'none','WEBCHAT_INTEGRATIONS_JSON':'[]','TWILIO_TENANT_IDENTITIES_JSON':'[]',
            'CUSTOMER_PAYMENT_RETURN_URL':'https://fixture.invalid/payment-return'}.items()]
        for name,secret in zip(('DATABASE_URL','STRIPE_WEBHOOK_SECRET','OPENAI_API_KEY','ADMIN_API_TOKEN','CONVERSATION_DATA_ENCRYPTION_KEY','TECHNICIAN_LINK_SECRET'),launch.SECRETS):
            self.environment.append({'name':name,'valueFrom':{'secretKeyRef':{'name':secret,'key':'1'}}})
        self.environment.append({'name':'STRIPE_SECRET_KEY','valueFrom':{'secretKeyRef':{'name':'signmons-staging-stripe-secret-key','key':launch.CANDIDATE_CONFIG['stripeVersion']}}})
        self.b=binding(self.p);self.b.update(candidateImage=self.scope['resources']['image'],normalRevision=self.scope['resources']['normalRevision'])
        case=self
        class CurrentIO(FakeIO):
            proof=True
            def cli(obj,d,deadline):
                if d['id']=='stripe_state':
                    obj.calls.append(('cli',d));return obj.override.get('stripe_state',{'name':'projects/123456789012/secrets/signmons-staging-stripe-secret-key/versions/'+launch.CANDIDATE_CONFIG['stripeVersion'],'state':'DISABLED' if launch.CANDIDATE_CONFIG['state']=='CORRECTED' else 'ENABLED'})
                value=super().cli(d,deadline)
                if d['id']=='revision' and 'revision' not in obj.override:value['spec']['containers'][0]['env']=copy.deepcopy(case.environment)
                if d['id']=='service' and 'service' not in obj.override:value['metadata']={'name':launch.SERVICE}
                if d['id'].startswith('secret_state_') and d['id'] not in obj.override:
                    value['name']='projects/123456789012/secrets/'+launch.SECRETS[int(d['id'].split('_')[-1])]+'/versions/1'
                return value
            def https(obj,d,token,deadline):
                obj.calls.append(('https',d));i=d['id']
                if i in obj.override:return copy.deepcopy(obj.override[i])
                if i.startswith('service_'):return {'status':200,'body':{'name':d['url'].split('/v1/')[1].split('?')[0],'state':'ENABLED'}}
                if d['body'] and 'permissions' in d['body']:return {'status':200,'body':{'permissions':d['body']['permissions']}}
                if i=='key_absence':return {'status':404,'body':{'error':{'code':404,'status':'NOT_FOUND'}}}
                return {'status':200,'body':{'users':[{'localId':case.scope['target']['id'],'disabled':True,
                    'email':launch.TARGET_EMAIL,'displayName':launch.TARGET_NAME,'customAttributes':json.dumps({'tenantId':model.TENANT,'role':'admin','testOnly':True}),
                    'validSince':str(launch.REVOCATION_LOWER_BOUND_MS//1000)}]}}
            def sql(obj,d,password,deadline):
                obj.calls.append(('sql',d));i=d['id']
                if i in obj.override:return copy.deepcopy(obj.override[i])
                if i=='qualification':return copy.deepcopy(case.raw)
                if i=='closeout':return {'sessionsAbsent':True}
                rows=case.acl.expected_retired_acl()
                for row in rows:
                    if row['kind']=='database':row['object']=case.scope['database']['database']
                return dict(role='p07_payment_runtime',database=case.scope['database']['database'],user=case.scope['database']['user'],
                    count=1,login=False,limit=0,expiryFinite=True,expired=True,unsafe=False,memberships=0,membershipEdges=[],serverVersion=160000,owned=0,sessions=0,
                    schemaCreate=False,databaseTemp=False,acl=rows)
            def close(obj,deadline):obj.closed=True;return obj.override.get('close_result',True)
            def independent(obj):
                fresh=CurrentIO(obj.b,obj.p);fresh.override=copy.deepcopy(obj.override);case.fresh=fresh;return fresh
        self.io=CurrentIO(self.b,self.p);self.fresh=None
        for name,value in [('PROJECT_NUMBER_SHA256',model.digest('123456789012')),('BILLING_ACCOUNT_SHA256',hashlib.sha256(b'billingAccounts/ABCDEF-123456').hexdigest()),
                           ('TARGET_SHA256',hashlib.sha256(json.dumps(self.raw['operator'],separators=(',',':')).encode()).hexdigest()),
                           ('TARGET_NAME',self.scope['target']['fullName'])]:
            patcher=patch.object(launch,name,value);patcher.start();self.addCleanup(patcher.stop)
    def run_proof(self):return launch.produce_native_qualification(self.p,self.scope,self.io,lambda:self.now)
    def test_exact_admin_membership_current_qualifier_and_temp_refusal(self):
        for temp in (False,True):
            case=CurrentProofTests();case.setUp()
            try:
                case.scope['database'].update(database='neondb',user='neondb_owner')
                case.p['nativeScopeSha256']=model.digest(case.scope)
                raw=case.io.sql(launch.current_sql_contract()[2],'SYNTHETIC',case.now+60)
                raw.update(memberships=1,membershipEdges=[dict(case.acl.ADMIN_MEMBERSHIP)],databaseTemp=temp)
                case.io.override['retired_role']=raw
                result=case.run_proof()
                if temp:case.assert_boundary_refusal(result,'ROLE_NOT_READY','database')
                else:self.assertEqual(result['status'],'CURRENT_EVIDENCE_LOCAL_VERIFIED',result)
            finally:case.doCleanups()

    def test_controlled_admission_through_current_boundary(self):
        raw=controlled_raw();self.raw['job']=raw['job'];self.raw['tenant']=raw['tenant']
        result=self.run_proof();self.assertEqual(result['status'],'CURRENT_EVIDENCE_LOCAL_VERIFIED',result)
        self.assertEqual(result['databaseFailedChecks'],[])

    def test_failed_predicates_are_named_without_raw_data_and_cleanup_runs(self):
        self.raw['job']['policySnapshot']={'private-canary':'never-persist'}
        self.raw['tenant']['status']='INACTIVE';self.raw['calendarCount']=1
        result=self.run_proof();self.assert_boundary_refusal(result,'DATABASE_NOT_READY','database')
        self.assertEqual(result['databaseFailedChecks'],['calendarAbsent','paymentGateExact','tenantActive'])
        saved=(self.root/'result.json').read_text()
        for private in ('private-canary','never-persist',self.scope['target']['email']):self.assertNotIn(private,saved)
        self.assertFalse(any(d['id']=='firebase' for k,d in self.io.calls if k=='https'))

    def test_sa1_disabled_scope_is_not_an_extra_environment_allowance(self):
        self.assertEqual(launch.candidate_binding.current()['state'], 'CORRECTED')
        self.assertEqual(launch.environment_digest(self.environment), model.digest(self.environment))
        with self.assertRaisesRegex(Exception, 'ENVIRONMENT_SHAPE'):
            launch.environment_digest(self.environment + [{'name': 'SIGNMONS_AUTH_DIAGNOSTIC_SCOPE', 'value': '{}'}])
        self.assertEqual(self.io.calls, [])

    def test_current_positive_exact_counts_and_native_scope(self):
        result=self.run_proof();self.assertEqual(result['status'],'CURRENT_EVIDENCE_LOCAL_VERIFIED',result)
        self.assertFalse(result['liveObserved'] or result['executionReady']);self.assertIsNone(result['failureStage'])
        self.assertEqual(result['candidate']['scopeSha256'],model.digest(self.scope))
        self.assertEqual([sum(k==kind for k,d in self.io.calls) for kind in ('cli','https','sql')],[27,20,3])
        self.assertEqual([k for k,d in self.fresh.calls],['sql']);self.assertTrue(self.io.closed and self.fresh.closed)
        text=''.join(p.read_text() for p in self.root.glob('*.json'))
        for secret in ('private-password','SYNTHETIC_CURRENT_PROOF_ONLY',self.scope['target']['email']):self.assertNotIn(secret,text)
        with self.assertRaises(FileExistsError):self.run_proof()
    def assert_boundary_refusal(self, result, failure, stage):
        self.assertEqual(result['status'],'CURRENT_EVIDENCE_UNQUALIFIED',result)
        self.assertEqual(result['failure'],failure,result)
        self.assertEqual(result['failureStage'],stage,result)
        self.assertIsNone(result['candidate']);self.assertFalse(result['executionReady'])
        self.assertEqual(result['residuals'],[])
        self.assertTrue(self.io.closed and self.fresh.closed)
        self.assertEqual(json.loads((self.root/'result.json').read_text()),result)
        self.assertEqual([d['id'] for k,d in self.fresh.calls],['closeout'])

    def test_firebase_strict_claims_and_user_shapes_full_reducer(self):
        cases=[('null_user',None,'FIREBASE_OUTPUT'),('array_user',[],'FIREBASE_OUTPUT'),
               ('missing_claims',None,'FIREBASE_OUTPUT'),('object_claims',{},'FIREBASE_OUTPUT'),
               ('invalid_claims','{','FIREBASE_OUTPUT'),('duplicate_claims','duplicate','FIREBASE_OUTPUT'),
               ('numeric_boolean',1,'FIREBASE_NOT_READY'),('false_boolean',False,'FIREBASE_NOT_READY'),
               ('string_boolean','true','FIREBASE_NOT_READY'),('null_boolean',None,'FIREBASE_NOT_READY'),
               ('array_claims','[]','FIREBASE_NOT_READY'),('extra_claim','extra','FIREBASE_NOT_READY')]
        for name,value,code in cases:
            with self.subTest(name=name):
                c=CurrentProofTests();c.setUp()
                try:
                    response=c.io.https(launch.firebase_https_contract(c.scope['target']['id']),'synthetic',c.now+60)
                    c.io.calls.clear();user=response['body']['users'][0]
                    if name in ('null_user','array_user'):response['body']['users']=[value]
                    elif name=='missing_claims':del user['customAttributes']
                    elif name=='duplicate_claims':user['customAttributes']='{"role":"owner",'+user['customAttributes'][1:]
                    elif name in ('object_claims','invalid_claims','array_claims'):user['customAttributes']=value
                    else:
                        claims=json.loads(user['customAttributes'])
                        if name=='extra_claim':claims['extra']=True
                        else:claims['testOnly']=value
                        user['customAttributes']=json.dumps(claims)
                    c.io.override['firebase']=response
                    c.assert_boundary_refusal(c.run_proof(),code,'firebase')
                    self.assertEqual([sum(k==kind for k,d in c.io.calls) for kind in ('cli','https','sql')],[27,20,3])
                finally:c.doCleanups()

    def test_database_nested_and_role_refusals_full_reducer(self):
        cases=[('null_intake','DATABASE_NOT_READY'),('array_intake','DATABASE_NOT_READY'),
               ('null_policy','DATABASE_NOT_READY'),('missing_target','TARGET_SCOPE'),
               ('role_null','ROLE_OUTPUT_UNKNOWN'),('role_missing','ROLE_OUTPUT_UNKNOWN'),
               ('role_login','ROLE_NOT_READY'),('role_identity','ROLE_IDENTITY_UNKNOWN'),
               ('role_acl_null','ROLE_ACL_UNKNOWN'),('role_acl_empty','ROLE_ACL_DRIFT')]
        for name,code in cases:
            with self.subTest(name=name):
                c=CurrentProofTests();c.setUp()
                try:
                    if name=='null_intake':c.raw['job']['policySnapshot']['intakeAdmission']=None
                    elif name=='array_intake':c.raw['job']['policySnapshot']['intakeAdmission']=[]
                    elif name=='null_policy':c.raw['job']['policySnapshot']=None
                    elif name=='missing_target':del c.raw['operator']['fullName']
                    else:
                        row=c.io.sql(launch.current_sql_contract()[2],'synthetic',c.now+60);c.io.calls.clear()
                        if name=='role_null':row=b'null'
                        elif name=='role_missing':del row['expired']
                        elif name=='role_login':row['login']=True
                        elif name=='role_identity':row['role']='foreign'
                        elif name=='role_acl_null':row['acl']=None
                        else:row['acl']=[]
                        c.io.override['retired_role']=row
                    c.assert_boundary_refusal(c.run_proof(),code,'database')
                    self.assertNotIn('firebase',[d['id'] for k,d in c.io.calls])
                finally:c.doCleanups()

    def test_retired_role_translation_allowlist_and_secret_canary(self):
        for code in ('ROLE_OUTPUT_UNKNOWN','ROLE_IDENTITY_UNKNOWN','ROLE_NOT_READY','ROLE_ACL_UNKNOWN',
                     'ROLE_ACL_DRIFT','ROLE_EXPECTATION_DRIFT','PRIVATE_CANARY'):
            with self.subTest(code=code):
                c=CurrentProofTests();c.setUp()
                try:
                    original=launch.current_module
                    with patch.object(launch,'current_module',side_effect=lambda name: c.acl if name=='acl' else original(name)), patch.object(c.acl,'classify_retired_role',side_effect=c.acl.Stop(code)):
                        c.assert_boundary_refusal(c.run_proof(),code if code!='PRIVATE_CANARY' else 'CURRENT_READ_UNCONFIRMED','database')
                    self.assertNotIn('PRIVATE_CANARY',''.join(p.read_text() for p in c.root.glob('*.json')))
                finally:c.doCleanups()

    def test_unexpected_errors_and_interruption_have_fixed_stage(self):
        for stage in ('cloud','access','database','firebase'):
            for error in (RuntimeError('PRIVATE_CANARY'),KeyboardInterrupt()):
                with self.subTest(stage=stage,error=type(error).__name__):
                    c=CurrentProofTests();c.setUp()
                    try:
                        with patch.object(launch.CurrentAdapter,'read_'+stage,side_effect=error):
                            c.assert_boundary_refusal(c.run_proof(),'CURRENT_READ_UNCONFIRMED',stage)
                        self.assertNotIn('PRIVATE_CANARY',''.join(p.read_text() for p in c.root.glob('*.json')))
                        if stage!='firebase':self.assertNotIn('firebase',[d['id'] for k,d in c.io.calls])
                    finally:c.doCleanups()

    def test_cloud_nested_nulls_refuse_with_stage_and_cleanup(self):
        for key,value in [('revision',{'spec':None}),('service',{'status':None}),('project',None),
                          ('identity',{'email':None}),('project_policy',{'bindings':None})]:
            with self.subTest(key=key):
                c=CurrentProofTests();c.setUp()
                try:
                    c.io.override[key]=value;r=c.run_proof()
                    self.assertIsNone(r['candidate']);self.assertIn(r['failureStage'],('cloud','access'))
                    self.assertTrue(c.io.closed and c.fresh.closed);self.assertEqual(r['residuals'],[])
                    self.assertNotIn('firebase',[d['id'] for k,d in c.io.calls])
                finally:c.doCleanups()

    def test_finalization_failure_clears_candidate_and_inventory_still_refuses(self):
        authority=launch.current_module('authority')
        original_module=launch.current_module
        with patch.object(launch,'current_module',side_effect=lambda name: authority if name=='authority' else original_module(name)), patch.object(authority,'Capability',side_effect=RuntimeError('PRIVATE_CANARY')):
            self.assert_boundary_refusal(self.run_proof(),'CURRENT_READ_UNCONFIRMED','finalization')
        self.assertNotIn('PRIVATE_CANARY',(self.root/'result.json').read_text())
        c=CurrentProofTests();c.setUp()
        try:
            original=c.io.close
            def foreign(deadline):
                (c.root/'unexpected').write_text('synthetic');return original(deadline)
            c.io.close=foreign
            with self.assertRaisesRegex(model.Stop,'PRIVATE_INVENTORY'):c.run_proof()
            self.assertFalse((c.root/'result.json').exists());self.assertTrue(c.fresh.closed)
        finally:c.doCleanups()

    def test_firebase_actual_native_byte_boundary(self):
        import io
        for malformed in (False,True):
            c=CurrentProofTests();c.setUp()
            try:
                response=c.io.https(launch.firebase_https_contract(c.scope['target']['id']),'synthetic',c.now+60)
                if malformed:
                    user=response['body']['users'][0]
                    user['customAttributes']='{"role":"PRIVATE_CANARY",'+user['customAttributes'][1:]
                stream=io.BytesIO(json.dumps(response['body']).encode());stream.status=200
                original=c.io.https;native=launch.NativeIO(lambda:c.now,c.p['operationId']);c.io.calls.clear()
                def https(d,token,deadline):
                    if d['id']!='firebase':return original(d,token,deadline)
                    c.io.calls.append(('https',d));return native.https(d,token,deadline)
                c.io.https=https
                with patch('urllib.request.build_opener') as opener:
                    opener.return_value.open.return_value=stream;r=c.run_proof()
                    self.assertEqual(opener.return_value.open.call_count,1)
                    request=opener.return_value.open.call_args.args[0]
                    self.assertEqual(request.get_method(),'POST')
                    self.assertEqual(json.loads(request.data),{'localId':[c.scope['target']['id']]})
                self.assertTrue(stream.closed)
                if malformed:c.assert_boundary_refusal(r,'FIREBASE_OUTPUT','firebase')
                else:self.assertIsNotNone(r['candidate']);self.assertIsNone(r['failureStage'])
                self.assertNotIn('PRIVATE_CANARY',''.join(p.read_text() for p in c.root.glob('*.json')))
            finally:c.doCleanups()

    def test_preparation_failure_preserves_independent_cleanup_and_residual(self):
        with patch.object(launch.CurrentAdapter,'__init__',side_effect=RuntimeError('PRIVATE_CANARY')):
            r=self.run_proof()
        self.assertEqual(r['failureStage'],'preparation');self.assertEqual(r['failure'],'CURRENT_READ_UNCONFIRMED')
        self.assertIsNone(r['candidate']);self.assertEqual(r['residuals'],['CLOSEOUT_UNCONFIRMED'])
        self.assertTrue(self.fresh.closed);self.assertEqual(self.io.calls,[])
        self.assertNotIn('PRIVATE_CANARY',(self.root/'result.json').read_text())

    def key_http_case(self,status,body,expected):
        import io,urllib.error,shutil
        shutil.rmtree(self.root,ignore_errors=True);self.io.calls=[]
        original=self.io.https;native=launch.NativeIO(lambda:self.now,self.p['operationId'])
        def https(d,token,deadline):
            if d['id']!='key_absence':return original(d,token,deadline)
            self.io.calls.append(('https',d))
            return native.https(d,token,deadline)
        self.io.https=https
        payload=body if isinstance(body,bytes) else json.dumps(body).encode()
        stream=io.BytesIO(payload)
        def opened(request,timeout):
            self.assertEqual(request.get_method(),'GET');self.assertIsNone(request.data)
            self.assertTrue(request.full_url.endswith('/locations/global/keys/'+self.p['prospectiveKeyId']))
            raise urllib.error.HTTPError(request.full_url,status,'synthetic',{},stream)
        try:
            with patch('urllib.request.build_opener') as opener:
                opener.return_value.open.side_effect=opened
                result=self.run_proof()
                self.assertEqual(opener.return_value.open.call_count,1)
            self.assertTrue(stream.closed)
            self.assertEqual(result['status'],'CURRENT_EVIDENCE_LOCAL_VERIFIED' if expected else 'CURRENT_EVIDENCE_UNQUALIFIED',result)
            if not expected:
                self.assertIsNone(result['candidate'])
                self.assertEqual([d['id'] for k,d in self.io.calls if k=='https'][-1],'key_absence')
            self.assertTrue(self.io.closed and self.fresh.closed)
            self.assertNotIn('PRIVATE_ERROR_CANARY',''.join(p.read_text() for p in self.root.glob('*.json')))
        finally:self.io.https=original
    def test_key_absence_documented_http_error_shapes(self):
        for fields in [{},{'message':'PRIVATE_ERROR_CANARY'},{'details':[]},
                       {'message':'PRIVATE_ERROR_CANARY','details':[{'@type':'type.googleapis.com/google.rpc.ErrorInfo','metadata':{'private':'PRIVATE_ERROR_CANARY'}}]}]:
            with self.subTest(fields=fields):self.key_http_case(404,{'error':{'code':404,'status':'NOT_FOUND',**fields}},True)
    def test_key_absence_wrong_status_or_shape_stops(self):
        good={'code':404,'status':'NOT_FOUND'}
        cases=[(status,{'error':good}) for status in [200,401,403,429,500]]
        cases += [(404,body) for body in [{},{'error':None},{'error':[]},{'error':good,'extra':True},
            *({'error':{**good,**change}} for change in [{'code':'404'},{'code':404.0},{'code':True},{'status':'PERMISSION_DENIED'},
                {'status':None},{'message':None},{'details':None},{'details':{}},{'details':['PRIVATE_ERROR_CANARY']},{'extra':True}]),
            {'error':{'code':404}},{'error':{'status':'NOT_FOUND'}},
            b'{"error":{"code":404,"code":404,"status":"NOT_FOUND"}}',b'not-json',b'x'*(launch.MAX_OUTPUT+1)]]
        for status,body in cases:
            with self.subTest(status=status,body_type=type(body).__name__):self.key_http_case(status,body,False)
    def test_each_permission_resource_missing_never_qualifies(self):
        for d in launch.current_https_contract('123456789012',self.p['prospectiveKeyId']):
            if not d['body'] or 'permissions' not in d['body']:continue
            with self.subTest(d=d['id']):
                import shutil
                shutil.rmtree(self.root,ignore_errors=True);self.io.calls=[];self.io.closed=False
                self.io.override={d['id']:{'status':200,'body':{'permissions':[]}}}
                r=self.run_proof();self.assertIsNone(r['candidate']);self.assertEqual(r['failure'],'OWNER_PERMISSION_NOT_READY')
                self.assertTrue(self.io.closed and self.fresh.closed)
    def test_no_external_or_cross_scope_proof_before_io(self):
        self.io.proof=False
        with self.assertRaisesRegex(model.Stop,'CURRENT_PROOF_ONLY'):self.run_proof()
        self.io.proof=True;self.scope['limits']['cli']-=1
        with self.assertRaisesRegex(model.Stop,'CURRENT_DECISION_BINDING'):self.run_proof()
        self.assertEqual(self.io.calls,[])
    def test_concurrent_reservation_and_expired_entry_refuse_before_dispatch(self):
        import threading
        started=threading.Event();release=threading.Event();out=[];original=self.io.cli
        def waiting(d,t):
            if d['id']=='owner':started.set();release.wait(5)
            return original(d,t)
        self.io.cli=waiting
        def worker():
            try:out.append(self.run_proof())
            except BaseException as error:out.append(error)
        thread=threading.Thread(target=worker);thread.start()
        try:
            self.assertTrue(started.wait(5));before=len(self.io.calls)
            with self.assertRaises(FileExistsError):self.run_proof()
            self.assertEqual(len(self.io.calls),before)
        finally:release.set();thread.join(10)
        self.assertFalse(thread.is_alive());self.assertEqual(out[0]['status'],'CURRENT_EVIDENCE_LOCAL_VERIFIED',out)
        with self.assertRaisesRegex(model.Stop,'START_CUTOFF'):
            launch.produce_native_qualification(self.p,self.scope,self.io,lambda:self.now+31)

    def test_clock_rollback_during_reads_remains_unqualified(self):
        now=[self.now];original=self.io.cli
        def rollback(d,t):
            value=original(d,t);now[0]-=1;return value
        self.io.cli=rollback
        with self.assertRaisesRegex(model.Stop,'PURGE_DEADLINE'):
            launch.produce_native_qualification(self.p,self.scope,self.io,lambda:now[0])
        self.assertTrue(self.io.closed and self.fresh.closed)

    def test_independent_crash_readback_never_promotes_lost_process_history(self):
        self.root.mkdir(mode=0o700)
        fd=os.open(self.root/'entry.lock',os.O_CREAT|os.O_WRONLY,0o600);os.close(fd)
        model.reserve(self.root/'attempt.json',{'operationId':self.p['operationId'],'scopeSha256':self.p['nativeScopeSha256']})
        result=launch.recover_current_proof(self.p,self.scope,self.io,lambda:self.now+31)
        self.assertIsNone(result['candidate']);self.assertIn('OWNED_PROCESS_HISTORY_UNKNOWN',result['residuals'])
        self.assertTrue(self.io.closed);self.assertEqual([k for k,d in self.io.calls],['sql'])
        with self.assertRaises(FileExistsError):launch.recover_current_proof(self.p,self.scope,self.io,lambda:self.now+31)

    def test_environment_duplicates_unknown_fields_and_observed_hash_not_baseline(self):
        for change in ('duplicate','literal','secret','url','extra'):
            rows=copy.deepcopy(self.environment)
            if change=='duplicate':rows[-1]=rows[0]
            if change=='literal':rows[0]['value']='development'
            if change=='secret':rows[-1]['valueFrom']['secretKeyRef']['key']='latest'
            if change=='url':next(r for r in rows if r['name']=='CUSTOMER_PAYMENT_RETURN_URL')['value']='http://fixture.invalid'
            if change=='extra':rows[0]['valueFrom']={}
            with self.assertRaises(model.Stop):launch.environment_digest(rows)
    def test_strict_json_rejects_duplicate_and_nonfinite(self):
        for raw in ('{"x":1,"x":2}','{"x":NaN}',b'\xff',b'x'*65537):
            with self.assertRaises(model.Stop):launch.strict_json(raw)
    def test_cleanup_failure_has_no_candidate(self):
        self.io.override['close_result']=False;r=self.run_proof()
        self.assertIsNone(r['candidate']);self.assertIn('CLOSEOUT_UNCONFIRMED',r['residuals'])
    def test_unknown_and_role_or_business_drift_fail_closed(self):
        cases={'role_absent':{'qualification':{**self.raw,'roleCount':0}},
               'wrong_job':{'qualification':{**self.raw,'job':{**self.raw['job'],'id':'foreign'}}},
               'missing_firebase':{'firebase':{'status':200,'body':{'users':[]}}},
               'session':{'closeout':{'sessionsAbsent':False}},
               'bill':{'billing_account':{'open':False}},
               'malformed_policy':{'project_policy':{'bindings':[{'role':'roles/viewer','members':[None]}]}}}
        import shutil
        for name,changes in cases.items():
            with self.subTest(case=name):
                shutil.rmtree(self.root,ignore_errors=True);self.io.override=changes;self.io.calls=[];self.io.closed=False
                r=self.run_proof();self.assertIsNone(r['candidate'])

class OwnedProcessTests(unittest.TestCase):
    def test_real_child_success_oversize_timeout_and_group_cleanup(self):
        import time,sys,uuid
        for script,seconds,success in [("print('synthetic')",5,True),("print('x'*70000)",5,False),('import time;time.sleep(20)',2.3,False)]:
            io=launch.NativeIO(time.time,str(uuid.uuid4()))
            try:
                if success:self.assertEqual(io._owned_run([sys.executable,'-c',script],{'PATH':'/usr/bin:/bin'},time.time()+seconds),b'synthetic\n')
                else:
                    with self.assertRaises(model.Stop):io._owned_run([sys.executable,'-c',script],{'PATH':'/usr/bin:/bin'},time.time()+seconds)
                self.assertTrue(io.close(time.time()+2));self.assertFalse(io.children)
            finally:io.close(time.time()+2)
    def test_interruption_and_exited_leader_do_not_leave_owned_group(self):
        import signal,time,sys,uuid
        io=launch.NativeIO(time.time,str(uuid.uuid4()))
        old=signal.signal(signal.SIGALRM,lambda *_:(_ for _ in ()).throw(KeyboardInterrupt()))
        try:
            signal.setitimer(signal.ITIMER_REAL,.1)
            with self.assertRaises(model.Stop):io._owned_run([sys.executable,'-c','import time;time.sleep(20)'],{'PATH':'/usr/bin:/bin'},time.time()+5)
        finally:
            signal.setitimer(signal.ITIMER_REAL,0);signal.signal(signal.SIGALRM,old)
            self.assertTrue(io.close(time.time()+3))
        io=launch.NativeIO(time.time,str(uuid.uuid4()))
        script="import subprocess,sys;subprocess.Popen([sys.executable,'-c','import time;time.sleep(20)']);print('synthetic-leader-exit')"
        try:
            with self.assertRaises(model.Stop):io._owned_run([sys.executable,'-c',script],{'PATH':'/usr/bin:/bin'},time.time()+3)
        finally:self.assertTrue(io.close(time.time()+4));self.assertFalse(io.children)

    def test_unknown_group_probe_is_not_absence(self):
        import time,uuid
        io=launch.NativeIO(time.time,str(uuid.uuid4()))
        class Owned:
            pid=12345
            def poll(self):return 0
        with patch('os.killpg',side_effect=PermissionError()):
            with self.assertRaisesRegex(model.Stop,'PROCESS_OWNERSHIP_UNKNOWN'):
                io._group_alive(Owned(),time.monotonic()+.02)

    def test_actual_sdk_serializer_and_http_error_close_without_external_calls(self):
        import time,uuid,urllib.error
        transport=launch.NativeIO(time.time,str(uuid.uuid4()));descriptor=launch.current_cli_contract()[0]
        with patch.object(transport,'_owned_run',return_value=b'[]') as child:
            self.assertEqual(transport.cli(descriptor,time.time()+10),b'[]')
            argv,env,deadline=child.call_args.args
            self.assertEqual(argv,descriptor['argv']);self.assertEqual(argv[0],launch.GCLOUD)
            self.assertNotIn('DATABASE_URL',env)
            with self.assertRaisesRegex(model.Stop,'CLI_SCOPE'):
                transport.cli({'id':'owner','argv':(launch.GCLOUD,'secrets','versions','access','latest')},time.time()+10)
            self.assertEqual(child.call_count,1)
        body=io.BytesIO(b'{"error":{"code":403}}')
        d=launch.current_https_contract('123456789012','signmons-p08-'+'0'*32)[0]
        error=urllib.error.HTTPError(d['url'],403,'synthetic',{},body)
        with patch('urllib.request.build_opener') as opener:
            opener.return_value.open.side_effect=error
            self.assertEqual(transport.https(d,'x'*32,time.time()+5)['status'],403)
        self.assertTrue(body.closed)

    def test_sa1_http_close_reservation_never_extends_original_deadline(self):
        import time,uuid
        class SlowClose:
            status=200;close_attempts=0;closed=False
            def read(self,n):time.sleep(.3);return b'{}'
            def close(self):
                self.close_attempts+=1;time.sleep(.3);self.closed=True
        response=SlowClose();transport=launch.NativeIO(time.time,str(uuid.uuid4()))
        d=launch.current_https_contract('123456789012','signmons-p08-'+'0'*32)[0]
        with patch('urllib.request.build_opener') as opener:
            opener.return_value.open.return_value=response
            started=time.monotonic()
            with self.assertRaisesRegex(model.Stop,'HTTPS_REFUSED'):
                transport.https(d,'SYNTHETIC_PRIVATE_TOKEN',time.time()+.08)
            self.assertLess(time.monotonic()-started,.25)
            self.assertEqual(opener.return_value.open.call_count,1)
        self.assertEqual(response.close_attempts,1);self.assertFalse(response.closed)

    def test_sa1_http_expired_budget_refuses_before_open(self):
        import time,uuid
        transport=launch.NativeIO(time.time,str(uuid.uuid4()))
        d=launch.current_https_contract('123456789012','signmons-p08-'+'0'*32)[0]
        with patch('urllib.request.build_opener') as opener:
            with self.assertRaisesRegex(model.Stop,'HTTPS_DEADLINE'):
                transport.https(d,'SYNTHETIC_PRIVATE_TOKEN',time.time()-1)
            opener.assert_not_called()

    def test_slow_http_body_is_bounded_and_closed(self):
        import time,uuid
        class Slow:
            status=200;closed=False
            def read(self,n):time.sleep(.3);return b'{}'
            def close(self):self.closed=True
        response=Slow();io=launch.NativeIO(time.time,str(uuid.uuid4()))
        d=launch.current_https_contract('123456789012','signmons-p08-'+'0'*32)[0]
        with patch('urllib.request.build_opener') as opener:
            opener.return_value.open.return_value=response
            started=time.monotonic()
            with self.assertRaisesRegex(model.Stop,'HTTPS_REFUSED'):io.https(d,'x'*32,time.time()+.05)
            self.assertLess(time.monotonic()-started,.25)
        self.assertTrue(response.closed)

    def test_http_redirect_and_error_response_closed(self):
        import time,uuid
        d=launch.current_https_contract('123456789012','signmons-p08-'+'0'*32)[0]
        class Response:
            closed=False
            def __init__(self,status,body):self.status=status;self.body=body
            def read(self,n):return self.body[:n]
            def close(self):self.closed=True
        for status,body in [(302,b'{}'),(200,b'x'*65537),(403,b'{}')]:
            r=Response(status,body);io=launch.NativeIO(time.time,str(uuid.uuid4()))
            with patch('urllib.request.build_opener') as opener:
                opener.return_value.open.return_value=r
                if status==403:self.assertEqual(io.https(d,'x'*32,time.time()+5)['status'],403)
                else:
                    with self.assertRaises(model.Stop):io.https(d,'x'*32,time.time()+5)
            self.assertTrue(r.closed)


class ExternalBindingTests(unittest.TestCase):
    def setUp(self):
        import tempfile,subprocess,shutil
        tty=patch.object(launch.sys.stdin,'isatty',return_value=True);tty.start();self.addCleanup(tty.stop)
        self.case=CurrentProofTests();self.case.setUp();self.addCleanup(self.case.doCleanups)
        t=self.case;t.scope['database']={'host':launch._operator_module().DB_HOST,'port':5432,'database':'neondb','user':'neondb_owner'}
        t.p['nativeScopeSha256']=model.digest(t.scope)
        self.temp=tempfile.TemporaryDirectory(dir='/private/tmp',prefix='p08-binding-git-');self.addCleanup(self.temp.cleanup)
        self.repo=Path(self.temp.name)
        config=self.repo/'synthetic-config';config.mkdir(mode=0o700);(config/'configurations').mkdir(mode=0o700)
        (config/'active_config').write_text('default\n');(config/'configurations/config_default').write_text('[core]\naccount = '+model.OWNER+'\nproject = signmons\n')
        cp=patch.object(launch,'CONFIG_ROOT',config);cp.start();self.addCleanup(cp.stop)
        self.git=lambda *args:subprocess.check_output(['/usr/bin/git',*args],cwd=self.repo,stderr=subprocess.DEVNULL).decode().strip()
        self.git('init','-q');self.git('config','user.name','Synthetic Proof');self.git('config','user.email','proof@example.invalid')
        authority=launch.current_module('authority');self.authority=authority;self.real_committed=authority.committed
        manifest=model.verify_local_manifest();paths=[model.ROOT/'source-manifest.json',*[model.ROOT/n for n in manifest['files']],
            *[model.ROOT.parent.parent/n for n in manifest['producerDependencies']],*model.SOURCE_PATHS.values()]
        for p in paths:
            dest=self.repo/p.relative_to(authority.BACKEND);dest.parent.mkdir(parents=True,exist_ok=True);dest.write_bytes(p.read_bytes())
        self.git('add','.');self.git('-c','core.hooksPath=/dev/null','commit','-qm','synthetic exact source')
        self.e={'version':1,'plan':t.p,'nativeScope':t.scope,'sourceCommit':self.git('rev-parse','HEAD'),
            'manifestSha256':launch.source_manifest_sha256(),'sdkReview':manifest['sdkReview']}
        self.bind_decision()
        self.root=Path('/private/tmp/p08-current-external-'+t.p['operationId']);self.addCleanup(lambda:shutil.rmtree(self.root,ignore_errors=True))
    def bind_decision(self,action="APPROVE_EXACT_P08_CURRENT_QUALIFICATION"):
        self.e.pop('decision',None)
        decision={'owner':'Debynyhan Banks','decision':action,'externalReadAuthorized':True,
            'scopeSha256':model.digest(self.e),'cleanupScopeSha256':model.digest(launch.qualification_cleanup_scope(self.e))}
        path='APP013_P08_CURRENT_QUALIFICATION_20261103.json';raw=json.dumps(decision,sort_keys=True).encode()
        (self.repo/path).write_bytes(raw);self.git('add',path);self.git('-c','core.hooksPath=/dev/null','commit','--allow-empty','-qm','synthetic owner decision')
        self.e['decision']={'commit':self.git('rev-parse','HEAD'),'path':path,'sha256':model.digest(raw)}
    def read_commit(self,repo,commit,path):return self.real_committed(self.repo,commit,path)
    def cap(self,mode='qualify'):return launch.QualificationCapability(self.e,lambda:self.case.now,mode,self.read_commit)
    def test_actual_committed_decision_and_source_before_credentials(self):
        with patch.object(launch,'hidden_password',side_effect=AssertionError('must not prompt')):
            cap=self.cap();self.assertEqual(cap.counts,{'cli':0,'https':0,'sql':0,'cache':0})
        self.assertFalse(cap.root.exists());self.assertEqual(cap.e['sdkReview']['limits']['cache'],1)
    def test_forged_uncommitted_wrong_action_and_source_refuse(self):
        for field,value in [('sha256','0'*64),('commit','0'*40),('path','APP013_P08_NATIVE_OPERATION_20261103.json')]:
            saved=copy.deepcopy(self.e)
            with self.subTest(field=field):
                self.e['decision'][field]=value
                with self.assertRaises(Exception):self.cap()
                self.e=saved
        self.bind_decision(action='APPROVE_EXACT_P08_NATIVE_ENTRY')
        with self.assertRaisesRegex(model.Stop,'QUALIFIER_OWNER_APPROVAL'):self.cap()
        self.e['sourceCommit']='0'*40;self.bind_decision()
        with self.assertRaises(Exception):self.cap()
    def test_scope_unknown_field_budget_and_expiry_refuse(self):
        for mutate in [lambda e:e.update(extra=True),lambda e:e['plan'].update(extra=True),
            lambda e:e['sdkReview']['limits'].update(cache=2),lambda e:e['nativeScope']['database'].update(host='foreign.invalid'),
            lambda e:e['plan']['window'].update(cutoff=e['plan']['window']['start'])]:
            saved=copy.deepcopy(self.e);mutate(self.e)
            with self.assertRaises(Exception):self.cap()
            self.e=saved
    def test_complete_external_branch_with_injected_observations_and_no_native_entry(self):
        cap=self.cap();t=self.case
        with patch.object(launch,'hidden_password',return_value='SYNTHETIC_HIDDEN_PASSWORD') as password:
            result=launch._produce_current(t.p,t.scope,t.io,lambda:t.now,capability=cap)
        self.assertEqual(result['status'],'CURRENT_EVIDENCE_OBSERVED',result)
        self.assertFalse(result['liveObserved'] or result['executionReady']) # injected I/O is not provider evidence
        self.assertEqual(password.call_count,1)
        self.assertEqual(result['candidate']['scopeSha256'],model.digest(t.scope))
        text=''.join(p.read_text() for p in self.root.iterdir())
        self.assertNotIn('SYNTHETIC_HIDDEN_PASSWORD',text);self.assertNotIn(t.scope['target']['email'],text)
        with patch.object(launch,'hidden_password',side_effect=AssertionError('replay prompted')):
            with self.assertRaises(Exception):self.cap()
            with self.assertRaises(FileExistsError):launch._produce_current(t.p,t.scope,t.io,lambda:t.now,capability=cap)
    def test_cleanup_cannot_read_work_and_budget_rollback_refuse(self):
        cap=self.cap();io=launch.QualificationIO(cap,True)
        with self.assertRaisesRegex(model.Stop,'CLOSEOUT_ONLY'):io.cli(launch.current_cli_contract()[0],self.case.now+1)
        with self.assertRaisesRegex(model.Stop,'CLOSEOUT_ONLY'):io.https({},'synthetic',self.case.now+1)
        cap.gate('cache')
        with self.assertRaisesRegex(model.Stop,'QUALIFIER_LIMIT'):cap.gate('cache')
        self.case.now-=1
        with self.assertRaisesRegex(model.Stop,'CLOCK_ROLLBACK'):cap.gate('sql',True)
    def test_recovery_one_read_never_qualifies_or_replays(self):
        cap=self.cap('closeout');self.root.mkdir(mode=0o700)
        model.reserve(self.root/'entry.lock',{})
        model.reserve(self.root/'attempt.json',{'operationId':cap.plan['operationId'],
            'scopeSha256':cap.plan['nativeScopeSha256'],'cleanupScopeSha256':model.digest(launch.qualification_cleanup_scope(cap.e))})
        model.reserve(self.root/'cleanup-envelope.json',{'scope':launch.qualification_cleanup_scope(cap.e),'decision':cap.e['decision']})
        with patch.object(launch,'hidden_password',return_value='synthetic'),patch.object(launch.QualificationIO,'sql',return_value={'sessionsAbsent':True}) as sql:
            result=launch.recover_current_external(cap)
        self.assertIsNone(result['candidate']);self.assertIn('OWNED_PROCESS_HISTORY_UNKNOWN',result['residuals']);self.assertEqual(sql.call_count,1)
        with self.assertRaises(model.Stop):launch.recover_current_external(cap)
    def test_foreign_inventory_refuses_before_recovery_password(self):
        cap=self.cap('closeout');self.root.mkdir(mode=0o700);model.reserve(self.root/'foreign.json',{})
        with patch.object(launch,'hidden_password',side_effect=AssertionError('must not prompt')):
            with self.assertRaisesRegex(model.Stop,'PRIVATE_INVENTORY'):launch.recover_current_external(cap)
        self.assertTrue((self.root/'foreign.json').exists())
    def test_sdk_environment_overrides_and_pinned_suppression(self):
        safe=launch.sdk_environment({'HOME':'/Users/debynyhanbanks','PATH':'/untrusted','PYTHONPATH':'/untrusted'})
        self.assertEqual(safe['CLOUDSDK_CORE_MAX_LOG_DAYS'],'0');self.assertEqual(safe['CLOUDSDK_CORE_DISABLE_FILE_LOGGING'],'true')
        self.assertNotIn('PYTHONPATH',safe);self.assertEqual(safe['PATH'],'/usr/bin:/bin:/opt/homebrew/bin')
        for key in ('CLOUDSDK_CONFIG','HTTPS_PROXY','GOOGLE_APPLICATION_CREDENTIALS','PGHOST','DATABASE_URL'):
            with self.assertRaises(model.Stop):launch.sdk_environment({'HOME':'/Users/debynyhanbanks',key:'foreign'})
    def test_cli_private_input_is_purged_on_refused_authority_without_prompt(self):
        import shutil
        directory=Path('/private/tmp/p08-current-input-'+self.case.p['operationId']);directory.mkdir(mode=0o700)
        self.addCleanup(lambda:shutil.rmtree(directory,ignore_errors=True));path=directory/'envelope.json'
        bad=copy.deepcopy(self.e);bad['decision']['sha256']='0'*64;model.reserve(path,bad)
        with patch.object(launch,'hidden_password',side_effect=AssertionError('must not prompt')):
            with self.assertRaises(Exception):launch.current_main(['--qualify-current',str(path)])
        self.assertFalse(path.exists() or directory.exists())

    def test_public_dispatch_after_actual_committed_approval(self):
        original=launch.current_module;authority=self.authority
        authority.committed=self.read_commit
        # Save the real reader separately: the injected function still uses real git show.
        self.addCleanup(lambda:setattr(authority,'committed',original('authority').committed))
        def modules(name):return authority if name=='authority' else original(name)
        t=self.case
        def password():
            self.assertTrue((self.root/'attempt.json').exists());return 'synthetic'
        with patch.object(launch,'current_module',side_effect=modules),patch.object(launch,'QualificationIO',return_value=t.io),patch.object(launch,'hidden_password',side_effect=password):
            result=launch.current_dispatch(self.e,'qualify',lambda:t.now)
        self.assertIsNotNone(result['candidate']);self.assertFalse(result['executionReady'] or result['liveObserved'])
    def test_concurrent_recovery_lock_refuses_before_password(self):
        import fcntl,os
        cap=self.cap('closeout');self.root.mkdir(mode=0o700);model.reserve(self.root/'entry.lock',{})
        model.reserve(self.root/'attempt.json',{'operationId':cap.plan['operationId'],'scopeSha256':cap.plan['nativeScopeSha256'],'cleanupScopeSha256':model.digest(launch.qualification_cleanup_scope(cap.e))})
        fd=os.open(self.root/'entry.lock',os.O_WRONLY)
        try:
            fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
            with patch.object(launch,'hidden_password',side_effect=AssertionError('must not prompt')):
                with self.assertRaises(BlockingIOError):launch.recover_current_external(cap)
        finally:os.close(fd)
        self.assertFalse((self.root/'independent-closeout.json').exists())


    def test_permission_diagnostic_shapes_privacy_and_cleanup(self):
        import shutil
        requested=list(launch.CURRENT_PROJECT_PERMISSIONS)
        cases=[({'permissions':requested},200,'COMPLETE',[]),
               ({'permissions':requested[:-1]},200,'MISSING',[requested[-1]]),
               ({'permissions':[]},200,'MISSING',requested),
               ({},200,'INVALID_RESPONSE',None),({'permissions':None},200,'INVALID_RESPONSE',None),
               ({'permissions':'SECRET_CANARY'},200,'INVALID_RESPONSE',None),
               ({'permissions':[1]},200,'INVALID_RESPONSE',None),
               ({'permissions':[requested[0],requested[0]]},200,'INVALID_RESPONSE',None),
               ({'permissions':['SECRET_CANARY']},200,'INVALID_RESPONSE',None),
               ({'permissions':requested,'SECRET_CANARY':'SECRET_CANARY'},200,'INVALID_RESPONSE',None),
               ({'error':{'message':'SECRET_CANARY'}},403,'HTTP_REFUSED',None),
               (b'not json SECRET_CANARY',200,'RESPONSE_UNCONFIRMED',None),
               (b'\xff',200,'RESPONSE_UNCONFIRMED',None)]
        for body,status,outcome,missing in cases:
            with self.subTest(outcome=outcome,body=type(body).__name__):
                shutil.rmtree(self.root,ignore_errors=True);t=self.case;t.io.closed=False;t.io.calls=[]
                t.io.override={'project_permissions':{'status':status,'body':body}}
                with patch.object(launch,'hidden_password',return_value='SECRET_CANARY'):
                    result=launch._produce_current(t.p,t.scope,t.io,lambda:t.now,capability=self.cap())
                record=json.loads((self.root/'permission-result-project_permissions.json').read_text())
                self.assertEqual(record['outcome'],outcome);self.assertEqual(record['missingPermissions'],missing)
                if outcome!='COMPLETE':self.assertIsNone(result['candidate'])
                self.assertEqual(result['residuals'],[]);self.assertTrue(t.io.closed and t.fresh.closed)
                text=''.join(p.read_text() for p in self.root.iterdir())
                self.assertNotIn('SECRET_CANARY',text);self.assertNotIn(t.scope['target']['id'],text)
                self.assertEqual(sum(d['id']=='project_permissions' for k,d in t.io.calls if k=='https'),1)

    def test_permission_raw_transport_response_reaches_durable_diagnostic(self):
        t=self.case;original=t.io.https;native=launch.NativeIO(lambda:t.now,t.p['operationId'])
        captured=[]
        class Response:
            status=200;closed=False
            def read(self,n):return json.dumps({'permissions':list(launch.CURRENT_PROJECT_PERMISSIONS[:-1])}).encode()[:n]
            def close(self):self.closed=True
        response=Response()
        def opened(request,timeout):
            captured.append(request)
            self.assertEqual(request.get_method(),'POST')
            self.assertEqual(json.loads(request.data),{'permissions':list(launch.CURRENT_PROJECT_PERMISSIONS)})
            return response
        def https(d,token,deadline):
            return native.https(d,token,deadline) if d['id']=='project_permissions' else original(d,token,deadline)
        with patch.object(t.io,'https',side_effect=https),patch('urllib.request.build_opener') as opener,patch.object(launch,'hidden_password',return_value='SECRET_CANARY'):
            opener.return_value.open.side_effect=opened
            result=launch._produce_current(t.p,t.scope,t.io,lambda:t.now,capability=self.cap())
        record=json.loads((self.root/'permission-result-project_permissions.json').read_text())
        self.assertEqual(record['missingPermissions'],[launch.CURRENT_PROJECT_PERMISSIONS[-1]])
        self.assertEqual(record['httpStatus'],200);self.assertEqual(record['outcome'],'MISSING')
        self.assertEqual(len(captured),1);self.assertTrue(response.closed)
        self.assertEqual(result['failure'],'OWNER_PERMISSION_NOT_READY');self.assertEqual(result['residuals'],[])
        self.assertNotIn('SECRET_CANARY',''.join(p.read_text() for p in self.root.iterdir()))

    def test_permission_diagnostic_write_failure_closes_without_candidate(self):
        real=model.reserve;t=self.case
        def fail(path,value):
            if path.name=='permission-result-project_permissions.json':raise OSError('SECRET_CANARY')
            return real(path,value)
        with patch.object(model,'reserve',side_effect=fail),patch.object(launch,'hidden_password',return_value='SECRET_CANARY'):
            result=launch._produce_current(t.p,t.scope,t.io,lambda:t.now,capability=self.cap())
        self.assertEqual(result['failure'],'PERMISSION_DIAGNOSTIC_WRITE_UNCONFIRMED')
        self.assertIsNone(result['candidate']);self.assertEqual(result['residuals'],[])
        self.assertTrue((self.root/'permission-attempt-project_permissions.json').exists())
        self.assertFalse((self.root/'permission-result-project_permissions.json').exists())
        self.assertNotIn('SECRET_CANARY',''.join(p.read_text() for p in self.root.iterdir()))

    def test_permission_diagnostic_duplicate_concurrency_refuses_before_dispatch(self):
        import concurrent.futures
        cap=self.cap();self.root.mkdir(mode=0o700)
        sink=launch.PermissionDiagnostics(cap)
        d=next(d for d in launch.current_https_contract('123456789012',self.case.p['prospectiveKeyId']) if d['id']=='project_permissions')
        def begin():
            try:sink.begin(d);return True
            except model.Stop:return False
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(lambda _:begin(),range(2))),[False,True])
        self.assertFalse((self.root/'permission-result-project_permissions.json').exists())

    def test_permission_diagnostic_transport_failure_is_unknown_and_closes(self):
        t=self.case;original=t.io.https
        def fail(d,token,deadline):
            if d['id']=='project_permissions':raise model.Stop('HTTPS_OUTPUT_OVERSIZE')
            return original(d,token,deadline)
        with patch.object(t.io,'https',side_effect=fail),patch.object(launch,'hidden_password',return_value='SECRET_CANARY'):
            result=launch._produce_current(t.p,t.scope,t.io,lambda:t.now,capability=self.cap())
        record=json.loads((self.root/'permission-result-project_permissions.json').read_text())
        self.assertEqual(record['outcome'],'RESPONSE_UNCONFIRMED');self.assertIsNone(record['httpStatus']);self.assertIsNone(record['missingPermissions'])
        self.assertEqual(result['failure'],'HTTPS_OUTPUT_OVERSIZE');self.assertIsNone(result['candidate']);self.assertEqual(result['residuals'],[])


class CacheBindingTests(unittest.TestCase):
    def setUp(self):
        import tempfile,importlib.util,sys,time
        path=model.ROOT.parent.parent/'p08-narrow-access-check-local-20261101/source'
        sys.path.insert(0,str(path));spec=importlib.util.spec_from_file_location('cache_binding_tests',path/'test_access_check.py')
        module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
        self.helper=module;self.acl=module.a
        self.temp=tempfile.TemporaryDirectory(dir='/private/tmp',prefix='p08-binding-cache-');self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name);self.end=int(time.time())+600;self.db=module.make_cache(self.root,self.end+1000)
    def test_actual_cache_expiry_and_token_matching_boundary(self):
        token=self.acl.read_cached_token(self.root,self.end,env={});self.assertEqual(token,'SYNTHETIC_BEARER_NEVER_PERSIST')
        import sqlite3
        with sqlite3.connect(self.db) as c:c.execute('UPDATE access_tokens SET token_expiry=? WHERE account_id=?',('2000-01-01 00:00:00',self.acl.OWNER))
        c.close()
        with self.assertRaisesRegex(self.acl.Stop,'CACHED_TOKEN_EXPIRED'):self.acl.read_cached_token(self.root,self.end,env={})
    def test_foreign_owner_and_sidecar_cache_refuse(self):
        import sqlite3
        sidecar=Path(str(self.db)+'-wal');sidecar.write_bytes(b'synthetic')
        with self.assertRaisesRegex(self.acl.Stop,'CACHE_JOURNAL_UNSUPPORTED'):self.acl.read_cached_token(self.root,self.end,env={})
        sidecar.unlink()
        with sqlite3.connect(self.db) as c:c.execute('DELETE FROM access_tokens WHERE account_id=?',(self.acl.OWNER,))
        c.close()
        with self.assertRaisesRegex(self.acl.Stop,'CACHED_TOKEN_MISSING'):self.acl.read_cached_token(self.root,self.end,env={})
    def test_installed_sdk_log_controls_execute_actual_method_bodies_without_sdk_launch(self):
        import ast,types
        sdk=Path('/opt/homebrew/Caskroom/gcloud-cli/583.0.0/google-cloud-sdk/lib')
        tree=ast.parse((sdk/'googlecloudsdk/core/log.py').read_text())
        methods={node.name:node for node in ast.walk(tree) if isinstance(node,ast.FunctionDef) and node.name in ('AddLogsDir','_CleanUpLogs','_GetMaxLogDays')}
        logtree=ast.Module(body=list(methods.values()),type_ignores=[])
        class Setting:
            def __init__(self,value):self.value=value
            def GetBool(self):return self.value
            def GetInt(self):return self.value
        ns={'properties':types.SimpleNamespace(VALUES=types.SimpleNamespace(core=types.SimpleNamespace(
            disable_file_logging=Setting(True),max_log_days=Setting(0))))}
        exec(compile(logtree,'installed-sdk-log-methods','exec'),ns)
        holder=types.SimpleNamespace(_logs_dirs=[],_CleanLogsDir=lambda _:self.fail('ambient logs deleted'),_SetupLogsDir=lambda _:self.fail('log created'))
        holder._GetMaxLogDays=types.MethodType(ns['_GetMaxLogDays'],holder)
        holder._CleanUpLogs=types.MethodType(ns['_CleanUpLogs'],holder)
        ns['AddLogsDir'](holder,'/synthetic/logs');self.assertEqual(holder._logs_dirs,['/synthetic/logs'])
        tree=ast.parse((sdk/'googlecloudsdk/api_lib/util/api_enablement.py').read_text())
        fn=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='PromptToEnableApi')
        console_tree=ast.parse((sdk/'googlecloudsdk/core/console/console_io.py').read_text())
        prompt=next(n for n in console_tree.body if isinstance(n,ast.FunctionDef) and n.name=='PromptContinue')
        prompt_ns={'properties':types.SimpleNamespace(VALUES=types.SimpleNamespace(core=types.SimpleNamespace(disable_prompts=Setting(True))))}
        exec(compile(ast.Module(body=[prompt],type_ignores=[]),'installed-sdk-prompt','exec'),prompt_ns)
        ns={'console_io':types.SimpleNamespace(PromptContinue=prompt_ns['PromptContinue']),
            'enable_api':types.SimpleNamespace(EnableService=lambda *_:self.fail('API enable attempted'))}
        exec(compile(ast.Module(body=[fn],type_ignores=[]),'installed-sdk-enable-method','exec'),ns)
        self.assertFalse(ns['PromptToEnableApi']('synthetic','synthetic'))

class CacheTransportTests(CacheBindingTests):
    def test_real_cache_through_transport_compares_token_once_before_https(self):
        import time
        cap=object.__new__(launch.QualificationCapability)
        cap.clock=time.time;cap.plan={'operationId':'12345678-1234-4234-8234-123456789abc'}
        cap.config_root=self.root;cap.config=None;cap.mode='qualify';cap.last=time.time()
        cap.times={'start':cap.last-1,'readEnd':cap.last+50,'closeoutEnd':cap.last+100,'purgeEnd':self.end}
        cap.e={'sdkReview':{'files':{},'limits':{'cli':27,'https':20,'sql':4,'cache':1}}}
        cap.counts={'cli':0,'https':0,'sql':0,'cache':0}
        temp=tempfile.TemporaryDirectory(dir='/private/tmp');self.addCleanup(temp.cleanup);cap.root=Path(temp.name)
        cap.e.update(plan={**cap.plan,'window':cap.times,'nativeScopeSha256':'0'*64},nativeScope={'database':{}},sourceCommit='0'*40,manifestSha256='0'*64)
        with patch.dict(launch.os.environ,{'HOME':'/Users/debynyhanbanks'},clear=True):
            io=launch.QualificationIO(cap)
            d=next(d for d in launch.current_cli_contract() if d['id']=='token')
            with patch.object(io,'_owned_run',return_value=b'SYNTHETIC_BEARER_NEVER_PERSIST'):
                self.assertEqual(io.cli(d,cap.times['readEnd']),{'accessToken':'SYNTHETIC_BEARER_NEVER_PERSIST'})
                self.assertEqual(cap.counts['cache'],1)
                with self.assertRaisesRegex(model.Stop,'QUALIFIER_LIMIT'):io.cli(d,cap.times['readEnd'])
            cap.counts={'cli':0,'https':0,'sql':0,'cache':0}
            second=tempfile.TemporaryDirectory(dir='/private/tmp');self.addCleanup(second.cleanup);cap.root=Path(second.name)
            with patch.object(io,'_owned_run',return_value=b'SYNTHETIC_MISMATCHED_BEARER'):
                with self.assertRaisesRegex(model.Stop,'TOKEN_CACHE_MISMATCH'):io.cli(d,cap.times['readEnd'])
            self.assertEqual(cap.counts['https'],0);self.assertTrue(io.close(cap.times['closeoutEnd']))

    def test_cache_failures_reach_full_result_without_private_text(self):
        import shutil,sqlite3,datetime,types
        proof=CurrentProofTests();proof.setUp();self.addCleanup(proof.doCleanups)
        original=launch.current_module;acl=original('acl');real_read=acl.read_cached_token
        cases=[('success',None),('expiry','CACHED_TOKEN_EXPIRED'),('sidecar','CACHE_UNCONFIRMED'),
               ('mismatch','TOKEN_CACHE_MISMATCH'),('CONFIG_CHANGED','CONFIG_CHANGED'),
               *[(c,'CACHE_UNCONFIRMED') for c in ['CACHE_BUSY','CACHE_SCHEMA_UNSUPPORTED','CACHED_TOKEN_MISSING','HTTP_TIMEOUT','unexpected']]]
        for kind,expected in cases:
            with self.subTest(kind=kind):
                shutil.rmtree(proof.root,ignore_errors=True);proof.io.calls=[];proof.io.closed=False
                Path(str(self.db)+'-wal').unlink(missing_ok=True)
                expiry=proof.now+(100 if kind=='expiry' else 2000)
                with sqlite3.connect(self.db) as connection:
                    connection.execute('UPDATE access_tokens SET token_expiry=?',(datetime.datetime.fromtimestamp(expiry,datetime.timezone.utc).strftime('%Y-%m-%d %H:%M:%S'),))
                connection.close()
                if kind=='sidecar':Path(str(self.db)+'-wal').write_bytes(b'fake')
                cap=object.__new__(launch.QualificationCapability);cap.clock=lambda:proof.now
                cap.plan=proof.p;cap.config_root=self.root;cap.config=None
                cap.times={'readEnd':proof.now+50,'closeoutEnd':proof.now+100,'purgeEnd':proof.now+1000}
                cap.counts={'cli':0,'cache':0};cap.gate=lambda k:cap.counts.__setitem__(k,cap.counts[k]+1)
                cap.root=self.root;cap.e={'plan':{**proof.p,'window':cap.times},'nativeScope':{'database':{}},'sourceCommit':'0'*40,'manifestSha256':'0'*64}
                transport=launch.QualificationIO(cap);old_cli=proof.io.cli;read_calls=[]
                def read(root,end):
                    read_calls.append(end)
                    if kind=='unexpected':raise RuntimeError('PRIVATE_CACHE_CANARY')
                    if kind not in ('success','expiry','sidecar','mismatch'):raise acl.Stop(kind)
                    return real_read(root,end,env={})
                def cli(d,deadline):
                    if d['id']!='token':return old_cli(d,deadline)
                    proof.io.calls.append(('cli',d));return transport.cli(d,deadline)
                proof.io.cli=cli
                # Use production transport/cache/error path; mock only SDK stdout and diagnostic persistence here.
                try:
                    with patch.object(acl,'read_cached_token',side_effect=read),patch.object(launch,'current_module',side_effect=lambda n:acl if n=='acl' else original(n)),patch.object(launch,'observed_qualification_cli',side_effect=lambda c,d,call:call()),patch.object(transport,'_owned_run',return_value=b'SYNTHETIC_MISMATCHED_BEARER' if kind=='mismatch' else b'SYNTHETIC_BEARER_NEVER_PERSIST'),patch.dict(launch.os.environ,{'HOME':'/Users/debynyhanbanks'},clear=True):
                        result=proof.run_proof()
                    self.assertEqual(result['failure'],expected,result)
                    self.assertEqual(read_calls,[cap.times['purgeEnd']]);self.assertEqual(cap.counts,{'cli':1,'cache':1})
                    if expected:
                        self.assertIsNone(result['candidate']);self.assertFalse(any(k=='https' for k,d in proof.io.calls))
                        self.assertEqual([d['id'] for k,d in proof.io.calls if k=='cli'][-1],'token')
                    else:self.assertIsNotNone(result['candidate'])
                    self.assertTrue(proof.io.closed and proof.fresh.closed)
                    text=''.join(p.read_text() for p in proof.root.glob('*.json'))
                    for secret in ['PRIVATE_CACHE_CANARY','SYNTHETIC_BEARER_NEVER_PERSIST']:self.assertNotIn(secret,text)
                finally:proof.io.cli=old_cli

# Do not duplicate the helper's three independent cases through subclass discovery.
for _name in list(CacheBindingTests.__dict__):
    if _name.startswith('test_'):setattr(CacheTransportTests,_name,None)

class BindingRecoveryTests(unittest.TestCase):
    def setUp(self):
        import uuid,time,shutil
        self.raw=database_raw();self.now=int(time.time());self.guards=[]
        self.e=self.envelope(self.now)
        self.cap=launch.BindingRecoveryCapability(self.e)
        self.root=self.cap.root
        self.addCleanup(self.cleanup)
        original=launch.start_binding_guard
        def track(cap):
            p=original(cap);self.guards.append(p);return p
        patcher=patch.object(launch,'start_binding_guard',side_effect=track);patcher.start();self.addCleanup(patcher.stop)
        case=self
        class ProofIO:
            proof=True
            def __init__(obj,cap,independent=False):obj.cap=cap;obj.second=independent;obj.calls=[];obj.closed=False;obj.overrides={}
            def cli(obj,d,deadline):
                obj.cap.gate('cli',d['id']);obj.calls.append(('cli',d['id']))
                return copy.deepcopy(obj.overrides.get(d['id'],[{'account':model.OWNER,'status':'ACTIVE'}] if d['id']=='owner' else {'projectId':model.PROJECT,'projectNumber':'123456789012','lifecycleState':'ACTIVE'}))
            def sql(obj,d,password,deadline):
                cleanup=d['id']=='closeout';label=('closeout-independent' if obj.second else 'closeout-main') if cleanup else 'qualification'
                obj.cap.gate('sql',label,cleanup);obj.calls.append(('sql',label))
                if obj.overrides.get('interrupt') and not cleanup:
                    import signal
                    os.kill(os.getpid(),signal.SIGINT)
                return copy.deepcopy(obj.overrides.get(label,{'sessionsAbsent':True} if cleanup else case.raw))
            def close(obj,deadline):obj.closed=True;return obj.overrides.get('close',True)
            def independent(obj):
                fresh=ProofIO(obj.cap,True);fresh.overrides=copy.deepcopy(obj.overrides);case.fresh=fresh;return fresh
        self.io=ProofIO(self.cap);self.fresh=None
    def envelope(self,now,purge=500):
        import uuid
        m=model.verify_local_manifest();iso=lambda x:dt.datetime.fromtimestamp(now+x,dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        e={'version':1,'execution':'PROOF_ONLY','operationId':str(uuid.uuid4()),'qualificationId':str(uuid.uuid4()),
          'project':model.PROJECT,'owner':model.OWNER,'database':{'host':launch._operator_module().DB_HOST,'port':5432,'database':'neondb','user':'neondb_owner'},
          'projectNumberSha256':model.digest('123456789012'),'targetSha256':hashlib.sha256(json.dumps(self.raw['operator'],separators=(',',':')).encode()).hexdigest(),
          'window':{k:iso(v) for k,v in {'start':-10,'cutoff':30,'readEnd':60,'closeoutEnd':400,'purgeEnd':purge}.items()},
          'limits':copy.deepcopy(launch.RECOVERY_LIMITS),'sdkException':'SDK_EXISTING_OWNER_REFRESH_CACHE_INTERNAL_RETRIES_NO_TOKEN_EXPORT',
          'sdkFilesSha256':model.digest(m['sdkReview']['files']),'manifestSha256':launch.source_manifest_sha256(),'sourceCommit':'0'*40}
        return self.seal(e)
    def seal(self,e):
        e.pop('decision',None);e['decision']={'decision':'APPROVE_LOCAL_BINDING_RECOVERY_PROOF','scopeSha256':model.digest(e)};return e
    def cleanup(self):
        import shutil
        for guard in self.guards:
            if guard.poll() is None:
                if self.root.exists() and not (self.root/'purge-now.json').exists():model.reserve(self.root/'purge-now.json',{})
                try:guard.wait(timeout=5)
                except subprocess.TimeoutExpired:guard.terminate();guard.wait(timeout=3)
        shutil.rmtree(self.root,ignore_errors=True);shutil.rmtree(self.cap.input_root,ignore_errors=True)
    def run_recovery(self):return launch.run_binding_recovery(self.cap,self.io)
    def test_positive_two_cli_three_sql_then_private_handoff_and_purge(self):
        r,guard=self.run_recovery();self.assertEqual(r['status'],'HANDOFF_RETAINED',r)
        self.assertFalse(r['liveObserved'] or r['executionReady']);self.assertIsNone(r['candidate'])
        self.assertEqual(self.io.calls,[('cli','owner'),('cli','project'),('sql','qualification'),('sql','closeout-main')])
        self.assertEqual(self.fresh.calls,[('sql','closeout-independent')]);self.assertTrue(self.io.closed and self.fresh.closed)
        h=launch.BindingRecoveryCapability(self.e,mode='handoff')
        self.assertEqual(launch.read_recovered_bindings(h),{'projectNumber':'123456789012','targetId':UID})
        text=''.join(p.read_text() for p in self.root.glob('*.json') if p.name!='recovered-inputs.json')
        for value in ('123456789012',UID,'SYNTHETIC_RECOVERY_ONLY'):self.assertNotIn(value,text)
        model.reserve(self.root/'purge-now.json',{});guard.wait(timeout=5)
        receipt=launch.private_json(self.root/'purge-result.json');self.assertTrue(receipt['rawFilesAbsent'] and receipt['onTime'])
        self.assertFalse((self.root/'recovered-inputs.json').exists())
    def test_same_operation_and_read_reservations_cannot_replay(self):
        self.run_recovery()
        with self.assertRaisesRegex(model.Stop,'RECOVERY_CONSUMED'):launch.BindingRecoveryCapability(self.e)
        with self.assertRaises(FileExistsError):self.cap.gate('cli','owner')
        for kind,label in [('https','anything'),('cache','anything'),('cli','token'),('sql','retired_role')]:
            with self.assertRaises(model.Stop):self.cap.gate(kind,label)
    def test_wrong_owner_stops_before_project_database_or_password(self):
        self.io.overrides['owner']=[{'account':'foreign@example.invalid','status':'ACTIVE'}]
        with patch.object(launch,'hidden_password',side_effect=AssertionError('unexpected credential')):r,g=self.run_recovery()
        self.assertEqual(self.io.calls,[('cli','owner')]);self.assertEqual(r['status'],'BINDING_INPUT_RECOVERY_UNQUALIFIED')
        self.assertFalse((self.root/'recovered-inputs.json').exists());self.assertIsNotNone(g.poll())
    def test_wrong_project_stops_before_database(self):
        self.io.overrides['project']={'projectId':'foreign','projectNumber':'123456789012','lifecycleState':'ACTIVE'}
        r,_=self.run_recovery();self.assertEqual(r['failure'],'RECOVERY_PROJECT')
        self.assertEqual(len(self.io.calls),2);self.assertFalse((self.root/'recovered-inputs.json').exists())
    def test_wrong_target_and_cleanup_failure_never_publish(self):
        self.raw['operator']['status']='ACTIVE';self.io.overrides['close']=False
        r,_=self.run_recovery();self.assertEqual(r['status'],'BINDING_INPUT_RECOVERY_UNQUALIFIED')
        self.assertIn('MAIN_PROCESSES_UNCONFIRMED',r['residuals']);self.assertFalse((self.root/'recovered-inputs.json').exists())
    def test_actual_parent_sigint_closes_both_ports_without_handoff(self):
        self.io.overrides['interrupt']=True;r,g=self.run_recovery()
        self.assertEqual(r['failure'],'INTERRUPTED');self.assertTrue(self.io.closed and self.fresh.closed)
        self.assertFalse((self.root/'recovered-inputs.json').exists());self.assertIsNotNone(g.poll())
    def test_guard_sigterm_purges_its_owned_file(self):
        _,g=self.run_recovery();g.terminate();g.wait(timeout=5)
        self.assertFalse((self.root/'recovered-inputs.json').exists());self.assertTrue(launch.private_json(self.root/'purge-result.json')['rawFilesAbsent'])
    def test_guard_sigkill_requires_explicit_reconciliation_and_no_provider_replay(self):
        _,g=self.run_recovery();g.kill();g.wait(timeout=3)
        self.assertTrue((self.root/'recovered-inputs.json').exists());self.assertFalse((self.root/'purge-result.json').exists())
        c=launch.BindingRecoveryCapability(self.e,mode='closeout')
        with patch.object(launch,'hidden_password',side_effect=AssertionError('replay')):r=launch.closeout_binding_recovery(c)
        self.assertTrue(r['rawFilesAbsent']);self.assertTrue(r['resourceCloseout']['verified']);self.assertIsNone(r['candidate'])
    def test_unknown_replacement_is_not_deleted(self):
        _,g=self.run_recovery();g.kill();g.wait(timeout=3)
        p=self.root/'recovered-inputs.json';raw=p.read_bytes();p.unlink();p.write_bytes(raw);p.chmod(0o600)
        # Force a different inode deterministically, rather than assuming allocator behavior.
        registry=launch.private_json(self.root/'owned-files.json');registry['recovered']['file'][1]=-1
        launch.save_owned_registry(self.cap,registry)
        r=launch.purge_recovery_files(self.cap)
        self.assertFalse(r['rawFilesAbsent']);self.assertTrue(p.exists())
    def test_symlink_and_hardlink_inventory_refuse_without_following(self):
        launch.initialize_recovery(self.cap)
        victim=self.root/'fixture-victim';victim.write_text('synthetic');victim.chmod(0o600)
        p=self.root/'recovered-inputs.json';p.symlink_to(victim)
        with self.assertRaises(model.Stop):launch.purge_recovery_files(self.cap)
        self.assertEqual(victim.read_text(),'synthetic');p.unlink();victim.unlink()
        p.write_text('synthetic');p.chmod(0o600);os.link(p,self.root/'extra-link')
        with self.assertRaises(model.Stop):launch.purge_recovery_files(self.cap)
    def test_deadline_guard_purges_pending_inode_intent(self):
        import time
        # Same source-bound guard, with a valid historic work window ending shortly now.
        e=copy.deepcopy(self.e);iso=lambda x:dt.datetime.fromtimestamp(time.time()+x,dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        e['window']={k:iso(v) for k,v in {'start':-500,'cutoff':-490,'readEnd':-400,'closeoutEnd':-50,'purgeEnd':4}.items()}
        self.seal(e);cap=launch.BindingRecoveryCapability(e,mode='guard');self.cap=cap
        launch.initialize_recovery(cap);g=launch.start_binding_guard(cap)
        with launch.recovery_lock(cap):
            launch.record_private_file(cap,'recovered',{'projectNumber':'123456789012','targetId':UID})
            reg=launch.private_json(self.root/'owned-files.json');reg['recovered']['file']=None;launch.save_owned_registry(cap,reg)
        g.wait(timeout=6);self.assertFalse((self.root/'recovered-inputs.json').exists())
        self.assertTrue(launch.private_json(self.root/'purge-result.json')['onTime'])
    def test_late_purge_reports_retention_breach(self):
        _,g=self.run_recovery();g.kill();g.wait(timeout=3)
        self.cap.clock=lambda:self.cap.times['purgeEnd']+1
        r=launch.purge_recovery_files(self.cap);self.assertTrue(r['rawFilesAbsent']);self.assertFalse(r['onTime']);self.assertEqual(r['status'],'PRIVATE_PURGE_LATE')
    def test_expired_unknown_fields_and_wrong_limits_fail_before_transport(self):
        for mutate in [lambda e:e.update(extra=True),lambda e:e['limits'].update(cli=3),lambda e:e.update(owner='foreign'),lambda e:e['window'].update(purgeEnd='2099-01-01T00:00:00Z')]:
            e=copy.deepcopy(self.e);mutate(e);self.seal(e)
            with self.assertRaises(Exception):launch.BindingRecoveryCapability(e)
        with self.assertRaisesRegex(model.Stop,'RECOVERY_EXTERNAL_ONLY'):launch.BindingRecoveryIO(self.cap)
    def test_malformed_duplicate_and_null_reducer_refuses(self):
        for raw in [None,{}, {**self.raw,'operatorCount':2},{**self.raw,'operator':None},{**self.raw,'extra':1}]:
            with self.assertRaises(Exception):launch.recovery_values(self.cap,[{'account':model.OWNER,'status':'ACTIVE'}],{'projectId':model.PROJECT,'projectNumber':'123456789012','lifecycleState':'ACTIVE'},raw)
        with self.assertRaises(model.Stop):launch.strict_json(b'{"a":1,"a":2}')


    def test_guard_survives_actual_parent_sigkill_and_purges(self):
        import time
        e=copy.deepcopy(self.e);iso=lambda x:dt.datetime.fromtimestamp(time.time()+x,dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        e['window']={k:iso(v) for k,v in {'start':-500,'cutoff':-490,'readEnd':-400,'closeoutEnd':-50,'purgeEnd':6}.items()};self.seal(e)
        input_path=Path(str(self.root)+'-synthetic-request.json');model.reserve(input_path,e);self.addCleanup(lambda:input_path.unlink(missing_ok=True))
        code="""import sys,time
sys.path.insert(0,sys.argv[1])
import qualification_launch as q
c=q.BindingRecoveryCapability(q.private_json(sys.argv[2]),mode='guard')
q.initialize_recovery(c);g=q.start_binding_guard(c)
with q.recovery_lock(c):
 q.record_private_file(c,'recovered',{'projectNumber':'123456789012','targetId':'11111111-2222-4333-8444-555555555555'})
 q.model.reserve(c.root/'handoff-published.json',{'scopeSha256':c.hash})
time.sleep(20)
"""
        parent=subprocess.Popen([launch.SDK_ENV['CLOUDSDK_PYTHON'],'-I','-B','-c',code,str(model.ROOT),str(input_path)],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,start_new_session=True)
        try:
            until=time.monotonic()+3
            while time.monotonic()<until and not (self.root/'handoff-published.json').exists():
                self.assertIsNone(parent.poll());time.sleep(.01)
            self.assertTrue((self.root/'recovered-inputs.json').exists())
            guard_pid=launch.private_json(self.root/'guard-ready.json')['pid']
            parent.kill();parent.wait(timeout=3)
            until=time.monotonic()+7
            while time.monotonic()<until and not (self.root/'purge-result.json').exists():time.sleep(.02)
            self.assertTrue(launch.private_json(self.root/'purge-result.json')['rawFilesAbsent'])
            self.assertFalse((self.root/'recovered-inputs.json').exists())
            until=time.monotonic()+2
            while time.monotonic()<until:
                probe=subprocess.run(['/bin/ps','-o','pid=','-p',str(guard_pid)],capture_output=True)
                if probe.returncode==1:break
                time.sleep(.02)
            self.assertEqual(probe.returncode,1,'orphan guard process absence unconfirmed')
        finally:
            if parent.poll() is None:parent.kill();parent.wait(timeout=3)
    def test_handoff_storage_uses_guard_ack_and_same_expiry(self):
        from types import SimpleNamespace
        _,guard=self.run_recovery();self.cap.mode='handoff';self.cap.external=True
        # This test isolates storage transaction after separately tested authority validation.
        plan={k:None for k in ('mode','externalActionAuthorized','automaticRetryAllowed','allowanceUsd','project','projectNumber','projectNumberSha256','tenantId','jobId','ownerPrincipal','runtimeIdentity','serviceRetention','operationId','keyId','window')}
        plan['projectNumber']='123456789012';plan['window']={k:None for k in ('start','cutoff','workEnd','cleanupEnd','purgeEnd')}
        qualified=SimpleNamespace(plan={'operationId':self.e['qualificationId']},times={'purgeEnd':self.cap.times['purgeEnd']},scope={'target':{'id':UID},'plan':plan})
        with patch.object(launch,'QualificationCapability',return_value=qualified):
            r=launch.handoff_recovered_bindings(self.cap,{'synthetic':'noncredential envelope'})
        self.assertEqual(r['status'],'QUALIFICATION_INPUT_TRANSFERRED');self.assertFalse((self.root/'recovered-inputs.json').exists())
        self.assertTrue((self.cap.input_root/'envelope.json').exists())
        self.assertEqual(set(launch.private_json(self.root/'owned-files.json')),{'recovered','qualification'})
        model.reserve(self.root/'purge-now.json',{});guard.wait(timeout=5)
        self.assertFalse((self.cap.input_root/'envelope.json').exists());self.assertTrue(launch.private_json(self.root/'purge-result.json')['rawFilesAbsent'])
    def test_handoff_never_uses_dead_guard_or_extends_expiry(self):
        from types import SimpleNamespace
        _,guard=self.run_recovery();self.cap.mode='handoff';self.cap.external=True
        plan={k:None for k in ('mode','externalActionAuthorized','automaticRetryAllowed','allowanceUsd','project','projectNumber','projectNumberSha256','tenantId','jobId','ownerPrincipal','runtimeIdentity','serviceRetention','operationId','keyId','window')}
        plan['projectNumber']='123456789012';plan['window']={k:None for k in ('start','cutoff','workEnd','cleanupEnd','purgeEnd')}
        qualified=SimpleNamespace(plan={'operationId':self.e['qualificationId']},times={'purgeEnd':self.cap.times['purgeEnd']+1},scope={'target':{'id':UID},'plan':plan})
        with patch.object(launch,'QualificationCapability',return_value=qualified):
            with self.assertRaisesRegex(model.Stop,'RECOVERY_HANDOFF_SCOPE'):launch.handoff_recovered_bindings(self.cap,{})
        guard.kill();guard.wait(timeout=3);qualified.times['purgeEnd']-=1
        with patch.object(launch,'QualificationCapability',return_value=qualified):
            with self.assertRaisesRegex(model.Stop,'PURGE_GUARD_UNCONFIRMED'):launch.handoff_recovered_bindings(self.cap,{})
        self.assertFalse(self.cap.input_root.exists())
        launch.purge_recovery_files(self.cap)


    def test_recovery_closeout_cannot_race_active_parent(self):
        import fcntl
        _,guard=self.run_recovery();fd=os.open(self.root/'entry.lock',os.O_WRONLY)
        try:
            fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
            with patch.object(launch,'hidden_password',side_effect=AssertionError('concurrent closeout prompt')):
                with self.assertRaises(BlockingIOError):launch.closeout_binding_recovery(launch.BindingRecoveryCapability(self.e,mode='closeout'))
            self.assertTrue((self.root/'recovered-inputs.json').exists())
        finally:os.close(fd)
    def test_clock_rollback_refuses_reads_and_guard_purges(self):
        launch.initialize_recovery(self.cap)
        original=self.cap.clock;self.cap.clock=lambda:self.cap.last-1
        with self.assertRaisesRegex(model.Stop,'CLOCK_ROLLBACK'):self.cap.gate('cli','owner')
        self.cap.clock=original
        with launch.recovery_lock(self.cap):launch.record_private_file(self.cap,'recovered',{'projectNumber':'123456789012','targetId':UID})
        now=original();values=iter([now,now-1]);self.cap.clock=lambda:next(values,now-1)
        result=launch.binding_purge_guard(self.cap)
        self.assertTrue(result['rawFilesAbsent']);self.assertFalse((self.root/'recovered-inputs.json').exists())
    def test_lost_resource_history_never_claims_closeout(self):
        launch.initialize_recovery(self.cap)
        r=launch.closeout_binding_recovery(launch.BindingRecoveryCapability(self.e,mode='closeout'))
        self.assertFalse(r['resourceCloseout']['verified']);self.assertIn('OWNED_PROCESS_HISTORY_UNKNOWN',r['resourceCloseout']['residuals'])
        self.assertIsNone(r['candidate'])


    def test_cli_closeout_does_not_confuse_private_purge_with_resource_closeout(self):
        launch.initialize_recovery(self.cap);out=io.StringIO()
        with contextlib.redirect_stdout(out):code=launch.recovery_main(['--closeout-binding-inputs',str(self.root)])
        self.assertEqual(code,2);self.assertEqual(out.getvalue().strip(),'BINDING_RECOVERY_CLOSEOUT_UNCONFIRMED')
        self.assertTrue(launch.private_json(self.root/'purge-result.json')['rawFilesAbsent'])


class RecoveryStartedAtTests(unittest.TestCase):
    setUp=BindingRecoveryTests.setUp
    envelope=BindingRecoveryTests.envelope
    seal=BindingRecoveryTests.seal
    cleanup=BindingRecoveryTests.cleanup
    run_recovery=BindingRecoveryTests.run_recovery

    def test_actual_start_is_recorded_with_exact_operation_and_source_not_window_start(self):
        actual=time.time()+.25;self.cap.clock=lambda:actual
        result,_=self.run_recovery()
        self.assertEqual(result['status'],'HANDOFF_RETAINED')
        self.assertEqual(result['startedAt'],actual);self.assertNotEqual(result['startedAt'],self.cap.times['start'])
        self.assertEqual(result['operationId'],self.e['operationId']);self.assertEqual(result['sourceCommit'],self.e['sourceCommit'])
        self.assertEqual(result['scopeSha256'],self.cap.hash)
        self.assertEqual(launch.private_json(self.root/'recovery-result.json'),result)
        self.assertEqual(len(self.io.calls),4);self.assertEqual(len(self.fresh.calls),1)

    def test_failed_recovery_keeps_its_original_start_and_binding(self):
        actual=time.time()+.25;self.cap.clock=lambda:actual
        self.io.overrides['owner']=[{'account':'foreign@example.invalid','status':'ACTIVE'}]
        result,_=self.run_recovery()
        self.assertEqual(result['status'],'BINDING_INPUT_RECOVERY_UNQUALIFIED')
        self.assertEqual(result['startedAt'],actual);self.assertEqual(result['scopeSha256'],self.cap.hash)

    def test_expired_nonfinite_and_rollback_start_refuse_before_initialization_or_io(self):
        for value,code in [(True,'RECOVERY_START_TIME'),(float('nan'),'RECOVERY_START_TIME'),(float('inf'),'RECOVERY_START_TIME'),
                           (self.cap.last-1,'CLOCK_ROLLBACK'),(self.cap.times['cutoff'],'RECOVERY_CUTOFF')]:
            with self.subTest(value=value):
                self.cap.clock=lambda:value
                with self.assertRaisesRegex(model.Stop,'^'+code+'$'):self.run_recovery()
                self.assertFalse(self.root.exists());self.assertEqual(self.io.calls,[]);self.assertEqual(self.guards,[])


class RecoveryPreDispatchTests(unittest.TestCase):
    """Actual request consumption/callback ordering with inert capability and I/O ports."""
    def request(self,value):
        import shutil
        path=Path('/private/tmp/p08-binding-request-'+value['operationId'])/'envelope.json'
        path.parent.mkdir(mode=0o700);model.reserve(path,value)
        self.addCleanup(lambda:shutil.rmtree(path.parent,ignore_errors=True))
        return path

    def test_replaced_input_is_checked_at_actual_capability_before_recovery_io(self):
        import uuid
        from types import SimpleNamespace
        for field in ('operationId','sourceCommit','purgeEnd'):
            expected={'operationId':str(uuid.uuid4()),'sourceCommit':'a'*40,'purgeEnd':2000.}
            actual={**expected,field:str(uuid.uuid4()) if field=='operationId' else 'b'*40 if field=='sourceCommit' else 2100.}
            # The actual request path must match its own operation. Opening still
            # belongs to expected; the callback must examine the final loaded cap.
            path=self.request({**expected,'operationId':actual['operationId']})
            initial=launch.private_json(path)
            path.write_text(json.dumps(actual));events=[]
            def capability(value):
                events.append('capability');return SimpleNamespace(external=True,e=value)
            def opening(cap):
                events.append('opening');self.assertEqual(cap.e,actual)
                launch.need(all(cap.e[k]==expected[k] for k in expected),'PACKET_OPENING_BINDING')
            with self.subTest(field=field),patch.object(launch,'BindingRecoveryCapability',side_effect=capability),\
                 patch.object(launch,'BindingRecoveryIO') as io_port,patch.object(launch,'run_binding_recovery') as run:
                with self.assertRaisesRegex(model.Stop,'^PACKET_OPENING_BINDING$'):
                    launch.recovery_main(['--recover-binding-inputs',str(path)],before_recover=opening)
                io_port.assert_not_called();run.assert_not_called()
            self.assertEqual(events,['capability','opening']);self.assertFalse(path.parent.exists())
            if field!='operationId':self.assertNotEqual(initial,actual)

    def test_opening_receives_same_actual_cap_as_dispatch_and_default_is_unchanged(self):
        import uuid
        from types import SimpleNamespace
        for with_callback in (False,True):
            value={'operationId':str(uuid.uuid4())};path=self.request(value);events=[]
            cap=SimpleNamespace(external=True,e=value);io_port=object()
            def opening(actual):
                self.assertIs(actual,cap);self.assertTrue(path.exists());events.append('opening')
            def port(actual):self.assertIs(actual,cap);events.append('io');return io_port
            def run(actual,io_value):
                self.assertIs(actual,cap);self.assertIs(io_value,io_port);events.append('run')
                return {'failure':None,'status':'HANDOFF_RETAINED'},None
            with self.subTest(callback=with_callback),contextlib.redirect_stdout(io.StringIO()),\
                 patch.object(launch,'BindingRecoveryCapability',return_value=cap),\
                 patch.object(launch,'BindingRecoveryIO',side_effect=port),patch.object(launch,'run_binding_recovery',side_effect=run):
                self.assertEqual(launch.recovery_main(['--recover-binding-inputs',str(path)],
                    **({'before_recover':opening} if with_callback else {})),0)
            self.assertEqual(events,(['opening'] if with_callback else [])+['io','run']);self.assertFalse(path.parent.exists())

    def test_callback_cannot_be_used_on_guard_or_closeout(self):
        for mode in ('--binding-input-purge-guard','--closeout-binding-inputs'):
            with self.subTest(mode=mode),patch.object(launch,'BindingRecoveryCapability') as cap:
                with self.assertRaisesRegex(model.Stop,'^RECOVERY_PRE_DISPATCH_SCOPE$'):
                    launch.recovery_main([mode,'/private/tmp/synthetic'],before_recover=lambda _:None)
                cap.assert_not_called()


class BindingRecoveryAuthorityTests(unittest.TestCase):
    def setUp(self):
        import shutil
        self.base=ExternalBindingTests();self.base.setUp();self.addCleanup(self.base.doCleanups)
        helper=BindingRecoveryTests();helper.raw=copy.deepcopy(self.base.case.raw)
        self.e=helper.envelope(self.base.case.now);self.e['execution']='EXTERNAL_READ_ONLY';self.e['sourceCommit']=self.base.e['sourceCommit']
        self.bind()
        self.root=Path('/private/tmp/p08-binding-recovery-'+self.e['operationId']);self.addCleanup(lambda:shutil.rmtree(self.root,ignore_errors=True))
    def bind(self,action='APPROVE_EXACT_P08_BINDING_INPUT_RECOVERY'):
        self.e.pop('decision',None);raw=json.dumps({'owner':'Debynyhan Banks','decision':action,'externalReadAuthorized':True,'scopeSha256':model.digest(self.e)},sort_keys=True).encode()
        name='APP013_P08_BINDING_RECOVERY_OPERATION_20261103.json';(self.base.repo/name).write_bytes(raw)
        self.base.git('add',name);self.base.git('-c','core.hooksPath=/dev/null','commit','--allow-empty','-qm','synthetic recovery decision')
        self.e['decision']={'commit':self.base.git('rev-parse','HEAD'),'path':name,'sha256':model.digest(raw)}
    def cap(self):return launch.BindingRecoveryCapability(self.e,read_commit=self.base.read_commit)
    def test_actual_committed_recovery_decision_is_distinct(self):
        cap=self.cap();self.assertTrue(cap.external);self.assertFalse(self.root.exists())
        self.bind('APPROVE_EXACT_P08_CURRENT_QUALIFICATION')
        with self.assertRaisesRegex(model.Stop,'RECOVERY_OWNER_APPROVAL'):self.cap()
    def test_uncommitted_forged_foreign_fingerprints_and_source_refuse(self):
        saved=copy.deepcopy(self.e)
        for mutate in [lambda e:e['decision'].update(commit='0'*40),lambda e:e['decision'].update(sha256='0'*64),
                       lambda e:e.update(targetSha256='0'*64),lambda e:e.update(projectNumberSha256='0'*64)]:
            mutate(self.e)
            with self.assertRaises(Exception):self.cap()
            self.e=copy.deepcopy(saved)
        self.e['sourceCommit']='0'*40;self.bind()
        with self.assertRaises(Exception):self.cap()
    def test_actual_serializers_only_two_cli_three_sql_no_https_or_cache(self):
        cap=self.cap();launch.initialize_recovery(cap);cap.prepare();io=launch.BindingRecoveryIO(cap)
        with patch.object(io,'_owned_run',return_value=b'[]') as run:
            io.cli(launch.cli_contract()[0],cap.times['readEnd']);io.cli(launch.cli_contract()[2],cap.times['readEnd'])
            self.assertEqual(run.call_count,2);self.assertEqual(run.call_args.args[1]['CLOUDSDK_CORE_MAX_LOG_DAYS'],'0')
            with self.assertRaises(FileExistsError):io.cli(launch.cli_contract()[0],cap.times['readEnd'])
            token=next(d for d in launch.cli_contract() if d['id']=='token')
            with self.assertRaises(model.Stop):io.cli(token,cap.times['readEnd'])
        with patch.object(io,'_owned_run',return_value=b'{"sessionsAbsent":true}') as run:
            io.sql(launch.sql_contract()[0],'SYNTHETIC',cap.times['readEnd']);io.sql(launch.sql_contract()[1],'SYNTHETIC',cap.times['closeoutEnd'])
            self.assertEqual(run.call_count,2);self.assertEqual(run.call_args.args[1]['PGSSLMODE'],'verify-full')
        fresh=io.independent()
        with patch.object(fresh,'_owned_run',return_value=b'{"sessionsAbsent":true}') as run:
            fresh.sql(launch.sql_contract()[1],'SYNTHETIC',cap.times['closeoutEnd']);self.assertEqual(run.call_count,1)
            with self.assertRaises(FileExistsError):fresh.sql(launch.sql_contract()[1],'SYNTHETIC',cap.times['closeoutEnd'])
            with self.assertRaises(model.Stop):fresh.sql(launch.sql_contract()[0],'SYNTHETIC',cap.times['closeoutEnd'])
        with self.assertRaises(model.Stop):io.https({},'synthetic',cap.times['readEnd'])
        self.assertTrue(io.close(cap.times['closeoutEnd']) and fresh.close(cap.times['closeoutEnd']))
    def test_refused_cli_purges_private_request_before_any_credential(self):
        import shutil
        root=Path('/private/tmp/p08-binding-request-'+self.e['operationId']);root.mkdir(mode=0o700);self.addCleanup(lambda:shutil.rmtree(root,ignore_errors=True))
        path=root/'envelope.json';model.reserve(path,self.e)
        with patch.object(launch,'hidden_password',side_effect=AssertionError('credentials before authority')):
            with self.assertRaises(Exception):launch.recovery_main(['--recover-binding-inputs',str(path)])
        self.assertFalse(path.exists() or root.exists())


class RecoveryPasswordTests(unittest.TestCase):
    def test_cap_and_deadline_and_secret_not_printed(self):
        import types
        observed=[]
        @contextlib.contextmanager
        def timer(seconds):observed.append(seconds);yield
        acl=types.SimpleNamespace(http_deadline=timer,Stop=type('TimerStop',(Exception,),{}))
        output=io.StringIO()
        with patch.object(launch.sys.stdin,'isatty',return_value=True),patch.object(launch,'current_module',return_value=acl),patch.object(launch,'hidden_password',return_value='SYNTHETIC_ONLY'),contextlib.redirect_stdout(output):
            self.assertEqual(launch.recovery_password(1000,lambda:0),'SYNTHETIC_ONLY')
            self.assertEqual(launch.recovery_password(45,lambda:0),'SYNTHETIC_ONLY')
        self.assertEqual(observed,[120,45]);self.assertNotIn('SYNTHETIC_ONLY',output.getvalue())
        self.assertIn('120 seconds',output.getvalue());self.assertIn('45 seconds',output.getvalue())
    def test_expired_and_no_tty_never_prompt(self):
        with patch.object(launch,'hidden_password',side_effect=AssertionError('prompt')):
            with patch.object(launch.sys.stdin,'isatty',return_value=True):
                with self.assertRaisesRegex(model.Stop,'RECOVERY_DEADLINE'):launch.recovery_password(1,lambda:1)
            with patch.object(launch.sys.stdin,'isatty',return_value=False):
                with self.assertRaisesRegex(model.Stop,'HIDDEN_INPUT_REQUIRED'):launch.recovery_password(1000,lambda:0)
    def test_actual_timer_classification_and_restoration(self):
        import signal,time
        previous=signal.getsignal(signal.SIGALRM)
        with patch.object(launch.sys.stdin,'isatty',return_value=True),patch.object(launch,'hidden_password',side_effect=lambda:time.sleep(.2)),contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(model.Stop,'RECOVERY_PASSWORD_TIMEOUT'):launch.recovery_password(time.time()+.03)
        self.assertEqual(signal.getitimer(signal.ITIMER_REAL),(0.,0.));self.assertEqual(signal.getsignal(signal.SIGALRM),previous)
    def test_interrupt_restores_timer(self):
        import signal,time
        previous=signal.getsignal(signal.SIGALRM)
        with patch.object(launch.sys.stdin,'isatty',return_value=True),patch.object(launch,'hidden_password',side_effect=KeyboardInterrupt),contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaises(KeyboardInterrupt):launch.recovery_password(time.time()+120)
        self.assertEqual(signal.getitimer(signal.ITIMER_REAL),(0.,0.));self.assertEqual(signal.getsignal(signal.SIGALRM),previous)
    def test_clock_advance_after_input_refuses(self):
        with patch.object(launch.sys.stdin,'isatty',return_value=True),patch.object(launch,'hidden_password',return_value='SYNTHETIC_ONLY'),contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(model.Stop,'RECOVERY_DEADLINE'):launch.recovery_password(10,iter([0,11]).__next__)
    def test_actual_pty_hidden_input_after_old_thirty_second_limit(self):
        import pty,select,time
        master,slave=pty.openpty()
        code="import sys,time;sys.path.insert(0,sys.argv[1]);import qualification_launch as q;v=q.recovery_password(time.time()+120);print('SYNTHETIC_INPUT_ACCEPTED' if v=='synthetic-pty-only' else 'BAD_INPUT')"
        process=subprocess.Popen([launch.sys.executable,'-I','-B','-c',code,str(model.ROOT)],stdin=slave,stdout=slave,stderr=slave,start_new_session=True)
        os.close(slave);output=b''
        try:
            end=time.monotonic()+8
            while b'Qualification SQL password (hidden):' not in output and time.monotonic()<end:
                if select.select([master],[],[],.1)[0]:output+=os.read(master,4096)
            self.assertIn(b'Qualification SQL password (hidden):',output)
            time.sleep(31)
            self.assertIsNone(process.poll())
            os.write(master,b'synthetic-pty-only\n')
            end=time.monotonic()+5
            while b'SYNTHETIC_INPUT_ACCEPTED' not in output and time.monotonic()<end:
                if select.select([master],[],[],.1)[0]:
                    try:output+=os.read(master,4096)
                    except OSError:break
            self.assertEqual(process.wait(timeout=5),0)
            self.assertIn(b'SYNTHETIC_INPUT_ACCEPTED',output);self.assertNotIn(b'synthetic-pty-only',output)
        finally:
            if process.poll() is None:process.kill();process.wait(timeout=5)
            os.close(master)


def restart_child_code(repo,crash=False,pg=None):
    # Only committed-source reads are redirected to a disposable Git repository.
    # Public command, authority checks, input purge, locks and SQL serializer are real.
    return "\n".join([
        "import sys,os,json,signal;from pathlib import Path",
        "sys.path.insert(0,sys.argv[1]);import qualification_launch as q",
        "original=q.current_module;a=original('authority');read=a.committed",
        f"a.committed=lambda repo,commit,path:read(Path({str(repo)!r}),commit,path)",
        "q.current_module=lambda name:a if name=='authority' else original(name)",
        "q.QualificationCapability.prepare=lambda cap:None" if crash else "",
        "q.recovery_password=lambda *args:os.kill(os.getpid(),signal.SIGKILL)" if crash else "q.recovery_password=lambda *args:'synthetic-restart-only'",
        "old_run=q.NativeIO._owned_run",
        "def cleanup_sql(self,argv,env,deadline,**kwargs):",
        " assert argv[-1]==q.CLOSEOUT_SQL and env['PGSSLMODE']=='verify-full'",
        " assert env['PGAPPNAME'].startswith('signmons_p08_qualification_')",
        (f" argv=list(argv);argv[argv.index('-h')+1]='127.0.0.1';argv[1:1]=['-p',{str(pg[0])!r}];return old_run(self,argv,{{**env,'PGSSLROOTCERT':{str(pg[1])!r}}},deadline)" if pg else " return b'{\"sessionsAbsent\":true}'"),
        "q.NativeIO._owned_run=cleanup_sql",
        "raise SystemExit(q.current_main(sys.argv[2:]))",
    ])


class QualificationRestartTests(unittest.TestCase):
    setUp=ExternalBindingTests.setUp
    bind_decision=ExternalBindingTests.bind_decision
    read_commit=ExternalBindingTests.read_commit
    cap=ExternalBindingTests.cap
    def seed(self):
        cap=self.cap();self.root.mkdir(mode=0o700)
        model.reserve(self.root/'entry.lock',{})
        model.reserve(self.root/'attempt.json',{'operationId':cap.plan['operationId'],'scopeSha256':cap.plan['nativeScopeSha256'],'cleanupScopeSha256':model.digest(launch.qualification_cleanup_scope(cap.e))})
        model.reserve(self.root/'cleanup-envelope.json',{'scope':launch.qualification_cleanup_scope(cap.e),'decision':cap.e['decision']})
        return launch.QualificationCleanupCapability(self.root,lambda:self.case.now,self.read_commit)
    def test_actual_parent_death_then_fresh_public_closeout_without_original_input(self):
        import shutil
        directory=Path('/private/tmp/p08-current-input-'+self.case.p['operationId']);directory.mkdir(mode=0o700)
        self.addCleanup(lambda:shutil.rmtree(directory,ignore_errors=True));path=directory/'envelope.json';model.reserve(path,self.e)
        p=subprocess.run([launch.sys.executable,'-I','-B','-c',restart_child_code(self.repo,True),str(model.ROOT),'--qualify-current',str(path)],capture_output=True,timeout=15)
        self.assertEqual(p.returncode,-9,p.stderr.decode());self.assertFalse(path.exists() or directory.exists())
        self.assertTrue((self.root/'cleanup-envelope.json').exists());self.assertFalse((self.root/'independent-closeout.json').exists())
        retained=''.join(p.read_text() for p in self.root.iterdir())
        self.assertNotIn(self.e['nativeScope']['target']['id'],retained);self.assertNotIn(self.e['nativeScope']['plan']['projectNumber'],retained)
        p=subprocess.run([launch.sys.executable,'-I','-B','-c',restart_child_code(self.repo),str(model.ROOT),'--closeout-current',str(self.root)],capture_output=True,timeout=15)
        self.assertEqual(p.returncode,2,p.stderr.decode());result=json.loads((self.root/'recovery-result.json').read_text())
        self.assertEqual(result['residuals'],['OWNED_PROCESS_HISTORY_UNKNOWN']);self.assertIsNone(result['candidate']);self.assertTrue(result['privateInputsAbsent'])
        self.assertEqual(len(list(self.root.glob('read-sql-*.json'))),1)
        with patch.object(launch,'recovery_password',side_effect=AssertionError('replay prompt')):
            with self.assertRaisesRegex(model.Stop,'INDEPENDENT_CLOSEOUT_CONSUMED'):
                launch.recover_current_external(launch.QualificationCleanupCapability(self.root,lambda:self.case.now,self.read_commit))
    def test_interrupted_permission_receipt_allows_fresh_cleanup_without_work_replay(self):
        self.seed()
        code="""import sys,os,signal,json,types
from pathlib import Path
sys.path.insert(0,sys.argv[1]);import qualification_launch as q
root=Path(sys.argv[2]);record=q.private_json(root/'cleanup-envelope.json');scope=record['scope']
sink=object.__new__(q.PermissionDiagnostics);sink.root=root
sink.common={'operationId':scope['operationId'],'cleanupScopeSha256':q.model.digest(scope)}
d=next(d for d in q.current_https_contract('123456789012','signmons-p08-'+'0'*32) if d['id']=='project_permissions')
sink.begin(d);os.kill(os.getpid(),signal.SIGKILL)
"""
        p=subprocess.run([launch.sys.executable,'-I','-B','-c',code,str(model.ROOT),str(self.root)],capture_output=True,timeout=15)
        self.assertEqual(p.returncode,-9,p.stderr.decode())
        self.assertTrue((self.root/'permission-attempt-project_permissions.json').exists())
        self.assertFalse((self.root/'permission-result-project_permissions.json').exists())
        p=subprocess.run([launch.sys.executable,'-I','-B','-c',restart_child_code(self.repo),str(model.ROOT),'--closeout-current',str(self.root)],capture_output=True,timeout=15)
        self.assertEqual(p.returncode,2,p.stderr.decode())
        result=json.loads((self.root/'recovery-result.json').read_text())
        self.assertEqual(result['residuals'],['OWNED_PROCESS_HISTORY_UNKNOWN']);self.assertIsNone(result['candidate'])
        self.assertEqual(len(list(self.root.glob('read-sql-*.json'))),1)
        self.assertFalse((self.root/'permission-result-project_permissions.json').exists())

    def test_cleanup_capability_cannot_dispatch_work(self):
        cap=self.seed()
        with self.assertRaises(model.Stop):launch.QualificationIO(cap)
        io=launch.QualificationIO(cap,True)
        for call in [lambda:io.cli(launch.current_cli_contract()[0],self.case.now+10),lambda:io.https({},'x',self.case.now+10),lambda:io.sql(launch.sql_contract()[0],'synthetic',self.case.now+10)]:
            with self.assertRaises(model.Stop):call()
        self.assertFalse(list(self.root.glob('read-sql-*.json')))
    def test_total_four_sql_reservations_cannot_reset_across_restart(self):
        cap=self.seed()
        for _ in range(4):launch.reserve_qualification_sql(self.root,cap.plan['operationId'])
        model.reserve(self.root/'independent-closeout.json',{'operationId':cap.plan['operationId']})
        with patch.object(launch.NativeIO,'_owned_run',side_effect=AssertionError('over budget')):
            with self.assertRaisesRegex(model.Stop,'QUALIFIER_SQL_BUDGET'):launch.QualificationIO(cap,True).sql(launch.sql_contract()[1],'synthetic',self.case.now+100)
    def test_expired_restart_purges_owned_input_without_password_or_sql(self):
        import shutil
        cap=self.seed();directory=Path('/private/tmp/p08-current-input-'+cap.plan['operationId']);directory.mkdir(mode=0o700)
        self.addCleanup(lambda:shutil.rmtree(directory,ignore_errors=True));model.reserve(directory/'envelope.json',self.e)
        self.case.now=int(cap.times['purgeEnd'])+1
        cap=launch.QualificationCleanupCapability(self.root,lambda:self.case.now,self.read_commit)
        with patch.object(launch,'recovery_password',side_effect=AssertionError('expired prompt')):
            result=launch.recover_current_external(cap)
        self.assertFalse(directory.exists());self.assertIn('QUALIFIER_DEADLINE',result['residuals']);self.assertFalse(list(self.root.glob('read-sql-*.json')))
    def test_foreign_raw_input_is_not_purged(self):
        import shutil
        cap=self.seed();directory=Path('/private/tmp/p08-current-input-'+cap.plan['operationId']);directory.mkdir(mode=0o700)
        self.addCleanup(lambda:shutil.rmtree(directory,ignore_errors=True));model.reserve(directory/'envelope.json',{'foreign':True})
        with patch.object(launch,'recovery_password',side_effect=AssertionError('foreign prompt')):
            with self.assertRaisesRegex(model.Stop,'CLEANUP_INPUT_SCOPE'):launch.recover_current_external(cap)
        self.assertTrue((directory/'envelope.json').exists())
    def test_forged_cleanup_scope_or_missing_committed_cleanup_hash_refuses(self):
        self.seed();path=self.root/'cleanup-envelope.json';record=json.loads(path.read_text());record['scope']['window']['closeoutEnd']='2099-01-01T00:00:00Z';path.write_text(json.dumps(record))
        with self.assertRaises(model.Stop):launch.QualificationCleanupCapability(self.root,lambda:self.case.now,self.read_commit)
    def test_cleanup_decision_reference_source_and_original_input_path_refuse(self):
        self.seed();path=self.root/'cleanup-envelope.json';original=path.read_text()
        for field,value in [('sha256','0'*64),('commit','0'*40),('path','APP013_P08_BINDING_RECOVERY_OPERATION_20261103.json')]:
            record=json.loads(original);record['decision'][field]=value;path.write_text(json.dumps(record))
            with self.assertRaises(Exception):launch.QualificationCleanupCapability(self.root,lambda:self.case.now,self.read_commit)
        path.write_text(original)
        def drift(repo,commit,path):
            raw=self.read_commit(repo,commit,path)
            return raw+b' ' if path.endswith('source-manifest.json') else raw
        with self.assertRaisesRegex(model.Stop,'QUALIFIER_COMMITTED_MANIFEST'):
            launch.QualificationCleanupCapability(self.root,lambda:self.case.now,drift)
        with self.assertRaisesRegex(model.Stop,'CLEANUP_ROOT_SCOPE'):
            launch.current_main(['--closeout-current',str(Path('/private/tmp/p08-current-input-'+self.case.p['operationId'])/'envelope.json')])
    def test_legacy_approval_without_cleanup_scope_is_not_restart_authority(self):
        self.seed();p=self.repo/'APP013_P08_CURRENT_QUALIFICATION_20261103.json';decision=json.loads(p.read_text());decision.pop('cleanupScopeSha256');p.write_text(json.dumps(decision))
        self.git('add',p.name);self.git('-c','core.hooksPath=/dev/null','commit','-qm','synthetic legacy missing cleanup authority')
        path=self.root/'cleanup-envelope.json';record=json.loads(path.read_text());record['decision']={'commit':self.git('rev-parse','HEAD'),'path':p.name,'sha256':model.digest(p.read_bytes())};path.write_text(json.dumps(record))
        with self.assertRaisesRegex(model.Stop,'QUALIFIER_OWNER_APPROVAL'):
            launch.QualificationCleanupCapability(self.root,lambda:self.case.now,self.read_commit)
    def test_prompt_timeout_is_sanitized_and_consumes_independent_attempt(self):
        cap=self.seed()
        with patch.object(launch,'recovery_password',side_effect=model.Stop('RECOVERY_PASSWORD_TIMEOUT')):
            result=launch.recover_current_external(cap)
        self.assertIn('RECOVERY_PASSWORD_TIMEOUT',result['residuals']);self.assertTrue((self.root/'independent-closeout.json').exists());self.assertFalse(list(self.root.glob('read-sql-*.json')))
    def test_concurrent_restart_refuses_before_prompt(self):
        import fcntl
        cap=self.seed();fd=os.open(self.root/'entry.lock',os.O_WRONLY)
        try:
            fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
            with patch.object(launch,'recovery_password',side_effect=AssertionError('concurrent prompt')):
                with self.assertRaises(BlockingIOError):launch.recover_current_external(cap)
        finally:os.close(fd)
    def test_work_prompt_failure_still_writes_unqualified_result(self):
        cap=self.cap();t=self.case
        with patch.object(launch,'recovery_password',side_effect=model.Stop('RECOVERY_PASSWORD_TIMEOUT')):
            result=launch._produce_current(t.p,t.scope,t.io,lambda:t.now,capability=cap)
        self.assertEqual(result['failure'],'RECOVERY_PASSWORD_TIMEOUT');self.assertIsNone(result['candidate'])
        self.assertTrue((self.root/'cleanup-envelope.json').exists());self.assertTrue((self.root/'result.json').exists())


class SDKDiagnosticTests(unittest.TestCase):
    setUp=ExternalBindingTests.setUp
    bind_decision=ExternalBindingTests.bind_decision
    read_commit=ExternalBindingTests.read_commit
    cap=ExternalBindingTests.cap
    seed=QualificationRestartTests.seed
    def work(self):
        cap=self.cap();self.seed();return cap
    def test_all_labels_and_dynamic_account_never_record_raw_values(self):
        cap=self.work()
        for i,d in enumerate(launch.current_cli_contract('billingAccounts/ABCDEF-123456'),1):
            cap.counts['cli']=i
            self.assertEqual(launch.observed_qualification_cli(cap,d,lambda:b'SYNTHETIC_SECRET_RESPONSE'),b'SYNTHETIC_SECRET_RESPONSE')
            r=json.loads((self.root/f'cli-result-{i:02d}.json').read_text())
            self.assertEqual(r['descriptorId'],d['id']);self.assertEqual(r['status'],'RETURNED');self.assertIsNone(r['failureCode'])
        text=''.join(p.read_text() for p in self.root.glob('cli-*.json'))
        for secret in ['SYNTHETIC_SECRET_RESPONSE','billingAccounts/ABCDEF-123456','argv','accessToken']:
            self.assertNotIn(secret,text)
        self.assertEqual(len(list(self.root.glob('cli-*.json'))),54)
    def test_unknown_descriptor_or_changed_argv_refuses_before_record_or_invoke(self):
        cap=self.work();cap.counts['cli']=1;d=copy.deepcopy(launch.current_cli_contract()[0]);d['argv']=(*d['argv'],'SYNTHETIC_SECRET_ARGV')
        for value in [d,{'id':'SYNTHETIC_SECRET_LABEL','argv':()}]:
            with self.assertRaises(model.Stop):launch.observed_qualification_cli(cap,value,lambda:self.fail('invoke'))
        self.assertFalse(list(self.root.glob('cli-*.json')))
    def test_actual_owned_timeout_identifies_label_and_closes_child(self):
        cap=self.work();io=launch.QualificationIO(cap);d=launch.current_cli_contract()[2]
        def slow(argv,env,deadline):return launch.NativeIO._owned_run(io,[launch.sys.executable,'-c','import time;time.sleep(5)'],{'PATH':'/usr/bin:/bin'},io.clock()+2.3)
        try:
            with patch.object(io,'_owned_run',side_effect=slow):
                with self.assertRaisesRegex(model.Stop,'PROCESS_TIMEOUT'):io.cli(d,cap.times['readEnd'])
            r=json.loads((self.root/'cli-result-01.json').read_text())
            self.assertEqual((r['descriptorId'],r['status'],r['failureCode']),('project','FAILED','PROCESS_TIMEOUT'))
            self.assertGreaterEqual(r['elapsedMilliseconds'],200);self.assertFalse(io.children)
        finally:self.assertTrue(io.close(cap.times['closeoutEnd']))
    def test_unrecognized_exception_text_is_never_retained_or_propagated(self):
        cap=self.work();cap.counts['cli']=1
        with self.assertRaisesRegex(model.Stop,'^CLI_UNCONFIRMED$'):
            launch.observed_qualification_cli(cap,launch.current_cli_contract()[0],lambda:(_ for _ in ()).throw(model.Stop('SYNTHETIC_SECRET_ERROR')))
        self.assertNotIn('SYNTHETIC_SECRET_ERROR',''.join(p.read_text() for p in self.root.iterdir()))
    def test_duplicate_and_over_limit_reservations_never_dispatch(self):
        cap=self.work();cap.counts['cli']=1;d=launch.current_cli_contract()[0]
        launch.observed_qualification_cli(cap,d,lambda:b'[]')
        with self.assertRaisesRegex(model.Stop,'CLI_DIAGNOSTIC_WRITE_UNCONFIRMED'):launch.observed_qualification_cli(cap,d,lambda:self.fail('duplicate invoke'))
        cap.counts['cli']=28
        with self.assertRaisesRegex(model.Stop,'CLI_DIAGNOSTIC_LIMIT'):launch.observed_qualification_cli(cap,d,lambda:self.fail('limit invoke'))
    def test_partial_receipt_does_not_block_cleanup_or_create_candidate(self):
        cap=self.seed();model.reserve(self.root/'cli-attempt-01.json',{'status':'RESERVED'})
        (self.root/'cli-result-01.json').write_text('{');(self.root/'cli-result-01.json').chmod(0o600)
        with patch.object(launch,'recovery_password',return_value='synthetic'),patch.object(launch.NativeIO,'_owned_run',return_value=b'{"sessionsAbsent":true}'):
            r=launch.recover_current_external(cap)
        self.assertIsNone(r['candidate']);self.assertEqual(r['residuals'],['OWNED_PROCESS_HISTORY_UNKNOWN'])
        self.assertNotIn('transportReservations',r)
    def test_diagnostic_write_failure_stops_work_but_preserves_independent_cleanup(self):
        cap=self.cap();t=self.case;reserve=model.reserve
        def write(path,value):
            if Path(path).name=='cli-result-01.json':raise OSError('synthetic unavailable')
            return reserve(path,value)
        def cloud(adapter,deadline):
            cap.counts['cli']=1
            return launch.observed_qualification_cli(cap,launch.current_cli_contract()[0],lambda:b'[]')
        with patch.object(model,'reserve',side_effect=write),patch.object(launch.CurrentAdapter,'read_cloud',cloud),patch.object(launch,'recovery_password',return_value='synthetic'):
            r=launch._produce_current(t.p,t.scope,t.io,cap.clock,capability=cap)
        self.assertEqual(r['failure'],'CLI_DIAGNOSTIC_WRITE_UNCONFIRMED');self.assertIsNone(r['candidate']);self.assertEqual(r['residuals'],[])
        self.assertEqual(r['transportReservations']['cli'],1);self.assertEqual(r['reservationSemantics'],'RESERVATIONS_NOT_PROVIDER_REQUEST_COUNTS')
    def test_actual_crash_leaves_reservation_unknown_and_fresh_cleanup_still_works(self):
        import shutil
        directory=Path('/private/tmp/p08-current-input-'+self.case.p['operationId']);directory.mkdir(mode=0o700);self.addCleanup(lambda:shutil.rmtree(directory,ignore_errors=True));path=directory/'envelope.json';model.reserve(path,self.e)
        code=restart_child_code(self.repo,True).replace("q.recovery_password=lambda *args:os.kill(os.getpid(),signal.SIGKILL)","q.recovery_password=lambda *args:'synthetic'")
        code=code.replace('q.NativeIO._owned_run=cleanup_sql',f"q.CONFIG_ROOT=Path({str(self.repo/'synthetic-config')!r});q.NativeIO._owned_run=lambda *args:os.kill(os.getpid(),signal.SIGKILL)")
        p=subprocess.run([launch.sys.executable,'-I','-B','-c',code,str(model.ROOT),'--qualify-current',str(path)],capture_output=True,timeout=15)
        self.assertEqual(p.returncode,-9,p.stderr.decode());self.assertFalse(directory.exists());self.assertTrue((self.root/'cli-attempt-01.json').exists());self.assertFalse((self.root/'cli-result-01.json').exists())
        p=subprocess.run([launch.sys.executable,'-I','-B','-c',restart_child_code(self.repo),str(model.ROOT),'--closeout-current',str(self.root)],capture_output=True,timeout=15)
        self.assertEqual(p.returncode,2,p.stderr.decode());r=json.loads((self.root/'recovery-result.json').read_text());self.assertEqual(r['residuals'],['OWNED_PROCESS_HISTORY_UNKNOWN']);self.assertIsNone(r['candidate'])


class QualificationHttpDeadlineTests(unittest.TestCase):
    """Real alarm boundaries around in-memory HTTP responses; no external I/O."""
    def setUp(self):
        import signal
        self.signal=signal;self.offset=0
        self.io=object.__new__(launch.NativeIO)
        self.io.closed=False;self.io.clock=lambda:time.time()+self.offset
        self.deadline=time.time()+30;self.calls=[]
        self.descriptor=launch.current_https_contract('123456789012','signmons-p08-'+'0'*32)[0]
        self.acl=launch.current_module('acl')
        original=launch.current_module
        mocked=patch.object(launch,'current_module',side_effect=lambda name:self.acl if name=='acl' else original(name))
        mocked.start();self.addCleanup(mocked.stop)
        self.handler=signal.getsignal(signal.SIGALRM)
        self.assertEqual(signal.getitimer(signal.ITIMER_REAL),(0.0,0.0))

    @contextlib.contextmanager
    def accelerated(self):
        original=self.acl.http_deadline;budgets=[]
        @contextlib.contextmanager
        def bounded(seconds):
            budgets.append(seconds)
            with original(min(.04,seconds)):yield
        with patch.object(self.acl,'http_deadline',bounded):yield budgets

    def invoke(self,response=None,error=None,opened=None):
        def opening(*args,**kwargs):
            self.calls.append(kwargs['timeout'])
            if opened:return opened()
            if error is not None:raise error
            return response
        with patch('urllib.request.build_opener') as opener:
            opener.return_value.open.side_effect=opening
            return self.io.https(self.descriptor,'synthetic-token',self.deadline)

    def assert_restored(self):
        self.assertEqual(self.signal.getitimer(self.signal.ITIMER_REAL),(0.0,0.0))
        self.assertIs(self.signal.getsignal(self.signal.SIGALRM),self.handler)

    def test_success_and_rejected_output_close_before_success(self):
        for body,status,expected in ((b'{}',200,None),(b'',204,None),(b'x'*65537,200,'HTTPS_OUTPUT_OVERSIZE'),(b'{}',302,'HTTPS_REDIRECT')):
            with self.subTest(status=status,expected=expected):
                response=io.BytesIO(body);response.status=status
                with self.accelerated() as budgets:
                    if expected:
                        with self.assertRaisesRegex(model.Stop,'^'+expected+'$'):self.invoke(response)
                    else:self.assertEqual(self.invoke(response),{'status':status,'body':body or b'{}'})
                self.assertTrue(response.closed);self.assertEqual(budgets,[14]+([1] if expected else []))
                self.assert_restored()

    def test_open_timeout_is_one_request_and_restores_alarm(self):
        with self.accelerated() as budgets:
            with self.assertRaisesRegex(model.Stop,'^HTTPS_REFUSED$'):self.invoke(opened=lambda:time.sleep(5))
        self.assertEqual(self.calls,[15]);self.assertEqual(budgets,[14]);self.assert_restored()

    def test_hanging_and_dripping_read_have_one_wall_deadline(self):
        for dripping in (False,True):
            self.calls.clear()
            class Response:
                status=200;closed=False
                def read(self,size):
                    if not dripping:time.sleep(5)
                    while True:time.sleep(.003)
                def close(self):self.closed=True
            response=Response();started=time.monotonic()
            with self.accelerated() as budgets:
                with self.assertRaisesRegex(model.Stop,'^HTTPS_REFUSED$'):self.invoke(response)
            self.assertLess(time.monotonic()-started,1);self.assertEqual(budgets,[14,1])
            self.assertEqual(len(self.calls),1);self.assertTrue(response.closed);self.assert_restored()

    def test_normal_and_leftover_close_hang_cannot_report_success(self):
        class Response:
            status=200;closes=0
            def read(self,size):return b'{}'
            def close(self):self.closes+=1;time.sleep(5)
        response=Response();started=time.monotonic()
        with self.accelerated() as budgets:
            with self.assertRaisesRegex(model.Stop,'^HTTPS_RESPONSE_CLOSE_UNCONFIRMED$'):self.invoke(response)
        self.assertEqual(budgets,[14,1]);self.assertEqual(response.closes,2);self.assertEqual(len(self.calls),1)
        self.assertLess(time.monotonic()-started,1);self.assert_restored()

    def test_primary_failure_and_interrupt_survive_failed_leftover_close(self):
        for primary in (OSError('PRIVATE_PRIMARY'),model.Stop('HTTPS_OUTPUT_OVERSIZE'),KeyboardInterrupt(),SystemExit(7)):
            for hanging in (False,True):
                with self.subTest(primary=type(primary).__name__,hanging=hanging):
                    class Response:
                        status=200
                        def read(self,size):raise primary
                        def close(self):
                            if hanging:time.sleep(5)
                            raise OSError('PRIVATE_CLOSE')
                    with self.accelerated():
                        with self.assertRaises(model.Stop if isinstance(primary,OSError) else type(primary)) as caught:self.invoke(Response())
                    if isinstance(primary,OSError):self.assertEqual(str(caught.exception),'HTTPS_REFUSED')
                    else:self.assertIs(caught.exception,primary)
                    self.assertNotIn('PRIVATE_',str(caught.exception));self.assert_restored()

    def test_http_error_body_is_closed_and_read_timeout_retains_refusal(self):
        import urllib.error
        body=io.BytesIO(b'{"error":{}}');error=urllib.error.HTTPError(self.descriptor['url'],403,'synthetic',{},body)
        self.assertEqual(self.invoke(error=error)['status'],403);self.assertTrue(body.closed)
        class Body:
            closed=False
            def read(self,size):time.sleep(5)
            def close(self):self.closed=True
        body=Body();error=urllib.error.HTTPError(self.descriptor['url'],403,'synthetic',{},body)
        with self.accelerated():
            with self.assertRaisesRegex(model.Stop,'^HTTPS_REFUSED$'):self.invoke(error=error)
        self.assertTrue(body.closed);self.assert_restored()

    def test_phase_expiry_never_adds_local_disposal_time(self):
        class Response:
            status=200;closes=0
            def read(self,size):time.sleep(5)
            def close(self):self.closes+=1
        response=Response();self.deadline=time.time()+.04
        original_close=response.close
        def close():
            response.closed_at=time.time();original_close()
        response.close=close
        with self.assertRaisesRegex(model.Stop,'^HTTPS_REFUSED$'):self.invoke(response)
        # A2 reserves disposal time inside the same deadline; no post-deadline grace.
        self.assertEqual(response.closes,1);self.assertLessEqual(response.closed_at,self.deadline)
        self.assertLessEqual(self.calls[0],.04);self.assert_restored()
        self.calls.clear();self.deadline=time.time()-1
        with self.assertRaisesRegex(model.Stop,'^HTTPS_DEADLINE$'):self.invoke()
        self.assertEqual(self.calls,[])

    def test_active_alarm_is_refused_before_opener_and_preserved(self):
        def handler(*args):pass
        self.signal.signal(self.signal.SIGALRM,handler);self.signal.setitimer(self.signal.ITIMER_REAL,20)
        try:
            with self.assertRaisesRegex(model.Stop,'^HTTPS_REFUSED$'):self.invoke()
            self.assertEqual(self.calls,[]);self.assertIs(self.signal.getsignal(self.signal.SIGALRM),handler)
            self.assertGreater(self.signal.getitimer(self.signal.ITIMER_REAL)[0],19)
        finally:
            self.signal.setitimer(self.signal.ITIMER_REAL,0);self.signal.signal(self.signal.SIGALRM,self.handler)

    def test_clock_rollback_refuses_success_without_replacing_primary_failure(self):
        owner=self
        class Response:
            status=200;closed=False
            def read(self,size):owner.offset=-1;return b'{}'
            def close(self):self.closed=True
        response=Response()
        with self.assertRaisesRegex(model.Stop,'^HTTPS_DEADLINE$'):self.invoke(response)
        self.assertFalse(response.closed);self.assert_restored()

    def test_sampled_rollback_above_initial_clock_still_refuses_success(self):
        response=io.BytesIO(b'{}');response.status=200;self.deadline=200
        with patch.object(self.io,'clock',side_effect=[100,100,110,105,105]):
            with self.assertRaisesRegex(model.Stop,'^HTTPS_DEADLINE$'):self.invoke(response)
        self.assertFalse(response.closed);self.assert_restored()


class ServiceProjectionTests(unittest.TestCase):
    setUp=CurrentProofTests.setUp
    run_proof=CurrentProofTests.run_proof
    def test_eight_fixed_masks_and_legacy_contract_unchanged(self):
        rows=launch.current_https_contract('123456789012',self.p['prospectiveKeyId'])
        services=[d for d in rows if d['id'].startswith('service_')]
        self.assertEqual(len(rows),19);self.assertEqual(len(services),8)
        for i,d in enumerate(services):
            self.assertEqual(d,{'id':f'service_{i}','method':'GET','url':'https://serviceusage.googleapis.com/v1/projects/123456789012/services/'+launch.CURRENT_SERVICES[i]+'?fields=name,state','body':None})
        legacy=launch.access_https_contract('123456789012',self.p['prospectiveKeyId'])
        self.assertTrue(all('?' not in d['url'] for d in legacy))
        self.assertTrue(all('?' not in d['url'] for d in rows if not d['id'].startswith('service_')))
    def test_actual_request_projects_large_config_and_exact_names_parse(self):
        from urllib.parse import urlsplit,parse_qs
        native=launch.NativeIO(lambda:self.now,self.p['operationId']);original=self.io.https
        captured=[];responses=[]
        class Response:
            status=200;closed=False
            def __init__(self,body):self.body=body
            def read(self,n):return self.body[:n]
            def close(self):self.closed=True
        def opened(request,timeout):
            u=urlsplit(request.full_url);captured.append(request)
            self.assertEqual(request.get_method(),'GET');self.assertIsNone(request.data)
            self.assertEqual(parse_qs(u.query),{'fields':['name,state']})
            full={'name':u.path.removeprefix('/v1/'),'state':'ENABLED','config':{'documentation':'SYNTHETIC_PRIVATE_CONFIG'+'x'*launch.MAX_OUTPUT}}
            self.assertGreater(len(json.dumps(full).encode()),launch.MAX_OUTPUT)
            projected={k:full[k] for k in ('name','state')};response=Response(json.dumps(projected).encode());responses.append(response);return response
        def https(d,token,deadline):
            if d['id'].startswith('service_'):return native.https(d,token,deadline)
            return original(d,token,deadline)
        with patch.object(self.io,'https',side_effect=https),patch('urllib.request.build_opener') as opener:
            opener.return_value.open.side_effect=opened
            result=self.run_proof()
        self.assertEqual(result['status'],'CURRENT_EVIDENCE_LOCAL_VERIFIED',result)
        self.assertEqual(len(captured),8);self.assertTrue(all(r.closed for r in responses))
        self.assertTrue(self.io.closed and self.fresh.closed)
        self.assertNotIn('SYNTHETIC_PRIVATE_CONFIG',''.join(p.read_text() for p in self.root.glob('*.json')))
    def test_current_boundary_rejects_missing_changed_masks_and_foreign_resources(self):
        base=launch.current_https_contract('123456789012',self.p['prospectiveKeyId'])[0]
        urls=[base['url'].split('?')[0],base['url'].replace('name,state','*'),base['url']+'&fields=config',base['url']+'&key=secret',base['url'].replace('123456789012','123456789013'),base['url'].replace('serviceusage.googleapis.com?','foreign.googleapis.com?')]
        for url in urls:
            adapter=launch.CurrentAdapter(self.p,self.scope,self.io,lambda:self.now);adapter.project_number='123456789012';adapter.token='x'*32
            with patch.object(self.io,'https') as transport,self.assertRaisesRegex(model.Stop,'CURRENT_HTTP_SCOPE'):
                adapter._https({**base,'url':url})
            transport.assert_not_called()
        for url in urls[1:4]:
            with patch('urllib.request.build_opener') as opener,self.assertRaisesRegex(model.Stop,'HTTPS_DESCRIPTOR_SCOPE'):
                launch.NativeIO(lambda:self.now,self.p['operationId']).https({**base,'url':url},'x'*32,self.now+10)
            opener.assert_not_called()
    def test_bad_projected_response_refuses_and_cleanup_still_runs(self):
        import shutil
        name='projects/123456789012/services/serviceusage.googleapis.com'
        bodies=[{}, {'name':None,'state':'ENABLED'},{'name':name,'state':None},{'name':name+'?fields=name,state','state':'ENABLED'},{'name':name.replace('123456789012','123456789013'),'state':'ENABLED'},{'name':name,'state':'DISABLED'},b'\xff',b'{broken']
        for status,body in [(200,b) for b in bodies]+[(403,{'name':name,'state':'ENABLED'})]:
            with self.subTest(status=status,body=body):
                shutil.rmtree(self.root,ignore_errors=True);self.io.override={'service_0':{'status':status,'body':body}}
                result=self.run_proof();self.assertIsNone(result['candidate']);self.assertEqual(result['status'],'CURRENT_EVIDENCE_UNQUALIFIED')
                self.assertTrue(self.io.closed and self.fresh.closed)
    def test_projection_ignored_oversize_still_refuses_without_retry_or_payload(self):
        d=launch.current_https_contract('123456789012',self.p['prospectiveKeyId'])[0]
        class Response:
            status=200;closed=False
            def read(self,n):return (b'SYNTHETIC_PRIVATE_RESPONSE'+b'x'*launch.MAX_OUTPUT)[:n]
            def close(self):self.closed=True
        response=Response()
        with patch('urllib.request.build_opener') as opener:
            opener.return_value.open.return_value=response
            with self.assertRaisesRegex(model.Stop,'^HTTPS_OUTPUT_OVERSIZE$') as error:
                launch.NativeIO(lambda:self.now,self.p['operationId']).https(d,'x'*32,self.now+10)
            self.assertEqual(opener.return_value.open.call_count,1)
        self.assertTrue(response.closed);self.assertNotIn('SYNTHETIC_PRIVATE_RESPONSE',str(error.exception));self.assertEqual(launch.MAX_OUTPUT,65536)


if __name__=="__main__":unittest.main()

class ProjectDiagnosticTests(unittest.TestCase):
    def setUp(self):
        import uuid,hashlib,shutil
        self.fixture=ExternalBindingTests();self.fixture.setUp();self.addCleanup(self.fixture.doCleanups)
        f=self.fixture;self.now=f.case.now;self.number='123456789012'
        pin=patch.object(launch,'PROJECT_NUMBER_SHA256',model.digest(self.number));pin.start();self.addCleanup(pin.stop)
        iso=lambda n:dt.datetime.fromtimestamp(self.now+n,dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        m=model.verify_local_manifest()
        self.e={'version':1,'execution':'EXTERNAL_READ_ONLY','operationId':str(uuid.uuid4()),'project':model.PROJECT,'owner':model.OWNER,
            'projectNumberSha256':model.digest(self.number),'sourceCommit':f.e['sourceCommit'],'manifestSha256':launch.source_manifest_sha256(),
            'sdkFilesSha256':model.digest(m['sdkReview']['files']),'sdkException':'SDK_EXISTING_OWNER_REFRESH_CACHE_INTERNAL_RETRIES_NO_TOKEN_EXPORT',
            'window':{k:iso(v) for k,v in {'start':-1,'cutoff':30,'readEnd':60,'closeoutEnd':90}.items()},
            'limits':{'cli':2,'sql':0,'https':0,'cache':0}}
        self.bind();self.root=Path('/private/tmp/p08-owner-project-'+self.e['operationId']);self.addCleanup(lambda:shutil.rmtree(self.root,ignore_errors=True))
    def bind(self):
        f=self.fixture;self.e.pop('decision',None);path='APP013_P08_OWNER_PROJECT_DIAGNOSTIC_OPERATION_20261109.json'
        raw=json.dumps({'owner':'Debynyhan Banks','decision':'APPROVE_EXACT_P08_OWNER_PROJECT_DIAGNOSTIC','externalReadAuthorized':True,'scopeSha256':model.digest(self.e)}).encode()
        (f.repo/path).write_bytes(raw);f.git('add',path);f.git('-c','core.hooksPath=/dev/null','commit','--allow-empty','-qm','synthetic diagnostic approval')
        self.e['decision']={'commit':f.git('rev-parse','HEAD'),'path':path,'sha256':model.digest(raw)}
    def cap(self,mode='diagnose'):
        return launch.ProjectDiagnosticCapability(self.e,lambda:self.now,mode,self.fixture.read_commit)
    def io(self,override=None):
        case=self
        class IO:
            proof=True
            def __init__(self):self.calls=[];self.closed=False
            def cli(self,d,deadline):
                self.calls.append(d)
                if override and d['id'] in override:
                    v=override[d['id']]
                    if isinstance(v,BaseException):raise v
                    return v
                return json.dumps([{'account':model.OWNER,'status':'ACTIVE'}] if d['id']=='owner' else
                    {'projectId':model.PROJECT,'projectNumber':case.number,'lifecycleState':'ACTIVE'}).encode()
            def close(self,deadline):self.closed=True;return True
        return IO()
    def test_positive_exact_two_commands_private_output_and_closeout(self):
        io=self.io();r=launch.run_project_diagnostic(self.cap(),io)
        self.assertEqual(r['status'],'OWNER_PROJECT_OBSERVED');self.assertIsNone(r['candidate']);self.assertFalse(r['executionReady'] or r['liveObserved'])
        self.assertEqual(io.calls,[launch.cli_contract()[0],launch.cli_contract()[2]]);self.assertTrue(io.closed)
        text=''.join(p.read_text() for p in self.root.iterdir());self.assertNotIn(self.number,text)
        self.assertEqual(launch.closeout_project_diagnostic(self.cap('closeout'))['residuals'],[])
        with self.assertRaises(model.Stop):launch.closeout_project_diagnostic(self.cap('closeout'))
        with self.assertRaises(model.Stop):self.cap()
    def test_shapes_and_secret_canaries_stop_before_next_command(self):
        import shutil
        cases=[('owner',b'{}'),('owner',b'null'),('owner',b'[]'),('owner',b'[{"account":"SECRET_CANARY","status":"ACTIVE"}]'),
            ('owner',b'\xff'),('owner',b'{broken SECRET_CANARY'),('project',b'null'),('project',b'{}'),
            ('project',b'{"projectId":"signmons","projectNumber":null,"lifecycleState":"ACTIVE"}'),
            ('project',b'{"projectId":"signmons","projectNumber":"999999999999","lifecycleState":"ACTIVE"}'),
            ('project',model.Stop('SECRET_CANARY')),('project',model.Stop('PROCESS_TIMEOUT'))]
        for descriptor,value in cases:
            with self.subTest(descriptor=descriptor,value=type(value).__name__):
                shutil.rmtree(self.root,ignore_errors=True);io=self.io({descriptor:value});r=launch.run_project_diagnostic(self.cap(),io)
                self.assertEqual(r['status'],'OWNER_PROJECT_UNQUALIFIED');self.assertTrue(io.closed);self.assertIsNone(r['candidate'])
                self.assertEqual(len(io.calls),1 if descriptor=='owner' else 2)
                self.assertNotIn('SECRET_CANARY',''.join(p.read_text() for p in self.root.iterdir()))
    def test_authority_pin_and_window_mutations_refuse_before_dispatch(self):
        original=copy.deepcopy(self.e)
        mutations=[lambda e:e.update(execution='PROOF_ONLY'),lambda e:e['limits'].update(sql=1),lambda e:e.update(owner='foreign'),
            lambda e:e.update(projectNumberSha256='0'*64),lambda e:e.update(manifestSha256='0'*64),lambda e:e.update(sdkFilesSha256='0'*64),
            lambda e:e.update(sourceCommit='0'*40),lambda e:e['decision'].update(commit='0'*40),lambda e:e['decision'].update(sha256='0'*64),
            lambda e:e['decision'].update(path='wrong.json'),lambda e:e.update(extra=True),lambda e:e['window'].update(readEnd=e['window']['start'])]
        for mutate in mutations:
            self.e=copy.deepcopy(original);mutate(self.e)
            with self.assertRaises(Exception):self.cap()
            self.assertFalse(self.root.exists())
        self.e=original;self.now+=31
        with self.assertRaises(model.Stop):self.cap()
        self.now-=100
        with self.assertRaises(model.Stop):self.cap()
    def test_config_change_and_clock_rollback_stop_project(self):
        import shutil
        for rollback in (True,False):
            shutil.rmtree(self.root,ignore_errors=True);io=self.io();original=io.cli
            def cli(d,deadline):
                result=original(d,deadline)
                if d['id']=='owner':
                    if rollback:self.now-=2
                    else:launch.CONFIG_ROOT.joinpath('configurations/config_default').write_text('[core]\nproject = foreign\n')
                return result
            io.cli=cli;r=launch.run_project_diagnostic(self.cap(),io)
            self.assertEqual(r['status'],'OWNER_PROJECT_UNQUALIFIED');self.assertEqual(len(io.calls),1);self.assertTrue(io.closed)
            self.now=self.fixture.case.now
    def test_diagnostic_transport_denies_sql_https_and_token(self):
        io=launch.ProjectDiagnosticIO(self.cap())
        for invoke in [lambda:io.sql({},'x',0),lambda:io.https({},'x',0),lambda:io.cli(launch.cli_contract()[-1],self.now+10)]:
            with self.assertRaises(model.Stop):invoke()
        self.assertFalse(self.root.exists());self.assertTrue(io.close(self.now+90))
    def test_write_failure_keeps_cleanup_and_sanitizes_error(self):
        real=model.reserve;io=self.io()
        def fail(path,value):
            if path.name=='command-result-owner.json':raise OSError('SECRET_CANARY')
            return real(path,value)
        with patch.object(model,'reserve',side_effect=fail):r=launch.run_project_diagnostic(self.cap(),io)
        self.assertEqual(r['failure'],'DIAGNOSTIC_WRITE_UNCONFIRMED');self.assertTrue(io.closed);self.assertEqual(len(io.calls),1)
        self.assertNotIn('SECRET_CANARY',''.join(p.read_text() for p in self.root.iterdir()))
    def test_owned_subprocess_bytes_use_real_transport_and_cap(self):
        import os
        actual=launch.NativeIO._owned_run;seen=[]
        def owned(io,argv,env,deadline):
            seen.append((argv,env,deadline))
            value=[{'account':model.OWNER,'status':'ACTIVE'}] if len(seen)==1 else {'projectId':model.PROJECT,'projectNumber':self.number,'lifecycleState':'ACTIVE'}
            return actual(io,[launch.sys.executable,'-c','import sys;sys.stdout.write(sys.argv[1])',json.dumps(value)],env,deadline)
        with patch.object(launch.NativeIO,'_owned_run',owned):r=launch.run_project_diagnostic(self.cap())
        self.assertEqual(r['status'],'OWNER_PROJECT_OBSERVED');self.assertEqual(len(seen),2)
        self.assertEqual([s[0] for s in seen],[launch.cli_contract()[0]['argv'],launch.cli_contract()[2]['argv']])
        self.assertTrue(all(s[1]==launch.sdk_environment(os.environ) for s in seen))
        self.assertTrue(all(s[2]==self.now+30 for s in seen));self.assertTrue(r['processCleanupVerified'])
    def test_actual_owned_timeout_and_oversize_are_bounded_and_cleaned(self):
        import shutil,time
        for code,expected in [('import time;time.sleep(5)','PROCESS_TIMEOUT'),('print("SECRET_CANARY"*10000)','PROCESS_OUTPUT_LIMIT')]:
            shutil.rmtree(self.root,ignore_errors=True);cap=self.cap();cap.clock=time.time
            actual=launch.NativeIO._owned_run
            def owned(io,argv,env,deadline):return actual(io,[launch.sys.executable,'-c',code],env,io.clock()+2.3)
            with patch.object(launch.NativeIO,'_owned_run',owned):r=launch.run_project_diagnostic(cap)
            self.assertEqual(r['failure'],expected);self.assertEqual(r['cliReservations'],1);self.assertTrue(r['processCleanupVerified'])
            self.assertNotIn('SECRET_CANARY',''.join(p.read_text() for p in self.root.iterdir()))
    def test_duplicate_concurrent_start_and_closeout_refuse(self):
        import threading,concurrent.futures
        a=self.cap();b=self.cap();started=threading.Event();release=threading.Event();io=self.io();original=io.cli
        def cli(d,deadline):started.set();release.wait(5);return original(d,deadline)
        io.cli=cli
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            pending=pool.submit(launch.run_project_diagnostic,a,io);self.assertTrue(started.wait(5))
            try:
                with self.assertRaises(FileExistsError):launch.run_project_diagnostic(b,self.io())
                with self.assertRaises(BlockingIOError):launch.closeout_project_diagnostic(self.cap('closeout'))
            finally:release.set()
            self.assertEqual(pending.result()['status'],'OWNER_PROJECT_OBSERVED')
    def test_hard_crash_retains_unknown_without_process_kill_or_dispatch(self):
        # Independent reconciliation never invents lost process ownership.
        cap=self.cap();self.root.mkdir(mode=0o700)
        for name,value in [('entry.lock',{}),('envelope.json',self.e),('attempt.json',{'operationId':self.e['operationId'],'scopeSha256':cap.scope_hash})]:model.reserve(self.root/name,value)
        with patch.object(launch.NativeIO,'cli',side_effect=AssertionError('no SDK')),patch.object(launch.os,'killpg',side_effect=AssertionError('no unsafe kill')):
            r=launch.closeout_project_diagnostic(self.cap('closeout'))
        self.assertEqual(r['residuals'],['PROCESS_HISTORY_UNKNOWN']);self.assertIsNone(r['candidate'])

    def test_actual_public_entry_sigkill_and_fresh_closeout(self):
        self._public_interruption('SIGKILL')
    def test_actual_public_entry_sigterm_reaps_owned_child(self):
        self._public_interruption('SIGTERM')
    def _public_interruption(self,kind):
        f=self.fixture;path=f.repo/'diagnostic-input.json';model.reserve(path,self.e)
        code="\n".join([
            "import sys,os,json,signal;from pathlib import Path",
            "sys.path.insert(0,sys.argv[1]);import qualification_launch as q",
            "original=q.current_module;a=original('authority');read=a.committed",
            f"a.committed=lambda repo,commit,path:read(Path({str(f.repo)!r}),commit,path)",
            "q.current_module=lambda name:a if name=='authority' else original(name)",
            f"q.CONFIG_ROOT=Path({str(f.repo/'synthetic-config')!r})",
            f"q.PROJECT_NUMBER_SHA256=q.model.digest({self.number!r})",
            "actual=q.NativeIO._owned_run",
            "def controlled(self,argv,env,deadline):",
            " if sys.argv[2]=='--closeout-owner-project':raise AssertionError('no work')",
            (" os.kill(os.getpid(),signal.SIGKILL)" if kind=='SIGKILL' else
             " return actual(self,[sys.executable,'-c','import os,signal,time;os.kill(os.getppid(),signal.SIGTERM);time.sleep(5)'],env,deadline)"),
            "q.NativeIO._owned_run=controlled",
            "raise SystemExit(q.project_diagnostic_main(sys.argv[2:]))"])
        p=subprocess.run([launch.sys.executable,'-I','-B','-c',code,str(model.ROOT),'--diagnose-owner-project',str(path)],capture_output=True,timeout=15)
        self.assertEqual(p.returncode,-9 if kind=='SIGKILL' else 2,p.stderr.decode())
        self.assertTrue(path.exists()) # public envelope is not deleted
        self.assertEqual(len(list(self.root.glob('command-attempt-*.json'))),1)
        p=subprocess.run([launch.sys.executable,'-I','-B','-c',code,str(model.ROOT),'--closeout-owner-project',str(self.root)],capture_output=True,timeout=15)
        self.assertEqual(p.returncode,2 if kind=='SIGKILL' else 0,p.stderr.decode())
        result=json.loads((self.root/'closeout.json').read_text())
        self.assertEqual(result['residuals'],['PROCESS_HISTORY_UNKNOWN'] if kind=='SIGKILL' else [])
        self.assertIsNone(result['candidate'])
    def test_stale_capability_read_deadline_and_closeout_deadline_refuse(self):
        import shutil
        cap=self.cap();self.now+=31
        with self.assertRaises(model.Stop):launch.run_project_diagnostic(cap,self.io())
        self.assertFalse(self.root.exists());self.now=self.fixture.case.now
        io=self.io();original=io.cli
        def late(d,deadline):self.now+=61;return original(d,deadline)
        io.cli=late;r=launch.run_project_diagnostic(self.cap(),io)
        self.assertEqual(r['failure'],'DIAGNOSTIC_DEADLINE');self.assertEqual(len(io.calls),1)
        self.now+=100
        # Local closeout after expiry cannot authorize a new read.
        self.assertIsNone(launch.closeout_project_diagnostic(self.cap('closeout'))['candidate'])
    def test_environment_override_and_false_approval_are_refused(self):
        with patch.dict(os.environ,{'HTTPS_PROXY':'SECRET_CANARY'}):
            io=self.io();r=launch.run_project_diagnostic(self.cap(),io)
        self.assertEqual(r['failure'],'CREDENTIAL_OVERRIDE');self.assertEqual(io.calls,[])
        f=self.fixture;path=self.e['decision']['path'];raw=(f.repo/path).read_bytes();d=json.loads(raw);d['externalReadAuthorized']=False
        raw=json.dumps(d).encode();(f.repo/path).write_bytes(raw);f.git('add',path);f.git('-c','core.hooksPath=/dev/null','commit','-qm','false decision')
        self.e['decision'].update(commit=f.git('rev-parse','HEAD'),sha256=model.digest(raw))
        with self.assertRaisesRegex(model.Stop,'DIAGNOSTIC_APPROVAL'):self.cap('closeout')


class BillingDiagnosticTests(unittest.TestCase):
    def setUp(self):
        import shutil,uuid
        self.f=ProjectDiagnosticTests();self.f.setUp();self.addCleanup(self.f.doCleanups)
        self.e=copy.deepcopy(self.f.e);self.e.pop('decision');self.e['operationId']=str(uuid.uuid4())
        self.e['limits']=launch.BillingDiagnosticCapability.limits
        path='APP013_P08_BILLING_DIAGNOSTIC_OPERATION_20261112.json'
        raw=json.dumps({'owner':'Debynyhan Banks','decision':'APPROVE_EXACT_P08_BILLING_DIAGNOSTIC_SOCKET_TIMEOUT_10S','externalReadAuthorized':True,'scopeSha256':model.digest(self.e)}).encode()
        f=self.f.fixture;(f.repo/path).write_bytes(raw);f.git('add',path);f.git('-c','core.hooksPath=/dev/null','commit','--allow-empty','-qm','synthetic billing decision')
        self.e['decision']={'commit':f.git('rev-parse','HEAD'),'path':path,'sha256':model.digest(raw)}
        self.root=Path('/private/tmp/p08-billing-diagnostic-'+self.e['operationId']);self.addCleanup(lambda:shutil.rmtree(self.root,ignore_errors=True))
        pin=patch.object(launch,'BILLING_ACCOUNT_SHA256',__import__('hashlib').sha256(b'billingAccounts/SYNTHETIC').hexdigest());pin.start();self.addCleanup(pin.stop)
    def cap(self,mode='diagnose'):
        return launch.BillingDiagnosticCapability(self.e,lambda:self.f.now,mode,self.f.fixture.read_commit)
    def io(self,override=None):
        values={'billing_project':json.dumps({'billingAccountName':'billingAccounts/SYNTHETIC',
            'billingEnabled':True,'projectId':model.PROJECT}).encode()}
        values.update(override or {})
        transport=self.f.io(values);transport.absence_checks=[]
        def verify_absent(deadline):
            transport.absence_checks.append(deadline)
            return transport.closed is True and self.f.now<deadline
        transport.verify_absent=verify_absent
        return transport
    def test_socket_timeout_is_child_local_and_billing_only(self):
        io=launch.BillingDiagnosticIO(self.cap());env={'PATH':'/usr/bin'}
        for descriptor in self.cap().commands():
            with patch.object(launch.NativeIO,'_owned_run',return_value=b'{}') as run:
                io._owned_run(descriptor['argv'],env,self.f.now+30)
                args=run.call_args.args
                self.assertEqual(args[2],self.f.now+30)
                self.assertEqual(args[1].get('CLOUDSDK_CORE_HTTP_TIMEOUT'),
                                 '10' if descriptor['id']=='billing_project' else None)
                self.assertEqual(env,{'PATH':'/usr/bin'})
        with patch.object(launch.NativeIO,'_owned_run') as run:
            with self.assertRaisesRegex(model.Stop,'CREDENTIAL_OVERRIDE'):
                io._owned_run(self.cap().commands()[-1]['argv'],
                              {'CLOUDSDK_CORE_HTTP_TIMEOUT':'300'},self.f.now+30)
            run.assert_not_called()
    def test_installed_sdk_resolves_child_override_without_network(self):
        import subprocess,tempfile,sys
        sdk='/opt/homebrew/Caskroom/gcloud-cli/583.0.0/google-cloud-sdk/lib'
        code="import sys;sys.path[:0]=[sys.argv[1],sys.argv[1]+'/third_party'];from googlecloudsdk.core import transport;print(transport.GetDefaultTimeout())"
        with tempfile.TemporaryDirectory(dir='/private/tmp') as config:
            env={'PATH':'/usr/bin:/bin','HOME':config,'CLOUDSDK_CONFIG':config,
                 'CLOUDSDK_CORE_HTTP_TIMEOUT':'10','CLOUDSDK_CORE_DISABLE_FILE_LOGGING':'true'}
            out=subprocess.check_output([sys.executable,'-c',code,sdk],env=env,timeout=5)
            self.assertEqual(out.strip(),b'10')
            del env['CLOUDSDK_CORE_HTTP_TIMEOUT']
            out=subprocess.check_output([sys.executable,'-c',code,sdk],env=env,timeout=5)
            self.assertEqual(out.strip(),b'300')
    def test_old_diagnostic_approval_cannot_authorize_new_timeout(self):
        old=self.f.fixture.read_commit
        def read(repo,commit,path):
            raw=old(repo,commit,path)
            if path==self.e['decision']['path']:
                value=json.loads(raw);value['decision']='APPROVE_EXACT_P08_BILLING_DIAGNOSTIC'
                raw=json.dumps(value).encode();self.e['decision']['sha256']=model.digest(raw)
            return raw
        raw=read(None,self.e['decision']['commit'],self.e['decision']['path'])
        with self.assertRaisesRegex(model.Stop,'DIAGNOSTIC_APPROVAL'):
            launch.BillingDiagnosticCapability(self.e,lambda:self.f.now,read_commit=read)
    def test_sequence_success_private_receipts_no_retry_and_closeout(self):
        v={'billingAccountName':'billingAccounts/SYNTHETIC','billingEnabled':True,'projectId':model.PROJECT}
        io=self.io({'billing_project':json.dumps(v).encode()})
        r=launch.run_project_diagnostic(self.cap(),io)
        self.assertEqual(r['status'],'BILLING_METADATA_OBSERVED');self.assertEqual(r['cliReservations'],3)
        self.assertEqual([d['id'] for d in io.calls],['owner','project','billing_project'])
        self.assertTrue(r['billingDiagnostic']['accountMatched']);self.assertFalse(r['executionReady'])
        self.assertTrue(r['processAbsenceVerified']);self.assertEqual(io.absence_checks,[self.f.now+90])
        self.assertNotIn('billingAccounts/SYNTHETIC',''.join(p.read_text() for p in self.root.iterdir()))
        self.assertEqual(launch.closeout_project_diagnostic(self.cap('closeout'))['residuals'],[])
        with self.assertRaises(model.Stop):self.cap()
        with self.assertRaises(model.Stop):launch.closeout_project_diagnostic(self.cap('closeout'))
    def test_output_and_category_failures_are_sanitized(self):
        import shutil
        for value in [b'null',b'{}',b'{"billingAccountName":"SECRET_CANARY","billingEnabled":true,"projectId":"signmons"}',model.Stop('BILLING_PERMISSION_DENIED'),RuntimeError('SECRET_CANARY')]:
            io=self.io({'billing_project':value});r=launch.run_project_diagnostic(self.cap(),io)
            self.assertEqual(r['status'],'BILLING_METADATA_UNQUALIFIED');self.assertEqual(r['residuals'],[])
            self.assertNotIn('SECRET_CANARY',''.join(p.read_text() for p in self.root.iterdir()))
            self.assertEqual(launch.closeout_project_diagnostic(self.cap('closeout'))['residuals'],[])
            shutil.rmtree(self.root)
    def test_wrong_order_and_forbidden_transports_fail_before_launch(self):
        cap=self.cap();io=launch.BillingDiagnosticIO(cap)
        with self.assertRaisesRegex(model.Stop,'DIAGNOSTIC_COMMAND'):io.cli(cap.commands()[-1],self.f.now+30)
        for method in (io.sql,io.https):
            with self.assertRaises(model.Stop):method(None)
        self.assertEqual(cap.count,0);self.assertFalse(self.root.exists())
    def test_parent_interruption_keeps_closeout_unknown_and_refuses_replay(self):
        import signal
        pid=os.fork()
        if pid==0:
            io=self.io()
            io.cli=lambda *args:os.kill(os.getpid(),signal.SIGKILL)
            launch.run_project_diagnostic(self.cap(),io)
            os._exit(3)
        _,status=os.waitpid(pid,0)
        self.assertEqual(os.WTERMSIG(status),signal.SIGKILL)
        result=launch.closeout_project_diagnostic(self.cap('closeout'))
        self.assertEqual(result['residuals'],['PROCESS_HISTORY_UNKNOWN'])
        with self.assertRaises(model.Stop):self.cap()

    def test_real_sigint_and_sigterm_before_registration_reap_owned_child(self):
        import signal,shutil
        original=subprocess.Popen
        for sig in (signal.SIGINT,signal.SIGTERM):
            with self.subTest(signal=sig.name):
                shutil.rmtree(self.root,ignore_errors=True);created=[];cap=self.cap()
                previous=signal.getsignal(sig)
                def spawn(argv,**kwargs):
                    self.assertEqual(tuple(argv),cap.commands()[0]['argv'])
                    # The real child exists before NativeIO can register its handle.
                    child=original([launch.sys.executable,'-I','-B','-c',
                        'import sys;sys.stdout.write(sys.argv[1])',
                        json.dumps([{'account':model.OWNER,'status':'ACTIVE'}])],**kwargs)
                    created.append(child);os.kill(os.getpid(),sig)
                    return child
                try:
                    with patch.object(launch.subprocess,'Popen',side_effect=spawn):
                        result=launch.run_project_diagnostic(cap)
                    self.assertEqual(len(created),1);self.assertEqual(result['cliReservations'],1)
                    self.assertEqual(result['status'],'BILLING_METADATA_UNQUALIFIED')
                    self.assertEqual(result['failure'],'INTERRUPTED')
                    self.assertTrue(result['processCleanupVerified']);self.assertTrue(result['processAbsenceVerified'])
                    self.assertIsNotNone(created[0].poll());self.assertTrue(created[0].stdout.closed)
                    self.assertIsNone(result['billingDiagnostic']);self.assertFalse(result['executionReady'])
                    self.assertIs(signal.getsignal(sig),previous)
                    with self.assertRaises(model.Stop):self.cap()
                finally:
                    # The canary remains harness-owned even if the regression fails.
                    for child in created:
                        if child.poll() is None:os.killpg(child.pid,signal.SIGKILL)
                        child.wait(timeout=3)
                        if child.stdout:child.stdout.close()
                        if child.stderr:child.stderr.close()

    def test_pending_during_prepare_boundary_reservation_or_gate_stops_dispatch(self):
        import signal,shutil
        for stage,expected in [('prepare',0),('boundary',0),('reservation',1),('gate',1)]:
            with self.subTest(stage=stage):
                shutil.rmtree(self.root,ignore_errors=True);cap=self.cap();transport=self.io()
                real_reserve=model.reserve
                with contextlib.ExitStack() as stack:
                    if stage=='reservation':
                        def reserve(path,value):
                            answer=real_reserve(path,value)
                            if path.name=='command-attempt-owner.json':os.kill(os.getpid(),signal.SIGTERM)
                            return answer
                        stack.enter_context(patch.object(model,'reserve',side_effect=reserve))
                    else:
                        # Inject within the inherited guard, before the billing
                        # boundary's pending check, rather than after that check.
                        target='inspect' if stage=='boundary' else stage
                        method=getattr(cap,target);emitted=[]
                        def pending(*args):
                            answer=method(*args)
                            if not emitted:emitted.append(True);os.kill(os.getpid(),signal.SIGTERM)
                            return answer
                        stack.enter_context(patch.object(cap,target,side_effect=pending))
                    result=launch.run_project_diagnostic(cap,transport)
                self.assertEqual(transport.calls,[]);self.assertEqual(result['cliReservations'],expected)
                self.assertEqual(result['failure'],'INTERRUPTED')
                self.assertEqual(result['status'],'BILLING_METADATA_UNQUALIFIED')
                self.assertTrue(transport.closed)

    def test_pending_at_native_predispatch_does_not_create_child(self):
        import signal
        cap=self.cap();original=launch.validate_cli_descriptor
        def validate(descriptor):
            answer=original(descriptor);os.kill(os.getpid(),signal.SIGINT);return answer
        with patch.object(launch,'validate_cli_descriptor',side_effect=validate), \
             patch.object(launch.subprocess,'Popen',side_effect=AssertionError('must not dispatch')) as spawn:
            result=launch.run_project_diagnostic(cap)
        spawn.assert_not_called();self.assertEqual(result['cliReservations'],1)
        self.assertEqual(result['failure'],'INTERRUPTED')
        self.assertEqual(result['status'],'BILLING_METADATA_UNQUALIFIED')

    def test_signal_after_each_cli_stops_next_call_and_success(self):
        import signal,shutil
        for target,count in [('owner',1),('project',2),('billing_project',3)]:
            with self.subTest(target=target):
                shutil.rmtree(self.root,ignore_errors=True);transport=self.io();original=transport.cli
                def cli(d,deadline):
                    value=original(d,deadline)
                    if d['id']==target:os.kill(os.getpid(),signal.SIGTERM)
                    return value
                transport.cli=cli;result=launch.run_project_diagnostic(self.cap(),transport)
                self.assertEqual(len(transport.calls),count);self.assertEqual(result['cliReservations'],count)
                self.assertEqual(result['failure'],'INTERRUPTED')
                self.assertEqual(result['status'],'BILLING_METADATA_UNQUALIFIED')
                self.assertTrue(result['processCleanupVerified']);self.assertIsNone(result['candidate'])

    def test_deadline_exhausted_after_reservation_or_before_native_dispatch(self):
        import shutil
        now=self.f.now
        for stage in ('reservation','predispatch'):
            with self.subTest(stage=stage):
                shutil.rmtree(self.root,ignore_errors=True);self.f.now=now;cap=self.cap()
                with contextlib.ExitStack() as stack:
                    if stage=='reservation':
                        original=model.reserve
                        def reserve(path,value):
                            answer=original(path,value)
                            if path.name=='command-attempt-owner.json':self.f.now=now+61
                            return answer
                        stack.enter_context(patch.object(model,'reserve',side_effect=reserve))
                    else:
                        original=launch.validate_cli_descriptor
                        def validate(d):
                            answer=original(d);self.f.now=now+61;return answer
                        stack.enter_context(patch.object(launch,'validate_cli_descriptor',side_effect=validate))
                    spawn=stack.enter_context(patch.object(launch.subprocess,'Popen',side_effect=AssertionError('no late child')))
                    result=launch.run_project_diagnostic(cap)
                spawn.assert_not_called();self.assertEqual(result['cliReservations'],1)
                self.assertEqual(result['failure'],'DIAGNOSTIC_DEADLINE')
                self.assertEqual(result['status'],'BILLING_METADATA_UNQUALIFIED')
        self.f.now=now

    def test_success_uses_real_owned_handles_and_second_absence_check(self):
        original=subprocess.Popen;created=[];cap=self.cap();commands=cap.commands()
        values=[json.dumps([{'account':model.OWNER,'status':'ACTIVE'}]),
            json.dumps({'projectId':model.PROJECT,'projectNumber':self.f.number,'lifecycleState':'ACTIVE'}),
            json.dumps({'billingAccountName':'billingAccounts/SYNTHETIC','billingEnabled':True,'projectId':model.PROJECT})]
        def spawn(argv,**kwargs):
            index=len(created);self.assertEqual(tuple(argv),commands[index]['argv'])
            child=original([launch.sys.executable,'-I','-B','-c',
                'import sys;sys.stdout.write(sys.argv[1])',values[index]],**kwargs)
            created.append(child);return child
        try:
            with patch.object(launch.subprocess,'Popen',side_effect=spawn):
                result=launch.run_project_diagnostic(cap)
            self.assertEqual(result['status'],'BILLING_METADATA_OBSERVED');self.assertEqual(len(created),3)
            self.assertTrue(result['processCleanupVerified']);self.assertTrue(result['processAbsenceVerified'])
            self.assertTrue(all(child.poll() is not None and child.stdout.closed for child in created))
            self.assertEqual(launch.closeout_project_diagnostic(self.cap('closeout'))['residuals'],[])
            text=''.join(p.read_text() for p in self.root.iterdir())
            for private in ('billingAccounts/SYNTHETIC',self.f.number,'argv','pid','accessToken'):
                self.assertNotIn(private,text)
        finally:
            import signal
            for child in created:
                if child.poll() is None:os.killpg(child.pid,signal.SIGKILL)
                child.wait(timeout=3)
                if child.stdout:child.stdout.close()
                if child.stderr:child.stderr.close()

    def test_cleanup_absence_failure_or_missing_verifier_cannot_be_success(self):
        import shutil
        for failure in ('close','absence','absence-error','missing-verifier','nonboolean'):
            with self.subTest(failure=failure):
                shutil.rmtree(self.root,ignore_errors=True);transport=self.io()
                if failure=='close':transport.close=lambda _:False
                elif failure=='absence':transport.verify_absent=lambda _:False
                elif failure=='absence-error':transport.verify_absent=lambda _:(_ for _ in ()).throw(OSError('SECRET_CANARY'))
                elif failure=='missing-verifier':del transport.verify_absent
                else:transport.verify_absent=lambda _:1
                result=launch.run_project_diagnostic(self.cap(),transport)
                self.assertEqual(result['status'],'BILLING_METADATA_UNQUALIFIED')
                self.assertFalse(result['processCleanupVerified'])
                self.assertEqual(result['residuals'],['PROCESS_HISTORY_UNKNOWN'])
                self.assertEqual(json.loads((self.root/'result.json').read_text())['residuals'],['PROCESS_CLEANUP_UNCONFIRMED'])
                closeout=launch.closeout_project_diagnostic(self.cap('closeout'))
                self.assertFalse(closeout['processCleanupVerified']);self.assertEqual(closeout['residuals'],['PROCESS_HISTORY_UNKNOWN'])
                self.assertNotIn('SECRET_CANARY',''.join(p.read_text() for p in self.root.iterdir()))

    def test_retained_completed_handle_requires_reap_and_group_absence(self):
        original=subprocess.Popen;created=[];cap=self.cap();transport=launch.BillingDiagnosticIO(cap)
        descriptor=cap.commands()[0]
        def spawn(argv,**kwargs):
            child=original([launch.sys.executable,'-I','-B','-c','print("{}")'],**kwargs)
            created.append(child);return child
        with patch.object(launch.subprocess,'Popen',side_effect=spawn):
            self.assertEqual(transport._owned_run(descriptor['argv'],{'PATH':'/usr/bin:/bin'},self.f.now+30).strip(),b'{}')
        self.assertTrue(transport.close(self.f.now+90));self.assertFalse(transport.children)
        self.assertEqual(len(created),1);self.assertIn(created[0],transport.observed)
        self.assertTrue(transport.verify_absent(self.f.now+90))
        with patch.object(launch.os,'killpg',return_value=None):
            self.assertFalse(transport.verify_absent(self.f.now+90))
        with patch.object(launch.os,'killpg',side_effect=PermissionError('SECRET_CANARY')):
            self.assertFalse(transport.verify_absent(self.f.now+90))
        for error in (subprocess.TimeoutExpired('synthetic',0),ProcessLookupError('SECRET_CANARY'),OSError('SECRET_CANARY')):
            with self.subTest(reap=type(error).__name__),patch.object(created[0],'wait',side_effect=error):
                self.assertFalse(transport.verify_absent(self.f.now+90))
        with patch.object(created[0],'poll',side_effect=ProcessLookupError('SECRET_CANARY')):
            self.assertFalse(transport.verify_absent(self.f.now+90))
        self.assertTrue(transport.verify_absent(self.f.now+90))

    def test_failed_creation_without_retained_handle_is_not_proof_of_absence(self):
        cap=self.cap()
        with patch.object(launch.subprocess,'Popen',side_effect=OSError('SECRET_CANARY')) as spawn:
            result=launch.run_project_diagnostic(cap)
        self.assertEqual(spawn.call_count,1);self.assertEqual(result['cliReservations'],1)
        self.assertEqual(result['status'],'BILLING_METADATA_UNQUALIFIED')
        self.assertFalse(result['processCleanupVerified']);self.assertFalse(result['processAbsenceVerified'])
        self.assertEqual(result['residuals'],['PROCESS_HISTORY_UNKNOWN'])
        self.assertNotIn('SECRET_CANARY',''.join(p.read_text() for p in self.root.iterdir()))

    def test_finalization_signal_vetoes_readback_without_another_command(self):
        import signal,shutil
        for stage in ('close','before-result','after-result'):
            with self.subTest(stage=stage):
                shutil.rmtree(self.root,ignore_errors=True);transport=self.io();original=model.reserve
                if stage=='close':
                    close=transport.close
                    def interrupted_close(deadline):
                        value=close(deadline);os.kill(os.getpid(),signal.SIGINT);return value
                    transport.close=interrupted_close
                def reserve(path,value):
                    if path.name=='result.json' and stage=='before-result':os.kill(os.getpid(),signal.SIGTERM)
                    answer=original(path,value)
                    if path.name=='result.json' and stage=='after-result':os.kill(os.getpid(),signal.SIGTERM)
                    return answer
                with patch.object(model,'reserve',side_effect=reserve):
                    result=launch.run_project_diagnostic(self.cap(),transport)
                self.assertEqual(len(transport.calls),3)
                self.assertEqual(result['status'],'BILLING_METADATA_UNQUALIFIED');self.assertEqual(result['failure'],'INTERRUPTED')
                readback=launch.read_billing_result(self.cap('closeout'))
                self.assertEqual(readback['status'],'BILLING_METADATA_UNQUALIFIED');self.assertEqual(readback['failure'],'INTERRUPTED')
                self.assertTrue((self.root/'interruption.json').exists())
                closeout=launch.closeout_project_diagnostic(self.cap('closeout'))
                self.assertNotEqual(closeout.get('status'),'BILLING_METADATA_OBSERVED')
                with self.assertRaises(model.Stop):self.cap()

    def test_failed_late_veto_write_cannot_leave_success_for_fresh_reader(self):
        import signal
        transport=self.io();original=model.reserve;veto_attempts=[]
        def reserve(path,value):
            if path.name=='interruption.json':
                veto_attempts.append(True);raise OSError('SECRET_CANARY')
            answer=original(path,value)
            if path.name=='result.json':os.kill(os.getpid(),signal.SIGTERM)
            return answer
        with patch.object(model,'reserve',side_effect=reserve):
            try:result=launch.run_project_diagnostic(self.cap(),transport)
            except (model.Stop,OSError):result=None
        self.assertTrue(veto_attempts);self.assertEqual(len(transport.calls),3)
        if result is not None:self.assertNotEqual(result['status'],'BILLING_METADATA_OBSERVED')
        # A later process has neither the interrupted capability nor an expected-marker flag.
        cap=self.cap('closeout');self.assertFalse(cap.interrupted)
        try:readback=launch.read_billing_result(cap)
        except model.Stop:readback=None
        if readback is not None:self.assertNotEqual(readback['status'],'BILLING_METADATA_OBSERVED')
        try:closeout=launch.closeout_project_diagnostic(cap)
        except model.Stop:closeout=None
        if closeout is not None:self.assertFalse(closeout['processCleanupVerified'])
        self.assertNotIn('SECRET_CANARY',''.join(p.read_text() for p in self.root.iterdir()))

    def test_missing_main_cleanup_history_is_unknown_without_pid_adoption(self):
        launch.run_project_diagnostic(self.cap(),self.io())
        path=self.root/'result.json';legacy=json.loads(path.read_text())
        del legacy['processAbsenceVerified'];path.write_text(json.dumps(legacy))
        with patch.object(launch.NativeIO,'cli',side_effect=AssertionError('no work')), \
             patch.object(launch.os,'killpg',side_effect=AssertionError('no disk PID adoption')):
            result=launch.closeout_project_diagnostic(self.cap('closeout'))
        self.assertFalse(result['processCleanupVerified']);self.assertEqual(result['residuals'],['PROCESS_HISTORY_UNKNOWN'])

    def test_veto_binding_tamper_and_required_marker_deletion_refuse_readback(self):
        import signal
        original=model.reserve
        def reserve(path,value):
            answer=original(path,value)
            if path.name=='result.json':os.kill(os.getpid(),signal.SIGTERM)
            return answer
        with patch.object(model,'reserve',side_effect=reserve):
            launch.run_project_diagnostic(self.cap(),self.io())
        cap=self.cap('closeout');raw=json.loads((self.root/'result.json').read_text());digest=model.digest(raw)
        marker=self.root/'interruption.json';saved=marker.read_bytes();value=json.loads(saved)
        self.assertEqual(value,{'operationId':self.e['operationId'],'scopeSha256':cap.scope_hash,
            'resultSha256':digest,'failure':'INTERRUPTED'})
        self.assertEqual(launch.read_billing_result(cap,digest,interruption_required=True)['failure'],'INTERRUPTED')
        for key,bad in [('operationId','00000000-0000-4000-8000-000000000000'),
            ('scopeSha256','0'*64),('resultSha256','0'*64),('failure','SECRET_CANARY')]:
            with self.subTest(key=key):
                altered={**value,key:bad};marker.write_text(json.dumps(altered))
                with self.assertRaises(model.Stop):launch.read_billing_result(cap,digest,interruption_required=True)
        marker.unlink()
        with self.assertRaises(model.Stop):launch.read_billing_result(cap,digest,interruption_required=True)
        with self.assertRaises(model.Stop):launch.read_billing_result(cap)
        model.reserve(marker,value)
        with self.assertRaises(model.Stop):launch.read_billing_result(cap,'0'*64,interruption_required=True)
        self.assertNotIn('SECRET_CANARY',''.join(p.read_text() for p in self.root.iterdir()))

    def test_billing_readback_rejects_unknown_private_and_wrong_type_fields(self):
        launch.run_project_diagnostic(self.cap(),self.io())
        path=self.root/'result.json';saved=path.read_bytes();value=json.loads(saved);cap=self.cap('closeout')
        for key,bad in [('processAbsenceVerified',1),('processCleanupVerified','true'),
            ('cliReservations',True),('unexpected','SECRET_CANARY'),('status','FOREIGN'),
            ('billingDiagnostic',{'accountMatched':True,'private':'SECRET_CANARY'}),
            ('ownerMatched',False),('projectMatched',False),('failure','INTERRUPTED'),
            ('billingDiagnostic',None),('cliReservations',2)]:
            with self.subTest(key=key):
                path.write_text(json.dumps({**value,key:bad}))
                with self.assertRaises(model.Stop):launch.read_billing_result(cap)
        path.write_bytes(saved)
        self.assertEqual(launch.read_billing_result(cap)['status'],'BILLING_METADATA_OBSERVED')

    def test_completion_is_required_and_bound_to_exact_safe_main_result(self):
        launch.run_project_diagnostic(self.cap(),self.io())
        cap=self.cap('closeout');path=self.root/'completion.json';saved=path.read_bytes();value=json.loads(saved)
        digest=model.digest(json.loads((self.root/'result.json').read_text()))
        self.assertEqual(value,{'operationId':self.e['operationId'],'scopeSha256':cap.scope_hash,
            'resultSha256':digest,'interrupted':False})
        for key,bad in [('operationId','00000000-0000-4000-8000-000000000000'),
            ('scopeSha256','0'*64),('resultSha256','0'*64),('interrupted',1),('private','SECRET_CANARY')]:
            with self.subTest(key=key):
                path.write_text(json.dumps({**value,key:bad}))
                with self.assertRaises(model.Stop):launch.read_billing_result(cap)
        path.unlink()
        with self.assertRaises(model.Stop):launch.read_billing_result(cap)
        with patch.object(launch.NativeIO,'cli',side_effect=AssertionError('no work')), \
             patch.object(launch.os,'killpg',side_effect=AssertionError('no disk PID adoption')):
            closeout=launch.closeout_project_diagnostic(cap)
        self.assertFalse(closeout['processCleanupVerified']);self.assertEqual(closeout['residuals'],['PROCESS_HISTORY_UNKNOWN'])
        self.assertNotIn('SECRET_CANARY',''.join(p.read_text() for p in self.root.iterdir()))

    def test_public_billing_precompletion_readback_signal_persists_veto(self):
        import signal
        path=self.f.fixture.repo/'billing-input.json';model.reserve(path,self.e)
        actual_module=launch.current_module;authority=actual_module('authority')
        actual_run=launch.run_project_diagnostic;actual_read=launch.private_json
        transport=self.io();reads=[];output=io.StringIO()
        def module(name):return authority if name=='authority' else actual_module(name)
        def read(path):
            result=actual_read(path)
            if Path(path)==self.root/'result.json' and not reads:
                self.assertFalse((self.root/'completion.json').exists())
                reads.append(True);os.kill(os.getpid(),signal.SIGTERM)
            return result
        previous=signal.getsignal(signal.SIGTERM)
        with patch.object(authority,'committed',side_effect=self.f.fixture.read_commit), \
             patch.object(launch,'current_module',side_effect=module), \
             patch.object(launch,'run_project_diagnostic',side_effect=lambda cap:actual_run(cap,transport)), \
             patch.object(launch,'private_json',side_effect=read),contextlib.redirect_stdout(output):
            code=launch.billing_diagnostic_main(['--diagnose-billing',str(path)])
        self.assertEqual(code,2);self.assertNotIn('BILLING_METADATA_OBSERVED',output.getvalue())
        self.assertEqual(reads,[True])
        self.assertEqual(len(transport.calls),3);self.assertTrue((self.root/'interruption.json').exists())
        self.assertTrue(json.loads((self.root/'completion.json').read_text())['interrupted'])
        self.assertEqual(launch.read_billing_result(self.cap('closeout'))['failure'],'INTERRUPTED')
        self.assertIs(signal.getsignal(signal.SIGTERM),previous)

    def test_duplicate_concurrent_billing_start_never_repeats_commands(self):
        import threading,concurrent.futures
        first=self.cap();second=self.cap();started=threading.Event();release=threading.Event()
        transport=self.io();original=transport.cli
        def cli(d,deadline):started.set();release.wait(5);return original(d,deadline)
        transport.cli=cli
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            pending=pool.submit(launch.run_project_diagnostic,first,transport);self.assertTrue(started.wait(5))
            try:
                with self.assertRaises(FileExistsError):launch.run_project_diagnostic(second,self.io())
                with self.assertRaises(BlockingIOError):launch.closeout_project_diagnostic(self.cap('closeout'))
            finally:release.set()
            self.assertEqual(pending.result()['status'],'BILLING_METADATA_OBSERVED')
        self.assertEqual([d['id'] for d in transport.calls],['owner','project','billing_project'])

    def test_nonbilling_result_and_immediate_signal_semantics_are_unchanged(self):
        import signal
        transport=self.f.io()
        def interrupted(d,deadline):os.kill(os.getpid(),signal.SIGTERM)
        transport.cli=interrupted
        result=launch.run_project_diagnostic(self.f.cap(),transport)
        self.assertEqual(result['status'],'OWNER_PROJECT_UNQUALIFIED');self.assertEqual(result['failure'],'INTERRUPTED')
        self.assertNotIn('processAbsenceVerified',result)
        self.assertFalse((self.f.root/'interruption.json').exists())

    def test_classifier_exact_forms_unknown_and_private_canaries(self):
        prefix=b'ERROR: (gcloud.billing.projects.describe) HTTPError '
        for code,category in [(b'401','BILLING_UNAUTHENTICATED'),(b'403','BILLING_PERMISSION_DENIED'),(b'408','BILLING_TRANSPORT_TIMEOUT'),(b'503','BILLING_SERVICE_UNAVAILABLE'),(b'504','BILLING_TRANSPORT_TIMEOUT')]:
            self.assertEqual(launch.billing_error_category(prefix+code+b': SECRET_CANARY\n'),category)
        for raw in [b'permission denied SECRET_CANARY',prefix+b'403\n'+prefix+b'503',prefix+b'403: HTTPError 503',prefix+b'403:\xff',b'ERROR: (other) HTTPError 403',b'x'*(launch.MAX_OUTPUT+1)]:
            self.assertEqual(launch.billing_error_category(raw),'BILLING_ERROR_UNKNOWN')
    def test_actual_owned_child_dual_stream_limit_timeout_and_cleanup(self):
        import subprocess,time,sys,uuid
        original=subprocess.Popen;descriptor=next(d for d in launch.cli_contract() if d['id']=='billing_project')
        cases=[("import sys;sys.stdout.write('x'*1000);sys.stderr.write('ERROR: (gcloud.billing.projects.describe) HTTPError 503: SECRET_CANARY');sys.exit(1)",'BILLING_SERVICE_UNAVAILABLE'),
               ("import sys;sys.stdout.write('x'*40000);sys.stderr.write('x'*40000)",'PROCESS_OUTPUT_LIMIT'),
               ("import time;time.sleep(10)",'PROCESS_TIMEOUT'),
               ("print('{}')",None)]
        for script,expected in cases:
            io=launch.NativeIO(time.time,str(uuid.uuid4()))
            def spawn(argv,**kwargs):
                self.assertEqual(tuple(argv),descriptor['argv'])
                return original([sys.executable,'-c',script],**kwargs)
            with patch.object(launch.subprocess,'Popen',side_effect=spawn):
                if expected:
                    with self.assertRaisesRegex(model.Stop,expected):io._owned_run(descriptor['argv'],os.environ.copy(),time.time()+3,billing_diagnostic=True)
                else:self.assertEqual(io._owned_run(descriptor['argv'],os.environ.copy(),time.time()+3,billing_diagnostic=True).strip(),b'{}')
            self.assertEqual(io.children,set())
        io=launch.NativeIO(time.time,str(uuid.uuid4()))
        with self.assertRaisesRegex(model.Stop,'DIAGNOSTIC_COMMAND'):io._owned_run(['/bin/false'],{},time.time()+3,billing_diagnostic=True)


class ProjectPermissionTests(unittest.TestCase):
    def setUp(self):
        import uuid,shutil
        self.base=ProjectDiagnosticTests();self.base.setUp();self.addCleanup(self.base.doCleanups)
        self.fixture=self.base.fixture;self.now=self.base.now;self.number=self.base.number
        self.e=copy.deepcopy(self.base.e);self.e['operationId']=str(uuid.uuid4());self.e['limits']={'cli':3,'https':1,'cache':1,'sql':0};self.bind()
        self.root=Path('/private/tmp/p08-project-permissions-'+self.e['operationId']);self.addCleanup(lambda:shutil.rmtree(self.root,ignore_errors=True))
    def bind(self):
        f=self.fixture;self.e.pop('decision',None);name='APP013_P08_PROJECT_PERMISSION_DIAGNOSTIC_OPERATION_20261109.json'
        raw=json.dumps({'owner':'Debynyhan Banks','decision':'APPROVE_EXACT_P08_PROJECT_PERMISSION_DIAGNOSTIC','externalReadAuthorized':True,'scopeSha256':model.digest(self.e)}).encode()
        (f.repo/name).write_bytes(raw);f.git('add',name);f.git('-c','core.hooksPath=/dev/null','commit','--allow-empty','-qm','permission approval')
        self.e['decision']={'commit':f.git('rev-parse','HEAD'),'path':name,'sha256':model.digest(raw)}
    def cap(self,mode='diagnose'):return launch.ProjectPermissionCapability(self.e,lambda:self.now,mode,self.fixture.read_commit)
    def io(self,body=None,status=200,token='SYNTHETIC_BEARER_NEVER_PERSIST',cache=None):
        io=self.base.io();original=io.cli;io.extra=[]
        def cli(d,deadline):
            if d['id']=='token':io.calls.append(d);return {'accessToken':token}
            return original(d,deadline)
        def cached(expiry):
            io.extra.append('cache')
            if isinstance(cache,Exception):raise cache
            return token if cache is None else cache
        def https(d,bearer,deadline):
            io.extra.append('https');self.assertEqual(d['id'],'project_permissions');self.assertEqual(bearer,token)
            return {'status':status,'body':{'permissions':list(launch.CURRENT_PROJECT_PERMISSIONS)} if body is None else body}
        io.cli=cli;io.cached_token=cached;io.https=https;return io
    def test_complete_and_subsets_use_exact_request_list_without_candidate(self):
        import shutil
        required=list(launch.CURRENT_PROJECT_PERMISSIONS)
        for present in [required,required[:-1],[]]:
            shutil.rmtree(self.root,ignore_errors=True);io=self.io({'permissions':present});r=launch.run_project_diagnostic(self.cap(),io)
            self.assertEqual(r['status'],'PROJECT_PERMISSIONS_OBSERVED' if present==required else 'PROJECT_PERMISSIONS_UNQUALIFIED')
            self.assertEqual(r['permissionDiagnostic']['missingPermissions'],[p for p in required if p not in present])
            self.assertEqual(io.extra,['cache','https']);self.assertEqual([d['id'] for d in io.calls],['owner','project','token'])
            self.assertEqual((r['cliReservations'],r['cacheReservations'],r['httpsReservations']),(3,1,1))
            self.assertIsNone(r['candidate']);self.assertTrue(io.closed);self.assertFalse(r['executionReady'])
            text=''.join(p.read_text() for p in self.root.iterdir());self.assertNotIn('SYNTHETIC_BEARER_NEVER_PERSIST',text);self.assertNotIn(self.number,text)
            self.assertEqual(launch.closeout_project_diagnostic(self.cap('closeout'))['residuals'],[])
    def test_invalid_responses_do_not_invent_missing_permissions(self):
        import shutil
        cases=[({},200),({'permissions':None},200),({'permissions':'SECRET_CANARY'},200),({'permissions':[3]},200),
            ({'permissions':['SECRET_CANARY']},200),({'permissions':[launch.CURRENT_PROJECT_PERMISSIONS[0]]*2},200),
            ({'permissions':[],'extra':'SECRET_CANARY'},200),({'error':'SECRET_CANARY'},403),(b'\xff',200),(b'{bad SECRET_CANARY',200)]
        for body,status in cases:
            shutil.rmtree(self.root,ignore_errors=True);io=self.io(body,status);r=launch.run_project_diagnostic(self.cap(),io)
            self.assertEqual(r['status'],'PROJECT_PERMISSIONS_UNQUALIFIED');self.assertIsNone(r['permissionDiagnostic']['missingPermissions'])
            self.assertNotIn('SECRET_CANARY',''.join(p.read_text() for p in self.root.iterdir()));self.assertTrue(io.closed)
    def test_token_mismatch_or_cache_failure_prevents_https(self):
        import shutil
        for cache in ['OTHER_SYNTHETIC_TOKEN',model.Stop('CACHED_TOKEN_EXPIRED'),model.Stop('SECRET_CANARY')]:
            shutil.rmtree(self.root,ignore_errors=True);io=self.io(cache=cache);r=launch.run_project_diagnostic(self.cap(),io)
            self.assertEqual(r['status'],'PROJECT_PERMISSIONS_UNQUALIFIED');self.assertEqual(io.extra,['cache']);self.assertEqual(r['httpsReservations'],0)
            self.assertIsNone(r['permissionDiagnostic']);self.assertTrue(io.closed)
            self.assertNotIn('SECRET_CANARY',''.join(p.read_text() for p in self.root.iterdir()))
    def test_d1_approval_cannot_authorize_permission_entry_or_reverse(self):
        with self.assertRaises(model.Stop):launch.ProjectPermissionCapability(self.base.e,lambda:self.now,read_commit=self.fixture.read_commit)
        with self.assertRaises(model.Stop):launch.ProjectDiagnosticCapability(self.e,lambda:self.now,read_commit=self.fixture.read_commit)
        saved=copy.deepcopy(self.e);self.e['limits']['https']=2
        with self.assertRaises(model.Stop):self.cap()
        self.e=saved;self.e['decision']['sha256']='0'*64
        with self.assertRaises(model.Stop):self.cap()
        self.assertFalse(self.root.exists())
    def test_actual_subprocess_cache_sqlite_and_http_boundary(self):
        self._actual_boundary()
    def _actual_boundary(self,cache_change=None,response_bytes=None,http_status=200):
        cache=CacheBindingTests();cache.setUp();self.addCleanup(cache.doCleanups)
        if cache_change:cache_change(cache)
        original_module=launch.current_module;acl=original_module('acl');actual=launch.NativeIO._owned_run;captured=[];cached_calls=[]
        real_cache=acl.read_cached_token
        def read(root,expiry):cached_calls.append((root,expiry));return real_cache(root,expiry)
        acl.read_cached_token=read
        def owned(io,argv,env,deadline):
            if 'print-access-token' in argv:value='SYNTHETIC_BEARER_NEVER_PERSIST'
            elif 'projects' in argv:value=json.dumps({'projectId':model.PROJECT,'projectNumber':self.number,'lifecycleState':'ACTIVE'})
            else:value=json.dumps([{'account':model.OWNER,'status':'ACTIVE'}])
            return actual(io,[launch.sys.executable,'-c','import sys;sys.stdout.write(sys.argv[1])',value],env,deadline)
        class Response:
            status=http_status;closed=False
            def read(self,n):return (json.dumps({'permissions':list(launch.CURRENT_PROJECT_PERMISSIONS)}).encode() if response_bytes is None else response_bytes)[:n]
            def close(self):self.closed=True
        response=Response()
        def opened(request,timeout):
            captured.append(request)
            self.assertEqual(request.get_method(),'POST');self.assertIn('/projects/'+self.number+':testIamPermissions',request.full_url)
            # Independent documented IAM contract: API Keys operations.get uses
            # serviceusage.operations.get, not an apikeys.operations permission.
            self.assertEqual(json.loads(request.data),{'permissions':[
                'resourcemanager.projects.get','resourcemanager.projects.getIamPolicy',
                'resourcemanager.projects.setIamPolicy','firebaseauth.users.get','firebaseauth.users.update',
                'apikeys.keys.create','apikeys.keys.get','apikeys.keys.getKeyString','apikeys.keys.delete',
                'serviceusage.services.get','serviceusage.services.enable','serviceusage.services.use',
                'serviceusage.operations.get','run.operations.get']})
            self.assertEqual(request.get_header('Authorization'),'Bearer SYNTHETIC_BEARER_NEVER_PERSIST')
            return response
        with patch.object(launch,'CONFIG_ROOT',cache.root),patch.object(launch,'current_module',side_effect=lambda n:acl if n=='acl' else original_module(n)),patch.object(launch.NativeIO,'_owned_run',owned),patch('urllib.request.build_opener') as opener:
            opener.return_value.open.side_effect=opened
            result=launch.run_project_diagnostic(self.cap())
        self.assertEqual(len(cached_calls),1);self.assertEqual(cached_calls[0][1],model.timestamp(self.e['window']['closeoutEnd']))
        self.assertTrue(result['processCleanupVerified']);self.assertNotIn('SYNTHETIC_BEARER_NEVER_PERSIST',''.join(p.read_text() for p in self.root.iterdir()))
        if cache_change:self.assertEqual(captured,[]);self.assertEqual(result['httpsReservations'],0)
        elif response_bytes is None:self.assertEqual(result['status'],'PROJECT_PERMISSIONS_OBSERVED');self.assertEqual(len(captured),1);self.assertTrue(response.closed)
        else:self.assertEqual(result['status'],'PROJECT_PERMISSIONS_UNQUALIFIED');self.assertEqual(len(captured),1);self.assertTrue(response.closed)
        return result
    def test_actual_expired_cache_prevents_http(self):
        def expire(cache):
            import sqlite3
            with sqlite3.connect(cache.db) as c:c.execute("UPDATE access_tokens SET token_expiry='2000-01-01 00:00:00'")
            c.close()
        r=self._actual_boundary(cache_change=expire);self.assertEqual(r['failure'],'CACHED_TOKEN_EXPIRED')
    def test_actual_cache_journal_prevents_http(self):
        r=self._actual_boundary(cache_change=lambda c:Path(str(c.db)+'-wal').write_bytes(b'fake'))
        self.assertEqual(r['failure'],'CACHE_UNCONFIRMED')
    def test_actual_oversize_response_no_retry_or_payload(self):
        r=self._actual_boundary(response_bytes=b'SECRET_CANARY'+b'x'*launch.MAX_OUTPUT)
        self.assertEqual(r['failure'],'HTTPS_OUTPUT_OVERSIZE');self.assertIsNone(r['permissionDiagnostic']['httpStatus'])
        self.assertNotIn('SECRET_CANARY',''.join(p.read_text() for p in self.root.iterdir()))
    def test_config_or_deadline_change_after_cache_prevents_http(self):
        import shutil
        for drift in ['clock','config']:
            shutil.rmtree(self.root,ignore_errors=True);io=self.io();original=io.cached_token
            def cached(expiry):
                value=original(expiry)
                if drift=='clock':self.now+=61
                else:launch.CONFIG_ROOT.joinpath('configurations/config_default').write_text('[core]\nproject = foreign\n')
                return value
            io.cached_token=cached;r=launch.run_project_diagnostic(self.cap(),io)
            self.assertEqual(r['httpsReservations'],0);self.assertTrue(io.closed);self.assertIsNone(r['candidate']);self.now=self.base.now
    def test_write_failure_and_duplicate_cache_reservation_refuse(self):
        io=self.io();original=model.reserve
        def fail(path,value):
            if path.name=='permission-result.json':raise OSError('SECRET_CANARY')
            return original(path,value)
        with patch.object(model,'reserve',side_effect=fail):r=launch.run_project_diagnostic(self.cap(),io)
        self.assertEqual(r['failure'],'DIAGNOSTIC_WRITE_UNCONFIRMED');self.assertTrue(io.closed)
        self.assertNotIn('SECRET_CANARY',''.join(p.read_text() for p in self.root.iterdir()))
        # A consumed root cannot restart work or create another credential/HTTP reservation.
        with self.assertRaises(model.Stop):self.cap()
        cap=self.cap('closeout')
        with self.assertRaises(model.Stop):cap.extra('cache')
    def test_transport_rejects_sql_other_http_and_pre_token_http(self):
        cap=self.cap();io=launch.ProjectPermissionIO(cap)
        with self.assertRaises(model.Stop):io.sql({},'x',self.now+10)
        for d in launch.current_https_contract(self.number,'signmons-p08-'+'0'*32):
            with self.assertRaises(model.Stop):io.https(d,'SYNTHETIC_BEARER_NEVER_PERSIST',self.now+10)
        self.assertFalse(self.root.exists())
    def test_actual_public_crash_after_cache_reservation_then_fresh_closeout(self):
        f=self.fixture;path=f.repo/'permission-input.json';model.reserve(path,self.e)
        code='\n'.join([
            'import sys,os,json,signal;from pathlib import Path',
            'sys.path.insert(0,sys.argv[1]);import qualification_launch as q',
            "original=q.current_module;a=original('authority');read=a.committed",
            f'a.committed=lambda repo,commit,path:read(Path({str(f.repo)!r}),commit,path)',
            "q.current_module=lambda name:a if name=='authority' else original(name)",
            f'q.CONFIG_ROOT=Path({str(f.repo/"synthetic-config")!r})',f'q.PROJECT_NUMBER_SHA256=q.model.digest({self.number!r})',
            'def owned(self,argv,env,deadline):',
            " if 'print-access-token' in argv:return b'SYNTHETIC_BEARER_NEVER_PERSIST'",
            f" return json.dumps({{'projectId':q.model.PROJECT,'projectNumber':{self.number!r},'lifecycleState':'ACTIVE'}} if 'projects' in argv else [{{'account':q.model.OWNER,'status':'ACTIVE'}}]).encode()",
            'q.NativeIO._owned_run=owned',
            'def crash(self,expiry):self.cap.extra("cache");os.kill(os.getpid(),signal.SIGKILL)',
            'q.ProjectPermissionIO.cached_token=crash',
            'raise SystemExit(q.project_permission_main(sys.argv[2:]))'])
        p=subprocess.run([launch.sys.executable,'-I','-B','-c',code,str(model.ROOT),'--diagnose-project-permissions',str(path)],capture_output=True,timeout=15)
        self.assertEqual(p.returncode,-9,p.stderr.decode());self.assertTrue((self.root/'cache-attempt.json').exists());self.assertFalse((self.root/'permission-attempt.json').exists())
        p=subprocess.run([launch.sys.executable,'-I','-B','-c',code,str(model.ROOT),'--closeout-project-permissions',str(self.root)],capture_output=True,timeout=15)
        self.assertEqual(p.returncode,2,p.stderr.decode());r=json.loads((self.root/'closeout.json').read_text())
        self.assertEqual(r['residuals'],['PROCESS_HISTORY_UNKNOWN']);self.assertIsNone(r['candidate']);self.assertFalse((self.root/'permission-result.json').exists())

class RoleDiagnosticTests(unittest.TestCase):
    provenance=False
    temp_impact=False
    def setUp(self):
        import uuid,shutil
        self.fixture=ExternalBindingTests();self.fixture.setUp();self.addCleanup(self.fixture.doCleanups)
        f=self.fixture;self.now=f.case.now
        iso=lambda n:dt.datetime.fromtimestamp(self.now+n,dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        self.e={'version':3 if self.temp_impact else 2 if self.provenance else 1,'execution':'EXTERNAL_READ_ONLY','operationId':str(uuid.uuid4()),
            'database':{'host':launch._operator_module().DB_HOST,'port':5432,'database':'neondb','user':'neondb_owner'},
            'role':'p07_payment_runtime','sourceCommit':f.e['sourceCommit'],'manifestSha256':launch.source_manifest_sha256(),
            'runtimeFiles':{p:model.digest(Path(p).read_bytes()) for p in launch.role_runtime_files()},
            'queryHashes':{d['id']:model.digest(d) for d in (launch.temp_impact_contract() if self.temp_impact else launch.role_provenance_contract() if self.provenance else launch.current_sql_contract()[2],launch.sql_contract()[1])},
            'window':{k:iso(v) for k,v in dict(start=-1,cutoff=30,readEnd=60,closeoutEnd=180).items()},
            'limits':{'sql':3,'cli':0,'https':0,'cache':0}}
        self.bind();self.root=Path(('/private/tmp/p08-temp-impact-' if self.temp_impact else '/private/tmp/p08-role-provenance-' if self.provenance else '/private/tmp/p08-database-role-')+self.e['operationId']);self.addCleanup(lambda:shutil.rmtree(self.root,ignore_errors=True))
        self.raw=f.case.io.sql(launch.current_sql_contract()[2],'SYNTHETIC',self.now+60)
        self.calls=[];self.clients=[];self.override={}
    def bind(self):
        f=self.fixture;self.e.pop('decision',None);kind='TEMP_IMPACT' if self.temp_impact else 'PROVENANCE' if self.provenance else 'DIAGNOSTIC';path='APP013_P08_DATABASE_ROLE_'+kind+'_OPERATION_20261109.json'
        raw=json.dumps({'owner':'Debynyhan Banks','decision':'APPROVE_EXACT_P08_DATABASE_ROLE_'+kind,'externalReadAuthorized':True,'scopeSha256':model.digest(self.e)}).encode()
        (f.repo/path).write_bytes(raw);f.git('add',path);f.git('-c','core.hooksPath=/dev/null','commit','--allow-empty','-qm','synthetic role approval')
        self.e['decision']={'commit':f.git('rev-parse','HEAD'),'path':path,'sha256':model.digest(raw)}
    def cap(self,mode='diagnose'):
        return launch.RoleDiagnosticCapability(self.e,lambda:self.now,mode,self.fixture.read_commit)
    def io(self,cap,independent=False):
        case=self
        class IO(launch.RoleDiagnosticIO):
            proof=True
            def _owned_run(obj,argv,env,deadline):
                slot='independent' if obj.cleanup_only else 'role' if argv[-1]==cap.query['sql'] else 'normal'
                case.calls.append(slot)
                case.assertEqual(argv[0],launch._operator_module().PSQL)
                case.assertEqual(env['PGSSLMODE'],'verify-full');case.assertEqual(env['PGSSLROOTCERT'],launch.ROLE_DIAGNOSTIC_CA)
                case.assertFalse(any(k.startswith('CLOUDSDK_') for k in env))
                value=case.override.get(slot,case.raw if slot=='role' else {'sessionsAbsent':True})
                if isinstance(value,BaseException):raise value
                if callable(value):return value()
                return value if isinstance(value,bytes) else json.dumps(value).encode()
            def independent(obj):return case.io(cap,True)
        obj=IO(cap,independent);self.clients.append(obj);return obj
    def run_case(self):
        cap=self.cap()
        with patch.object(launch,'hidden_password',return_value='PRIVATE_PASSWORD_CANARY'):
            r=launch.run_role_diagnostic(cap,self.io(cap))
        self.assertIsNone(r['candidate']);self.assertFalse(r['executionReady'] or r['liveObserved'])
        self.assertTrue(all(c.closed for c in self.clients));self.assertLessEqual(len(self.calls),3)
        text=''.join(p.read_text() for p in self.root.glob('*.json'))
        self.assertNotIn('PRIVATE_PASSWORD_CANARY',text);self.assertNotIn('PRIVATE_EXCEPTION_CANARY',text)
        return r
    def test_positive_three_sql_no_google_and_public_closeout_no_replay(self):
        with patch.object(launch,'config_snapshot',create=True,side_effect=AssertionError('config forbidden')),patch.object(launch.NativeIO,'cli',side_effect=AssertionError('SDK forbidden')),patch.object(launch.NativeIO,'https',side_effect=AssertionError('HTTPS forbidden')):
            r=self.run_case()
        self.assertEqual(r['status'],'DATABASE_ROLE_DIAGNOSED');self.assertEqual(self.calls,['role','normal','independent'])
        self.assertEqual(set(r['observation']['checks'].values()),{'PASS'});self.assertIsNone(r['observation']['failure'])
        with patch.object(launch,'hidden_password',side_effect=AssertionError('no prompt')):
            self.assertTrue(launch.closeout_role_diagnostic(self.cap('closeout'))['verified'])
            with self.assertRaises(model.Stop):launch.closeout_role_diagnostic(self.cap('closeout'))
        with self.assertRaises(model.Stop):self.cap()
    def test_every_condition_mixed_null_wrong_type_and_identity(self):
        rows=[('count',0,'roleExistsExactlyOne'),('login',True,'loginDisabled'),('limit',1,'connectionLimitZero'),
              ('expiryFinite',False,'expiryFinite'),('expired',False,'expiryPast'),('unsafe',True,'noUnsafeAttributes'),
              ('memberships',1,'noMemberships'),('owned',1,'noOwnedObjects'),('sessions',1,'noSessions'),
              ('schemaCreate',True,'noSchemaCreate'),('databaseTemp',True,'noDatabaseTemp'),('acl',[],'aclExact')]
        for field,value,name in rows:
            with self.subTest(field=field):
                raw={**self.raw,field:value};r=launch.role_diagnostic_observation(raw)
                self.assertEqual(r['checks'][name],'FAIL');self.assertIsNotNone(r['failure'])
                if field!='count':
                    for bad in (None,'PRIVATE_EXCEPTION_CANARY'):
                        r=launch.role_diagnostic_observation({**self.raw,field:bad});self.assertEqual(r['checks'][name],'UNKNOWN')
                    raw=copy.deepcopy(self.raw);del raw[field];self.assertEqual(launch.role_diagnostic_observation(raw)['checks'][name],'UNKNOWN')
        r=launch.role_diagnostic_observation({**self.raw,'login':True,'databaseTemp':True,'sessions':None})
        self.assertEqual([r['checks'][k] for k in ('loginDisabled','noDatabaseTemp','noSessions')],['FAIL','FAIL','UNKNOWN'])
        for field in ('database','user','role'):
            r=launch.role_diagnostic_observation({**self.raw,field:'foreign'})
            self.assertEqual(r['failure'],'ROLE_IDENTITY_UNKNOWN');self.assertEqual(set(r['checks'].values()),{'UNKNOWN'})
        self.assertEqual(launch.role_diagnostic_observation({**self.raw,'limit':False})['checks']['connectionLimitZero'],'UNKNOWN')
        for kind in ('missing','extra','grant_option','malformed'):
            rows=copy.deepcopy(self.raw['acl'])
            if kind=='missing':rows.pop()
            elif kind=='extra':rows.append({'kind':'relation','object':'public.foreign','column':'','privilege_type':'SELECT','is_grantable':False})
            elif kind=='grant_option':rows[0]['is_grantable']=True
            else:rows[0]['is_grantable']=1
            r=launch.role_diagnostic_observation({**self.raw,'acl':rows})
            self.assertEqual(r['checks']['aclExact'],'UNKNOWN' if kind=='malformed' else 'FAIL')
    def test_role_failure_retains_all_checks_and_cleanup(self):
        self.raw.update(databaseTemp=True,login=True)
        r=self.run_case();self.assertEqual(r['observation']['failure'],'ROLE_NOT_READY')
        self.assertEqual(r['observation']['checks']['noDatabaseTemp'],'FAIL');self.assertEqual(r['observation']['checks']['loginDisabled'],'FAIL')
        self.assertEqual(r['residuals'],[])
    def test_duplicate_bytes_rejected_by_actual_native_sql_boundary(self):
        self.override['role']=b'{"role":"private","role":"p07_payment_runtime"}'
        r=self.run_case();self.assertEqual(r['failure'],'DUPLICATE_FIELD');self.assertIsNone(r['observation'])
        self.assertEqual(self.calls,['role','normal','independent'])
    def test_transport_unexpected_timeout_oversize_and_cleanup_failures(self):
        import shutil
        for error in (RuntimeError('PRIVATE_EXCEPTION_CANARY'),model.Stop('PROCESS_TIMEOUT'),model.Stop('OUTPUT_OVERSIZE')):
            shutil.rmtree(self.root,ignore_errors=True);self.calls=[];self.clients=[];self.override={'role':error}
            r=self.run_case();self.assertEqual(r['failureStage'],'database');self.assertIsNone(r['observation']);self.assertEqual(r['residuals'],[])
        shutil.rmtree(self.root);self.override={'normal':{'sessionsAbsent':False}};self.calls=[];self.clients=[]
        r=self.run_case();self.assertIn('NORMAL_CLOSEOUT_UNCONFIRMED',r['residuals'])
        with patch.object(launch,'hidden_password',side_effect=AssertionError('no repeat')):
            r=launch.closeout_role_diagnostic(self.cap('closeout'));self.assertFalse(r['verified'])
    def test_pins_authority_window_and_runtime_refuse_before_prompt(self):
        original=copy.deepcopy(self.e)
        for change in (lambda e:e['database'].update(user='foreign'),lambda e:e['limits'].update(sql=4),
                       lambda e:e['queryHashes'].update(retired_role='0'*64),lambda e:e.update(manifestSha256='0'*64),
                       lambda e:e['runtimeFiles'].update({launch.ROLE_DIAGNOSTIC_CA:'0'*64})):
            self.e=copy.deepcopy(original);change(self.e);self.bind()
            with self.assertRaises(Exception):self.cap()
        self.e=original;self.e['decision']['sha256']='0'*64
        with self.assertRaises(Exception):self.cap()
        self.e=copy.deepcopy(original);self.bind();self.now+=31
        with self.assertRaisesRegex(model.Stop,'DIAGNOSTIC_START_WINDOW'):self.cap()
    def test_public_closeout_only_unused_independent_and_history_unknown(self):
        cap=self.cap();cap.root.mkdir(mode=0o700);(cap.root/'entry.lock').touch(mode=0o600)
        model.reserve(cap.root/'envelope.json',cap.e);model.reserve(cap.root/'attempt.json',{'operationId':cap.e['operationId'],'scopeSha256':cap.scope_hash})
        cap.gate('role')
        cleanup=self.cap('closeout')
        with patch.object(launch,'hidden_password',return_value='PRIVATE_PASSWORD_CANARY'):
            r=launch.closeout_role_diagnostic(cleanup,self.io(cleanup,True))
        self.assertEqual(self.calls,['independent']);self.assertEqual(r['residuals'],['PROCESS_HISTORY_UNKNOWN']);self.assertFalse(r['verified'])
        with self.assertRaises(Exception):cleanup.gate('role')
    def test_reservations_concurrency_and_environment(self):
        import fcntl
        cap=self.cap();cap.root.mkdir(mode=0o700);(cap.root/'entry.lock').touch(mode=0o600)
        model.reserve(cap.root/'envelope.json',cap.e);model.reserve(cap.root/'attempt.json',{'operationId':cap.e['operationId'],'scopeSha256':cap.scope_hash})
        cap.gate('role')
        with self.assertRaises(FileExistsError):cap.gate('role')
        fd=os.open(cap.root/'entry.lock',os.O_WRONLY);fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        try:
            with self.assertRaises(BlockingIOError):launch.closeout_role_diagnostic(self.cap('closeout'))
        finally:os.close(fd)
        with patch.dict(os.environ,{'PGHOST':'foreign'}),self.assertRaisesRegex(model.Stop,'CREDENTIAL_OVERRIDE'):cap.prepare()
        with self.assertRaises(model.Stop):self.io(cap).cli({},self.now+10)
        with self.assertRaises(model.Stop):self.io(cap).https({},'secret',self.now+10)
    def test_result_write_failure_keeps_cleanup_and_no_replay(self):
        cap=self.cap();original=model.reserve
        def reserve(path,value):
            if path.name=='result.json':raise OSError('PRIVATE_EXCEPTION_CANARY')
            return original(path,value)
        with patch.object(launch,'hidden_password',return_value='synthetic'),patch.object(model,'reserve',side_effect=reserve),self.assertRaises(OSError):
            launch.run_role_diagnostic(cap,self.io(cap))
        self.assertEqual(self.calls,['role','normal','independent']);self.assertTrue(all(c.closed for c in self.clients))
        with patch.object(launch,'hidden_password',side_effect=AssertionError('no repeat')):
            self.assertFalse(launch.closeout_role_diagnostic(self.cap('closeout'))['verified'])
    def test_sigterm_runs_cleanup(self):
        import signal
        self.override['role']=lambda:os.kill(os.getpid(),signal.SIGTERM)
        r=self.run_case();self.assertEqual(r['failure'],'INTERRUPTED');self.assertEqual(self.calls,['role','normal','independent'])
    def test_actual_owned_timeout_and_oversize_close_children(self):
        import shutil,time
        for code,expected in [('import time;time.sleep(5)','PROCESS_TIMEOUT'),('print("PRIVATE_EXCEPTION_CANARY"*10000)','PROCESS_OUTPUT_LIMIT')]:
            shutil.rmtree(self.root,ignore_errors=True);cap=self.cap();cap.clock=time.time
            actual=launch.NativeIO._owned_run;calls=[];clients=[]
            def owned(obj,argv,env,deadline):
                clients.append(obj);calls.append(argv[-1])
                script=code if argv[-1]==cap.query['sql'] else 'print(\'{"sessionsAbsent":true}\')'
                return actual(obj,[launch.sys.executable,'-c',script],env,obj.clock()+2.4)
            with patch.object(launch.RoleDiagnosticIO,'_owned_run',owned),patch.object(launch,'recovery_password',return_value='synthetic'):
                r=launch.run_role_diagnostic(cap)
            self.assertEqual(r['failure'],expected);self.assertEqual(len(calls),3);self.assertEqual(r['residuals'],[])
            self.assertTrue(all(c.closed and not c.children for c in clients))
            self.assertNotIn('PRIVATE_EXCEPTION_CANARY',''.join(p.read_text() for p in self.root.glob('*.json')))
    def test_changed_clock_source_and_foreign_inventory_block_dispatch(self):
        cap=self.cap();cap.root.mkdir(mode=0o700);(cap.root/'entry.lock').touch(mode=0o600)
        model.reserve(cap.root/'envelope.json',cap.e);model.reserve(cap.root/'attempt.json',{'operationId':cap.e['operationId'],'scopeSha256':cap.scope_hash})
        self.now-=5
        with self.assertRaisesRegex(model.Stop,'CLOCK_ROLLBACK'):cap.gate('role')
        self.now+=5
        with patch.object(launch,'source_manifest_sha256',return_value='0'*64),self.assertRaisesRegex(model.Stop,'ROLE_SOURCE_DRIFT'):cap.gate('role')
        (cap.root/'foreign').write_text('synthetic')
        with self.assertRaises(model.Stop):cap.gate('role')
        self.assertFalse((cap.root/'sql-role.json').exists())
    def test_concurrent_live_method_refuses_second_entry_and_closeout(self):
        import threading,concurrent.futures
        a=self.cap();b=self.cap();ready=threading.Event();release=threading.Event()
        def hold():ready.set();release.wait(5);return json.dumps(self.raw).encode()
        self.override['role']=hold
        with patch.object(launch,'recovery_password',return_value='synthetic'),concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            work=pool.submit(launch.run_role_diagnostic,a,self.io(a));self.assertTrue(ready.wait(5))
            try:
                with self.assertRaises(FileExistsError):launch.run_role_diagnostic(b,self.io(b))
                with self.assertRaises(BlockingIOError):launch.closeout_role_diagnostic(self.cap('closeout'))
            finally:release.set()
            self.assertEqual(work.result()['residuals'],[])

class RoleProvenanceTests(RoleDiagnosticTests):
    provenance=True
    test_every_condition_mixed_null_wrong_type_and_identity=None
    test_role_failure_retains_all_checks_and_cleanup=None

    def setUp(self):
        super().setUp()
        self.raw={'role':'p07_payment_runtime','database':'neondb','user':'neondb_owner',
            'serverVersion':160001,'roleCount':1,'superuser':False,'databaseOwner':'neondb_owner',
            'aclDefault':False,'effectiveTemp':True,'memberships':[
                {'member':'consumer','role':'p07_payment_runtime','grantor':'neondb_owner','admin':False,'inherit':False,'set':True},
                {'member':'p07_payment_runtime','role':'ancestor','grantor':'neondb_owner','admin':False,'inherit':True,'set':False}],
            'tempGrants':[{'public':False,'grantee':'ancestor','grantor':'neondb_owner','grantable':False,'usable':True}]}

    def test_positive_three_sql_no_google_and_public_closeout_no_replay(self):
        with patch.object(launch.NativeIO,'cli',side_effect=AssertionError('SDK forbidden')),patch.object(launch.NativeIO,'https',side_effect=AssertionError('HTTPS forbidden')):
            r=self.run_case()
        self.assertEqual(r['status'],'DATABASE_ROLE_PROVENANCE_DIAGNOSED');self.assertEqual(self.calls,['role','normal','independent'])
        v=r['observation']['provenance'];self.assertTrue(r['observation']['complete'])
        self.assertEqual([e['direction'] for e in v['memberships']],['INCOMING','OUTGOING'])
        self.assertEqual(v['tempSources'],[{'kind':'INHERITED','role':'ancestor'}])
        with patch.object(launch,'hidden_password',side_effect=AssertionError('no prompt')):
            self.assertTrue(launch.closeout_role_diagnostic(self.cap('closeout'))['verified'])
            with self.assertRaises(model.Stop):launch.closeout_role_diagnostic(self.cap('closeout'))
        with self.assertRaises(model.Stop):self.cap()

    def test_provenance_null_missing_types_cycles_bounds_and_unexplained(self):
        bad=[]
        for field in self.raw:
            v=copy.deepcopy(self.raw);v.pop(field);bad.append(v)
            v=copy.deepcopy(self.raw);v[field]=None;bad.append(v)
        for field,value in [('serverVersion',True),('serverVersion',150009),('serverVersion',190001),('roleCount',True),
            ('roleCount',0),('effectiveTemp',False),('superuser',1),('user','foreign'),('database','foreign'),('role','foreign')]:
            bad.append({**self.raw,field:value})
        for rowtype in ('memberships','tempGrants'):
            for field in self.raw[rowtype][0]:
                v=copy.deepcopy(self.raw);v[rowtype][0].pop(field);bad.append(v)
                if field!='grantee':
                    v=copy.deepcopy(self.raw);v[rowtype][0][field]=None;bad.append(v)
            v=copy.deepcopy(self.raw);v[rowtype]*=65;bad.append(v)
        for name in ('','x'*64,'PRIVATE_EXCEPTION_CANARY\n','\x00'):
            v=copy.deepcopy(self.raw);v['memberships'][0]['member']=name;bad.append(v)
        v=copy.deepcopy(self.raw);v['memberships'][0]['member']='ancestor';bad.append(v) # cycle
        v=copy.deepcopy(self.raw);v['memberships'][1]['inherit']=False;bad.append(v) # unexplained USAGE
        v=copy.deepcopy(self.raw);v['memberships'][0]['role']='unrelated';bad.append(v)
        v=copy.deepcopy(self.raw);v['memberships'].append(v['memberships'][0]);bad.append(v)
        for v in bad:
            r=launch.role_provenance_observation(v)
            self.assertFalse(r['complete'],v);self.assertIsNone(r['provenance']);self.assertEqual(r['failure'],'ROLE_PROVENANCE_UNKNOWN')

    def test_public_direct_absent_superuser_and_noninherited(self):
        for version in (160000,170000,180000):
            self.assertTrue(launch.role_provenance_observation({**self.raw,'serverVersion':version})['complete'])
        for kind in ('PUBLIC','DIRECT','NONE','SUPERUSER','BLOCKED'):
            v=copy.deepcopy(self.raw);v['memberships']=[];g=v['tempGrants'][0]
            if kind=='PUBLIC':g.update(public=True,grantee=None)
            elif kind=='DIRECT':g['grantee']=v['role']
            elif kind=='SUPERUSER':v['superuser']=True;v['tempGrants']=[]
            elif kind=='NONE':v['tempGrants']=[];v['effectiveTemp']=False
            else:g['usable']=False;v['effectiveTemp']=False
            r=launch.role_provenance_observation(v);self.assertTrue(r['complete'],r)
            self.assertEqual([s['kind'] for s in r['provenance']['tempSources']],[] if kind in ('NONE','BLOCKED') else [kind])

    def test_old_authority_and_command_cannot_run_provenance(self):
        good=copy.deepcopy(self.e)
        self.e['version']=1;self.bind()
        with self.assertRaisesRegex(model.Stop,'ROLE_QUERY_PINS'):self.cap()
        self.e=copy.deepcopy(good);self.e['queryHashes']={d['id']:model.digest(d) for d in (launch.current_sql_contract()[2],launch.sql_contract()[1])};self.bind()
        with self.assertRaisesRegex(model.Stop,'ROLE_QUERY_PINS'):self.cap()
        self.e=good;self.bind();cap=self.cap()
        with patch.object(launch,'private_json',return_value=self.e),patch.object(launch,'RoleDiagnosticCapability',return_value=cap):
            with self.assertRaisesRegex(model.Stop,'ROLE_COMMAND_SCOPE'):launch.role_diagnostic_main(['--diagnose-database-role','synthetic'])
        with self.assertRaises(model.Stop):self.io(cap).sql(launch.current_sql_contract()[2],'x',self.now+10)
        with self.assertRaises(model.Stop):launch.NativeIO(lambda:self.now,'synthetic').sql(launch.role_provenance_contract(),'x',self.now+10)
        self.assertFalse(self.root.exists())

    def test_native_bytes_incomplete_output_still_cleans_and_discards_metadata(self):
        self.raw['serverVersion']=150000;self.raw['databaseOwner']='PRIVATE_EXCEPTION_CANARY'
        r=self.run_case();self.assertEqual(r['status'],'DATABASE_ROLE_UNCONFIRMED')
        self.assertEqual(r['residuals'],[]);self.assertIsNone(r['observation']['provenance'])

class TempImpactTests(RoleDiagnosticTests):
    temp_impact=True
    test_every_condition_mixed_null_wrong_type_and_identity=None
    test_role_failure_retains_all_checks_and_cleanup=None

    def setUp(self):
        super().setUp()
        self.raw={'database':'neondb','user':'neondb_owner','role':'p07_payment_runtime','roleCount':1,
            'serverVersion':180006,'databaseOwner':'neondb_owner','aclDefault':False,'inventoryRoleCount':3,
            'tempGrants':[{'public':True,'grantee':None,'grantor':'neondb_owner','grantable':False},
                {'public':False,'grantee':'neondb_owner','grantor':'neondb_owner','grantable':False},
                {'public':False,'grantee':'group','grantor':'neondb_owner','grantable':False}],
            'roles':[{'name':'p07_payment_runtime','login':False,'superuser':False,'connect':True,'temp':True,'nonPublicTemp':False,'sources':[],'sessions':0},
                {'name':'neondb_owner','login':True,'superuser':False,'connect':True,'temp':True,'nonPublicTemp':True,'sources':['neondb_owner'],'sessions':1},
                {'name':'group','login':False,'superuser':False,'connect':False,'temp':True,'nonPublicTemp':True,'sources':['group'],'sessions':0}]}

    def test_positive_three_sql_no_google_and_public_closeout_no_replay(self):
        with patch.object(launch.NativeIO,'cli',side_effect=AssertionError('SDK forbidden')),patch.object(launch.NativeIO,'https',side_effect=AssertionError('HTTPS forbidden')):
            r=self.run_case()
        self.assertEqual(r['status'],'TEMP_IMPACT_DIAGNOSED');self.assertEqual(self.calls,['role','normal','independent'])
        v=r['observation']['inventory'];self.assertTrue(r['observation']['complete'])
        self.assertEqual(v['affectedRoles'],['p07_payment_runtime'])
        self.assertEqual(v['impact'],'DB_OWNER_REVIEW_REQUIRED')
        with patch.object(launch,'hidden_password',side_effect=AssertionError('no prompt')):
            self.assertTrue(launch.closeout_role_diagnostic(self.cap('closeout'))['verified'])
        with self.assertRaises(model.Stop):self.cap()

    def test_projection_matrix_and_no_automatic_access_decision(self):
        for version in (160001,170001,180006):
            raw=copy.deepcopy(self.raw);raw['serverVersion']=version
            self.assertTrue(launch.temp_impact_observation(raw)['complete'])
        for scenario in ('no_public','inherited','superuser','nologin_no_connect','default'):
            raw=copy.deepcopy(self.raw);target=raw['roles'][0]
            if scenario=='no_public':raw['tempGrants'].pop(0);target['temp']=False
            elif scenario=='inherited':target.update(sources=['group'],nonPublicTemp=True)
            elif scenario=='superuser':target.update(superuser=True,nonPublicTemp=True)
            elif scenario=='nologin_no_connect':target.update(login=False,connect=False)
            else:raw['aclDefault']=True
            r=launch.temp_impact_observation(raw);self.assertTrue(r['complete'],scenario)
            self.assertEqual(r['inventory']['affectedRoles'],['p07_payment_runtime'] if scenario in ('nologin_no_connect','default') else [])
            self.assertNotIn('grantsToApply',r['inventory'])

    def test_all_missing_null_duplicate_type_identity_and_limit_refusals(self):
        cases=[]
        for key in self.raw:
            for action in ('delete','null'):
                v=copy.deepcopy(self.raw)
                if action=='delete':del v[key]
                else:v[key]=None
                cases.append(v)
        for listkey in ('roles','tempGrants'):
            for key in self.raw[listkey][0]:
                for action in ('delete','bad_type'):
                    v=copy.deepcopy(self.raw)
                    if action=='delete':del v[listkey][0][key]
                    else:v[listkey][0][key]={}
                    cases.append(v)
        for key,value in [('user','foreign'),('database','foreign'),('role','foreign'),('roleCount',0),('roleCount',True),
            ('inventoryRoleCount',2),('inventoryRoleCount',True),('serverVersion',150000),('serverVersion',190000),('serverVersion',True)]:
            cases.append({**self.raw,key:value})
        for mutate in (
            lambda v:v['roles'].append(copy.deepcopy(v['roles'][0])),
            lambda v:v['tempGrants'].append(copy.deepcopy(v['tempGrants'][0])),
            lambda v:v['roles'][0].update(temp=False),
            lambda v:v['roles'][0].update(nonPublicTemp=True),
            lambda v:v['roles'][0].update(sessions=-1),
            lambda v:v['roles'][0].update(sessions=True),
            lambda v:v['roles'][0].update(sources=['foreign']),
            lambda v:v['roles'][1].update(sources=[]),
            lambda v:v['roles'][1].update(sources=['neondb_owner']*2),
            lambda v:v['roles'][1].update(sources=['group']*65),
            lambda v:v.update(roles=v['roles']*257,inventoryRoleCount=771),
            lambda v:v.update(tempGrants=v['tempGrants']*65)):
            v=copy.deepcopy(self.raw);mutate(v);cases.append(v)
        for name in ('','x'*64,'PRIVATE_EXCEPTION_CANARY\n','x\x00','x\u202e'):
            v=copy.deepcopy(self.raw);v['roles'][0]['name']=name;cases.append(v)
        for v in cases:
            r=launch.temp_impact_observation(v)
            self.assertFalse(r['complete'],v);self.assertIsNone(r['inventory']);self.assertEqual(r['failure'],'TEMP_IMPACT_UNKNOWN')

    def test_exact_scope_rejects_previous_modes_queries_and_commands(self):
        saved=copy.deepcopy(self.e)
        for version in (1,2):
            self.e=copy.deepcopy(saved);self.e['version']=version;self.bind()
            with self.assertRaises(model.Stop):self.cap()
        self.e=saved;self.bind();cap=self.cap()
        for d in (launch.role_provenance_contract(),launch.current_sql_contract()[2]):
            with self.assertRaises(model.Stop):self.io(cap).sql(d,'x',self.now+10)
        for command in ('--diagnose-database-role','--diagnose-role-provenance'):
            with patch.object(launch,'private_json',return_value=self.e),patch.object(launch,'RoleDiagnosticCapability',return_value=cap),self.assertRaisesRegex(model.Stop,'ROLE_COMMAND_SCOPE'):
                launch.role_diagnostic_main([command,'synthetic'])
        self.assertFalse(self.root.exists())

    def test_incomplete_native_output_discards_metadata_and_cleans(self):
        self.raw['serverVersion']=190000;self.raw['databaseOwner']='PRIVATE_EXCEPTION_CANARY'
        r=self.run_case();self.assertEqual(r['status'],'DATABASE_ROLE_UNCONFIRMED')
        self.assertIsNone(r['observation']['inventory']);self.assertEqual(r['residuals'],[])

class TempCorrectionTests(unittest.TestCase):
    provenance=False;temp_impact=False
    cap=RoleDiagnosticTests.cap
    def bind(self):
        self.e.pop('decision',None);self.e.update(version=4,execution='EXTERNAL_BOUNDED_MUTATION',limits={'sqlConnections':3,'sqlStatements':12,'privilegeStatements':2,'cli':0,'https':0,'cache':0})
        self.e['queryHashes']={d['id']:model.digest(d) for d in (launch.correction_snapshot_contract(),launch.sql_contract()[1],launch.correction_protocol_contract())}
        path='APP013_P08_DATABASE_ROLE_TEMP_CORRECTION_OPERATION_20261110.json'
        raw=json.dumps({'owner':'Debynyhan Banks','decision':'APPROVE_EXACT_P08_DATABASE_ROLE_TEMP_CORRECTION','externalMutationAuthorized':True,'scopeSha256':model.digest(self.e)}).encode()
        f=self.fixture;(f.repo/path).write_bytes(raw);f.git('add',path);f.git('-c','core.hooksPath=/dev/null','commit','--allow-empty','-qm','synthetic correction authority')
        self.e['decision']={'commit':f.git('rev-parse','HEAD'),'path':path,'sha256':model.digest(raw)}
    def setUp(self):
        import shutil
        RoleDiagnosticTests.setUp(self)
        self.root=Path('/private/tmp/p08-temp-correction-'+self.e['operationId']);self.addCleanup(lambda:shutil.rmtree(self.root,ignore_errors=True))
        acl=launch.current_module('acl');rows=copy.deepcopy(acl.expected_retired_acl())
        for row in rows:
            if row['object']=='$DATABASE':row['object']='neondb'
        role=dict(role='p07_payment_runtime',database='neondb',user='neondb_owner',count=1,login=False,limit=0,
                  expiryFinite=True,expired=True,unsafe=False,memberships=1,membershipEdges=[dict(acl.ADMIN_MEMBERSHIP)],
                  serverVersion=launch.TEMP_CORRECTION_BASELINE['serverVersion'],owned=0,sessions=0,schemaCreate=False,databaseTemp=True,acl=rows)
        self.before={'impact':copy.deepcopy(launch.TEMP_CORRECTION_BASELINE),'role':role,'databaseAcl':[
            {'grantee':None if r['public'] else r['grantee'],'grantor':r['grantor'],'privilege':'TEMPORARY','grantable':r['grantable']} for r in launch.TEMP_CORRECTION_BASELINE['tempGrants']]}
        self.before['databaseAcl'].append({'grantee':None,'grantor':'neondb_owner','privilege':'CONNECT','grantable':False})
        self.state=launch.correction_validate(self.before);self.after=copy.deepcopy(self.before)
        self.after['role']['databaseTemp']=False
        self.after['databaseAcl']=[json.loads(s) for s in self.state['afterAcl']]
        self.after['impact']['tempGrants']=[r for r in self.after['impact']['tempGrants'] if not r['public']]+[
            {'public':False,'grantee':n,'grantor':'neondb_owner','grantable':False} for n in launch.TEMP_PRESERVE]
        for row in self.after['impact']['roles']:
            row['temp']=row['nonPublicTemp']=row['name'] in launch.TEMP_RETAIN
            if row['name'] in launch.TEMP_PRESERVE:row['sources']=[row['name']]
        self.fail=None;self.fresh=self.after;self.calls=[]
    def io(self,cap,independent=False):
        case=self
        class IO(launch.CorrectionIO):
            proof=True
            def transaction(obj,password):
                cap.gate('role');case.calls.append('mutation');model.reserve(cap.root/'correction-state.json',case.state)
                if case.fail:raise model.Stop(case.fail)
                return {'commitAcknowledged':True}
            def _owned_run(obj,argv,env,deadline):
                case.assertEqual(env['PGSSLMODE'],'verify-full');case.assertNotIn('CLOUDSDK_CONFIG',env)
                case.calls.append('independent' if obj.cleanup_only else 'normal')
                value=case.fresh if obj.cleanup_only else {'sessionsAbsent':True}
                if isinstance(value,BaseException):raise value
                return json.dumps(value).encode()
            def independent(obj):return case.io(cap,True)
        return IO(cap,independent)
    def run_case(self):
        cap=self.cap()
        with patch.object(launch,'hidden_password',return_value='CORRECTION_SECRET_CANARY'):
            r=launch.run_temp_correction(cap,self.io(cap))
        self.assertNotIn('CORRECTION_SECRET_CANARY',''.join(p.read_text() for p in self.root.glob('*.json')))
        self.assertIsNone(r['candidate']);self.assertFalse(r['executionReady']);return r
    def test_success_and_receipt_only_closeout_and_no_replay(self):
        r=self.run_case();self.assertEqual(r['status'],'TEMP_CORRECTION_VERIFIED');self.assertEqual(self.calls,['mutation','normal','independent'])
        with patch.object(launch,'hidden_password',side_effect=AssertionError('no credential')):
            c=launch.closeout_temp_correction(self.cap('closeout'));self.assertTrue(c['verified']);self.assertTrue(c['correctionVerified'])
            with self.assertRaises(model.Stop):launch.closeout_temp_correction(self.cap('closeout'))
        with self.assertRaises(model.Stop):self.cap()
    def test_uncertain_commit_even_matching_poststate_never_verifies(self):
        self.fail='PROCESS_REFUSED';r=self.run_case();self.assertFalse(r['verified']);self.assertEqual(r['independent']['state'],'POSTSTATE')
    def test_rollback_prestate_no_replay(self):
        self.fail='PROCESS_REFUSED';self.fresh=self.before;r=self.run_case();self.assertEqual(r['independent']['state'],'PRESTATE');self.assertFalse(r['verified'])
    def test_concurrent_membership_or_acl_drift_stops(self):
        self.fresh=copy.deepcopy(self.after);self.fresh['role']['memberships']=2
        r=self.run_case();self.assertEqual(r['independent']['state'],'DRIFT');self.assertFalse(r['verified'])
    def test_missing_fresh_read_stops(self):
        self.fresh=model.Stop('PROCESS_TIMEOUT');r=self.run_case();self.assertFalse(r['verified']);self.assertFalse(r['independent']['cleanup'])
    def test_strict_schema_identity_role_acl_and_effect_fail_closed(self):
        cases=[]
        for key in self.before:
            v=copy.deepcopy(self.before);v[key]=None;cases.append(v)
        for key,value in [('databaseTemp',False),('login',True),('sessions',1),('limit',6),('membershipEdges',[]),('unsafe',True),('acl',[])]:
            v=copy.deepcopy(self.before);v['role'][key]=value;cases.append(v)
        for key,value in [('serverVersion',170000),('database','other'),('inventoryRoleCount',26)]:
            v=copy.deepcopy(self.before);v['impact'][key]=value;cases.append(v)
        for v in cases:
            with self.subTest(v=v):
                with self.assertRaises(Exception):launch.correction_validate(v)
        v=copy.deepcopy(self.after);v['databaseAcl'].append({'grantee':'p07_payment_runtime','grantor':'neondb_owner','privilege':'CONNECT','grantable':False})
        with self.assertRaises(model.Stop):launch.correction_validate(v,True,self.state['afterAcl'])
    def test_diagnostic_authority_and_commands_cannot_mutate(self):
        cap=self.cap()
        with self.assertRaises(model.Stop):launch.run_role_diagnostic(cap)
        with self.assertRaises(model.Stop):launch.closeout_role_diagnostic(cap)
        with patch.object(launch,'RoleDiagnosticCapability',return_value=cap),patch.object(launch,'private_json',return_value=self.e):
            with self.assertRaises(model.Stop):launch.role_diagnostic_main(['--diagnose-temp-impact',str(self.fixture.repo/'missing')])
        self.e['execution']='EXTERNAL_READ_ONLY'
        with self.assertRaises(model.Stop):self.cap()
    def test_protocol_source_and_cutoff_pins(self):
        self.e['queryHashes']['temp_correction_protocol']='0'*64
        with self.assertRaises(model.Stop):self.cap()
        self.bind();self.now=model.timestamp(self.e['window']['cutoff'])
        with self.assertRaises(model.Stop):self.cap()
    def test_independent_unused_slot_only_after_interruption(self):
        cap=self.cap();self.root.mkdir(mode=0o700);(self.root/'entry.lock').touch(mode=0o600)
        model.reserve(self.root/'envelope.json',self.e);model.reserve(self.root/'attempt.json',{'operationId':self.e['operationId'],'scopeSha256':cap.scope_hash})
        model.reserve(self.root/'correction-state.json',self.state);cap.gate('role')
        close=self.cap('closeout')
        with patch.object(launch,'hidden_password',return_value='SYNTHETIC'):
            r=launch.closeout_temp_correction(close,self.io(close,True))
        self.assertFalse(r['verified']);self.assertFalse(r['correctionVerified']);self.assertEqual(r['independent']['state'],'POSTSTATE');self.assertEqual(self.calls,['independent'])
    def test_transport_overflow_early_exit_and_interruption_cleanup(self):
        import shutil,signal
        for scenario in ('overflow','exit','signal'):
            with self.subTest(scenario=scenario):
                shutil.rmtree(self.root,ignore_errors=True);cap=self.cap();base=self.io(cap);case=self
                class ProcessIO(type(base)):
                    transaction=launch.CorrectionIO.transaction
                    def _open_transaction(obj,argv,env):
                        if scenario=='signal':
                            os.kill(os.getpid(),signal.SIGTERM)
                            raise AssertionError('signal was not raised')
                        code="import sys;sys.stdout.buffer.write(b'x'*"+str(launch.MAX_OUTPUT+1)+");sys.stdout.flush()" if scenario=='overflow' else 'pass'
                        p=subprocess.Popen([launch.sys.executable,'-I','-B','-c',code],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,start_new_session=True)
                        obj.children.add(p);return p
                io=ProcessIO(cap)
                with patch.object(launch,'hidden_password',return_value='SYNTHETIC'):
                    r=launch.run_temp_correction(cap,io)
                self.assertFalse(r['verified']);self.assertFalse(io.children);self.assertTrue(io.closed)
                self.assertEqual(r['connectionReservations'],3)
    def test_active_lock_and_consumed_reservation_prevent_concurrent_closeout(self):
        import fcntl
        cap=self.cap();self.root.mkdir(mode=0o700);fd=os.open(self.root/'entry.lock',os.O_CREAT|os.O_WRONLY,0o600)
        try:
            model.reserve(self.root/'envelope.json',self.e);model.reserve(self.root/'attempt.json',{'operationId':self.e['operationId'],'scopeSha256':cap.scope_hash})
            fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
            with self.assertRaises(BlockingIOError):launch.closeout_temp_correction(self.cap('closeout'))
            cap.gate('role')
            with self.assertRaises(Exception):cap.gate('role')
        finally:fcntl.flock(fd,fcntl.LOCK_UN);os.close(fd)
    def test_fresh_deadline_and_altered_runtime_environment_refuse(self):
        cap=self.cap()
        with patch.dict(os.environ,{'PGHOST':'foreign'}):
            with self.assertRaises(model.Stop):cap.prepare()
        with patch.object(launch,'source_manifest_sha256',return_value='0'*64):
            with self.assertRaises(model.Stop):cap.prepare()
        self.now=model.timestamp(self.e['window']['closeoutEnd'])
        with self.assertRaises(model.Stop):cap.gate('independent')
    def test_mutation_statement_allowance_cannot_use_diagnostic_limits(self):
        for limits in ({'sql':3,'cli':0,'https':0,'cache':0},{'sqlConnections':3,'sqlStatements':13,'privilegeStatements':2,'cli':0,'https':0,'cache':0}):
            self.e['limits']=limits
            with self.assertRaises(model.Stop):self.cap()


class ConnectedCustodyTests(BindingRecoveryTests):
    def test_qualified_native_transfer_same_guard_and_independent_purge(self):
        import sys,shutil
        native=launch.current_module('authority')
        sys.path.insert(0,str(native.HERE))
        from test_entry import ConnectedEntryTests
        t=ConnectedEntryTests();t.setUp();self.addCleanup(t.doCleanups)
        envelope=copy.deepcopy(t.e);shutil.rmtree(t.root)
        self.e['version']=2;self.e['paymentAccountSha256']=hashlib.sha256(b'acct_synthetic').hexdigest();self.e['nativeOperationId']=envelope['plan']['operationId'];self.e['qualificationId']=envelope['payment']['qualificationId']
        target=envelope['target'];row={'id':target['id'],'tenantId':target['tenantId'],'email':target['email'],
            'fullName':target['fullName'],'role':target['role'],'status':'DISABLED'}
        self.e['targetSha256']=hashlib.sha256(json.dumps(row,separators=(',',':')).encode()).hexdigest()
        self.e['projectNumberSha256']=model.digest(str(envelope['plan']['projectNumber']))
        self.e['window']['purgeEnd']=dt.datetime.fromtimestamp(self.now+1100,dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        self.seal(self.e);cap=launch.BindingRecoveryCapability(self.e,mode='handoff');self.cap=cap
        launch.initialize_recovery(cap);guard=launch.start_binding_guard(cap)
        result_root=Path('/private/tmp/p08-current-proof-'+self.e['qualificationId']);result_root.mkdir(mode=0o700)
        self.addCleanup(lambda:shutil.rmtree(result_root,ignore_errors=True))
        model.reserve(result_root/'attempt.json',{'operationId':self.e['qualificationId'],'scopeSha256':envelope['qualification']['scopeSha256']})
        model.reserve(result_root/'result.json',{'status':'CURRENT_EVIDENCE_LOCAL_VERIFIED','candidate':envelope['qualification'],
            'failure':None,'residuals':[],'liveObserved':False})
        result=launch.handoff_qualified_bindings(cap,envelope)
        self.assertEqual(result['status'],'NATIVE_INPUT_TRANSFERRED')
        self.assertTrue(t.path.exists())
        with self.assertRaises(FileExistsError):launch.handoff_qualified_bindings(cap,envelope)
        self.assertEqual(t.run_entry()['status'],'ENTRY_AWAITING_INDEPENDENT_CLOSEOUT')
        self.assertTrue(t.path.exists())
        self.assertEqual(t.run_entry('closeout')['status'],'ENTRY_CLOSED')
        self.assertFalse(t.path.exists())
        model.reserve(cap.root/'purge-now.json',{});guard.wait(timeout=5)
        self.assertTrue(launch.private_json(cap.root/'purge-result.json')['rawFilesAbsent'])

    def test_guard_purges_owned_native_private_files_without_launch(self):
        import uuid,shutil
        self.e['version']=2;self.e['paymentAccountSha256']=hashlib.sha256(b'acct_synthetic').hexdigest();self.e['nativeOperationId']=str(uuid.uuid4());self.seal(self.e)
        cap=launch.BindingRecoveryCapability(self.e,mode='handoff');self.cap=cap
        self.addCleanup(lambda:shutil.rmtree(cap.native_root,ignore_errors=True))
        launch.initialize_recovery(cap);guard=launch.start_binding_guard(cap)
        cap.native_root.mkdir(mode=0o700)
        with launch.recovery_lock(cap):launch.record_private_file(cap,'native',{'synthetic':'private'})
        model.reserve(cap.native_root/'owned-receipt.json',{'synthetic':'private'})
        model.reserve(cap.native_root/'payment-bootstrap.json',{'synthetic':'private'})
        model.reserve(cap.root/'purge-now.json',{});guard.wait(timeout=5)
        self.assertTrue(launch.private_json(cap.root/'purge-result.json')['rawFilesAbsent'])
        for name in ('envelope.json','owned-receipt.json','payment-bootstrap.json'):
            self.assertFalse((cap.native_root/name).exists())

for _name in BindingRecoveryTests.__dict__:
    if _name.startswith('test_'):
        setattr(ConnectedCustodyTests,_name,None)

class PaymentRecoveryBindingTests(BindingRecoveryTests):
    def setUp(self):
        super().setUp()
        import uuid
        self.e.update(version=2,nativeOperationId=str(uuid.uuid4()),paymentAccountSha256=hashlib.sha256(b'acct_synthetic').hexdigest())
        self.seal(self.e);self.cap=launch.BindingRecoveryCapability(self.e);self.io.cap=self.cap
        raw=controlled_raw();tenant=raw['tenant'];policy=tenant.pop('paymentPolicy')
        tenant.update(chargesEnabled=True,stripeConnectAccountId='acct_synthetic',settings={'organizationPaymentPolicyV1':policy})
        raw['job'].update(status='CREATED',deletedAt=None,updatedAt='2026-01-01T00:00:00.000Z',serviceWindowStart=None,serviceWindowEnd=None,pricingSnapshot={})
        raw['paymentCount']=0;self.raw=raw

    def test_version2_retains_only_derived_binding_and_refuses_changed_handoff(self):
        result,guard=self.run_recovery();self.assertEqual(result['status'],'HANDOFF_RETAINED',result)
        self.assertFalse(result['liveObserved'])
        cap=launch.BindingRecoveryCapability(self.e,mode='handoff');value=launch.read_recovered_bindings(cap)
        self.assertEqual(set(value),{'projectNumber','targetId','paymentBinding'})
        self.assertEqual(set(value['paymentBinding']),launch.PAYMENT_BINDING_FIELDS)
        self.assertEqual(value['paymentBinding']['amountTotalCents'],9900)
        self.assertNotIn('acct_synthetic',json.dumps(value));self.assertNotIn('approved',value['paymentBinding'])
        cap.external=True
        bad={**value['paymentBinding'],'amountTotalCents':9901}
        with self.assertRaisesRegex(model.Stop,'RECOVERY_PAYMENT_SCOPE_DRIFT'):
            launch.handoff_recovered_bindings(cap,{'nativeScope':{'payment':bad}})
        self.assertTrue((cap.root/'recovered-inputs.json').exists())
        model.reserve(cap.root/'purge-now.json',{});guard.wait(timeout=5)
        self.assertTrue(launch.private_json(cap.root/'purge-result.json')['rawFilesAbsent'])

    def test_missing_extra_null_foreign_and_unusable_recovery_output_refuses(self):
        owner=[{'account':model.OWNER,'status':'ACTIVE'}]
        project={'projectId':model.PROJECT,'projectNumber':'123456789012','lifecycleState':'ACTIVE'}
        mutate=[lambda r:r.pop('paymentCount'),lambda r:r.update(extra=True),lambda r:r.update(paymentCount=True),
                lambda r:r['job'].update(updatedAt=None),lambda r:r['job'].update(updatedAt='2099-01-01T00:00:00.000Z'),
                lambda r:r['tenant'].update(chargesEnabled=False),lambda r:r['tenant'].update(stripeConnectAccountId='acct_foreign'),
                lambda r:r['operator'].update(status='ACTIVE'),lambda r:r.update(paymentCount=1),
                lambda r:r['job']['policySnapshot']['intakeAdmission'].update(paymentDigest='0'*64)]
        for change in mutate:
            raw=copy.deepcopy(self.raw);change(raw)
            with self.subTest(rawKeys=list(raw)),self.assertRaises(model.Stop):launch.recovery_values(self.cap,owner,project,raw)
        self.assertFalse(self.root.exists())

    def test_version1_projection_unchanged_and_v2_is_read_only(self):
        self.assertEqual(launch.recovery_sql_contract(1),launch.sql_contract())
        query=launch.recovery_sql_contract(2)[0]
        self.assertTrue(query['readOnly']);self.assertIn('REPEATABLE READ READ ONLY',query['sql'])
        self.assertIn('to_char("updatedAt"',query['sql']);self.assertIn('"stripeConnectAccountId"',query['sql'])
        self.assertIn('"Payment"',query['sql']);self.assertEqual(launch.recovery_sql_contract(2)[1],launch.sql_contract()[1])
        self.assertNotIn('"updatedAt"',launch.QUALIFICATION_SQL)

for _name in BindingRecoveryTests.__dict__:
    if _name.startswith('test_'):setattr(PaymentRecoveryBindingTests,_name,None)

class ConnectedGuardLifecycleTests(BindingRecoveryTests):
    def connected(self,expiry=False):
        import uuid,shutil
        self.e.update(version=2,nativeOperationId=str(uuid.uuid4()),paymentAccountSha256=hashlib.sha256(b'acct_synthetic').hexdigest())
        if expiry:
            iso=lambda n:dt.datetime.fromtimestamp(time.time()+n,dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
            self.e['window']={k:iso(v) for k,v in {'start':-600,'cutoff':-500,'readEnd':-400,'closeoutEnd':-3,'purgeEnd':5}.items()}
        self.seal(self.e);cap=launch.BindingRecoveryCapability(self.e,mode='handoff');self.cap=cap
        self.addCleanup(lambda:shutil.rmtree(cap.native_root,ignore_errors=True))
        launch.initialize_recovery(cap);guard=launch.start_binding_guard(cap)
        return cap,guard
    def test_two_distinct_leases_survive_empty_slots_and_refuse_replay(self):
        cap,guard=self.connected();model.reserve(cap.root/'handoff-published.json',{'scopeSha256':cap.hash})
        first=launch.synchronize_recovery_guard(cap)
        time.sleep(3.2)
        self.assertIsNone(guard.poll());self.assertFalse((cap.root/'purge-result.json').exists())
        second=launch.synchronize_recovery_guard(cap,stage='native');self.assertGreater(second,first)
        for stage in ('qualification','native'):
            with self.assertRaises(FileExistsError):launch.synchronize_recovery_guard(cap,stage=stage)
        model.reserve(cap.root/'purge-now.json',{});guard.wait(timeout=5)
        self.assertTrue(launch.private_json(cap.root/'purge-result.json')['rawFilesAbsent'])
    def test_foreign_nonce_ack_refuses_native_transfer(self):
        cap,guard=self.connected()
        model.reserve(cap.root/'guard-native-ack.json',{'scopeSha256':cap.hash,'nonce':'0'*32,'expiresAt':time.time()+2})
        with self.assertRaisesRegex(model.Stop,'PURGE_GUARD_SYNC'):launch.synchronize_recovery_guard(cap,stage='native')
        self.assertFalse(cap.native_root.exists())
    def test_expiry_purges_native_payloads_without_explicit_closeout(self):
        cap,guard=self.connected(expiry=True);cap.native_root.mkdir(mode=0o700)
        with launch.recovery_lock(cap):launch.record_private_file(cap,'native',{'synthetic':'private'})
        model.reserve(cap.native_root/'payment-bootstrap.json',{'synthetic':'private'})
        guard.wait(timeout=7)
        self.assertTrue(launch.private_json(cap.root/'purge-result.json')['rawFilesAbsent'])
        self.assertFalse((cap.native_root/'envelope.json').exists());self.assertFalse((cap.native_root/'payment-bootstrap.json').exists())
        with self.assertRaises(model.Stop):launch.synchronize_recovery_guard(cap,stage='native')
    def test_concurrent_same_stage_only_one_reservation(self):
        from concurrent.futures import ThreadPoolExecutor
        cap,guard=self.connected()
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures=[pool.submit(launch.synchronize_recovery_guard,cap,'native') for _ in range(2)]
            outcomes=[]
            for f in futures:
                try:f.result();outcomes.append('ack')
                except FileExistsError:outcomes.append('duplicate')
        self.assertEqual(sorted(outcomes),['ack','duplicate'])
    def test_guard_interruption_purges_and_late_sync_cannot_transfer(self):
        import signal
        cap,guard=self.connected();cap.native_root.mkdir(mode=0o700)
        with launch.recovery_lock(cap):launch.record_private_file(cap,'native',{'synthetic':'private'})
        guard.send_signal(signal.SIGTERM);guard.wait(timeout=5)
        self.assertTrue(launch.private_json(cap.root/'purge-result.json')['rawFilesAbsent'])
        with self.assertRaisesRegex(model.Stop,'RECOVERY_RETENTION_EXPIRED'):launch.synchronize_recovery_guard(cap,stage='native')

for _name in BindingRecoveryTests.__dict__:
    if _name.startswith('test_'):setattr(ConnectedGuardLifecycleTests,_name,None)

class ConnectedPublicationTests(ConnectedGuardLifecycleTests):
    def wait_flag(self,path):
        until=time.monotonic()+4
        while not path.exists() and time.monotonic()<until:time.sleep(.01)
        self.assertTrue(path.exists(),'fixture publisher did not reach forced partial write')
    def delayed_guard(self,marker,control):
        original=subprocess.Popen
        prefix="""import os,json,time
original_reserve=q.model.reserve
def delayed_reserve(path,value):
    if path.name!=MARKER:return original_reserve(path,value)
    fd=os.open(path,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
    try:
        Path(CONTROL,'paused').touch()
        end=time.monotonic()+5
        while not Path(CONTROL,'release').exists() and time.monotonic()<end:time.sleep(.01)
        os.write(fd,json.dumps(value,sort_keys=True).encode())
    finally:os.close(fd)
q.model.reserve=delayed_reserve
""".replace('MARKER',repr(marker)).replace('CONTROL',repr(str(control)))
        def spawn(argv,**kwargs):
            argv=list(argv)
            if len(argv)>4 and '--binding-input-purge-guard' in argv[4]:
                argv[4]=argv[4].replace("raise SystemExit(q.recovery_main", "from pathlib import Path;exec("+repr(prefix)+");raise SystemExit(q.recovery_main")
            return original(argv,**kwargs)
        return patch.object(subprocess,'Popen',side_effect=spawn)
    def test_guard_startup_waits_for_existing_lock_holder(self):
        from concurrent.futures import ThreadPoolExecutor
        original=launch.start_binding_guard
        def start(cap):
            with ThreadPoolExecutor(max_workers=1) as pool:
                with launch.recovery_lock(cap):
                    future=pool.submit(original,cap)
                    time.sleep(.3)
                    self.assertFalse(future.done())
                    self.assertFalse((cap.root/'guard-ready.json').exists())
                return future.result(timeout=5)
        with patch.object(launch,'start_binding_guard',side_effect=start):
            cap,guard=self.connected();self.assertIsNone(guard.poll())
    def test_ready_reader_waits_until_locked_publication_finishes(self):
        import tempfile
        from concurrent.futures import ThreadPoolExecutor
        with tempfile.TemporaryDirectory(prefix='p08-publication-control-',dir='/private/tmp') as d:
            c=Path(d)
            with self.delayed_guard('guard-ready.json',c),ThreadPoolExecutor(max_workers=1) as pool:
                future=pool.submit(self.connected)
                try:
                    self.wait_flag(c/'paused');time.sleep(.15);self.assertFalse(future.done())
                finally:(c/'release').touch()
                cap,guard=future.result(timeout=5);self.assertIsNone(guard.poll())
    def test_both_ack_readers_wait_for_partial_publication(self):
        import tempfile
        from concurrent.futures import ThreadPoolExecutor
        for stage,marker in [('qualification','guard-ack.json'),('native','guard-native-ack.json')]:
            with self.subTest(stage=stage),tempfile.TemporaryDirectory(prefix='p08-publication-control-',dir='/private/tmp') as d:
                # Each case owns a fresh actual guard/root, using existing cleanup.
                helper=ConnectedGuardLifecycleTests();helper.setUp();self.addCleanup(helper.doCleanups)
                c=Path(d)
                with self.delayed_guard(marker,c):cap,guard=helper.connected()
                with ThreadPoolExecutor(max_workers=1) as pool:
                    future=pool.submit(launch.synchronize_recovery_guard,cap,stage)
                    try:
                        self.wait_flag(c/'paused');time.sleep(.15)
                        self.assertEqual((cap.root/marker).stat().st_size,0)
                        self.assertFalse(future.done());self.assertIsNone(guard.poll())
                    finally:(c/'release').touch()
                    self.assertGreater(future.result(timeout=5),time.time())
    def test_guard_waits_for_locked_partial_request_publication(self):
        import threading
        from concurrent.futures import ThreadPoolExecutor
        cap,guard=self.connected();paused=threading.Event();release=threading.Event();original=model.reserve
        def delayed(path,value):
            if path.name!='guard-native-sync.json':return original(path,value)
            fd=os.open(path,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
            try:
                paused.set();release.wait(3);os.write(fd,json.dumps(value).encode())
            finally:os.close(fd)
        with patch.object(model,'reserve',side_effect=delayed),ThreadPoolExecutor(max_workers=1) as pool:
            future=pool.submit(launch.synchronize_recovery_guard,cap,'native')
            try:
                self.assertTrue(paused.wait(3));time.sleep(.15);self.assertIsNone(guard.poll())
                self.assertFalse((cap.root/'guard-native-ack.json').exists());self.assertFalse(future.done())
            finally:release.set()
            self.assertGreater(future.result(timeout=5),time.time())
    def test_fully_published_malformed_ack_still_refuses(self):
        cap,guard=self.connected()
        with launch.recovery_lock(cap):
            fd=os.open(cap.root/'guard-native-ack.json',os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
            try:os.write(fd,b'{invalid')
            finally:os.close(fd)
        with self.assertRaisesRegex(model.Stop,'CURRENT_OUTPUT'):launch.synchronize_recovery_guard(cap,'native')

for _name in dir(ConnectedGuardLifecycleTests):
    if _name.startswith('test_') and _name not in ConnectedPublicationTests.__dict__:setattr(ConnectedPublicationTests,_name,None)

class SqlConnectionDiagnosticTests(unittest.TestCase):
    def setUp(self):
        import shutil
        self.f=RoleDiagnosticTests();self.f.setUp();self.addCleanup(self.f.doCleanups)
        f=self.f;self.e=copy.deepcopy(f.e);self.e.pop('decision')
        self.e.update(version=5,limits={'sql':2,'cli':0,'https':0,'cache':0},queryHashes={'sql_connection_sessions':model.digest(launch.sql_session_contract())})
        self.e['runtimeFiles'][launch.SQL_DIAGNOSTIC_LIBPQ]=model.digest(Path(launch.SQL_DIAGNOSTIC_LIBPQ).read_bytes())
        path='APP013_P08_DATABASE_ROLE_SQL_CONNECTION_OPERATION_20261112.json'
        raw=json.dumps({'owner':'Debynyhan Banks','decision':'APPROVE_EXACT_P08_DATABASE_ROLE_SQL_CONNECTION','externalReadAuthorized':True,'scopeSha256':model.digest(self.e)}).encode()
        repo=f.fixture.repo;(repo/path).write_bytes(raw);f.fixture.git('add',path);f.fixture.git('-c','core.hooksPath=/dev/null','commit','-qm','synthetic sql diagnostic')
        self.e['decision']={'commit':f.fixture.git('rev-parse','HEAD'),'path':path,'sha256':model.digest(raw)}
        self.root=Path('/private/tmp/p08-sql-connection-'+self.e['operationId']);self.addCleanup(lambda:shutil.rmtree(self.root,ignore_errors=True))
        self.calls=[];self.clients=[];self.fail_primary=False;self.fail_independent=False
    def cap(self,mode='diagnose'):
        return launch.RoleDiagnosticCapability(self.e,lambda:self.f.now,mode,self.f.fixture.read_commit)
    def io(self,cap,independent=False):
        case=self
        class IO(launch.RoleDiagnosticIO):
            proof=True
            def _owned_run(obj,argv,env,deadline,**kw):
                case.calls.append('independent' if obj.cleanup_only else 'primary')
                case.assertEqual(argv,launch.sql_diagnostic_argv());case.assertEqual(kw,{'sql_diagnostic':True})
                case.assertEqual(env['LC_ALL'],'C');case.assertEqual(env['PGSSLMODE'],'verify-full')
                if case.fail_independent if obj.cleanup_only else case.fail_primary:raise model.Stop('SQL_AUTHENTICATION_REFUSED')
                return b'{"databaseMatched":true,"userMatched":true,"sessionsAbsent":true}'
            def independent(obj):return case.io(cap,True)
        io=IO(cap,independent);self.clients.append(io);return io
    def run_case(self):
        cap=self.cap()
        with patch.object(launch,'hidden_password',return_value='PRIVATE_SQL_PASSWORD'):
            result=launch.run_role_diagnostic(cap,self.io(cap))
        self.assertEqual(self.calls,['primary','independent']);self.assertTrue(all(c.closed for c in self.clients))
        self.assertNotIn('PRIVATE_SQL_PASSWORD',''.join(p.read_text() for p in self.root.glob('*.json')))
        return result
    def test_two_reads_and_verified_closeout_no_replay(self):
        r=self.run_case();self.assertEqual(r['status'],'SQL_CONNECTION_DIAGNOSED');self.assertEqual(r['sqlReservations'],2)
        self.assertFalse(r['executionReady']);self.assertIsNone(r['candidate'])
        self.assertTrue(launch.closeout_role_diagnostic(self.cap('closeout'))['verified'])
        with self.assertRaises(model.Stop):self.cap()
        with self.assertRaises(model.Stop):launch.closeout_role_diagnostic(self.cap('closeout'))
    def test_primary_failure_still_independently_checks_and_closes(self):
        self.fail_primary=True;r=self.run_case();self.assertEqual(r['failure'],'SQL_AUTHENTICATION_REFUSED');self.assertEqual(r['residuals'],[])
    def test_independent_failure_never_claims_session_closure(self):
        self.fail_independent=True;r=self.run_case();self.assertIn('INDEPENDENT_CLOSEOUT_UNCONFIRMED',r['residuals'])
        self.assertFalse(launch.closeout_role_diagnostic(self.cap('closeout'))['verified'])
    def test_wrong_transport_query_and_slot_refuse(self):
        cap=self.cap();io=launch.RoleDiagnosticIO(cap)
        for action in [lambda:io.cli(None,0),lambda:io.https(None,None,0),lambda:io.sql(launch.sql_contract()[1],'hidden',self.f.now+10),lambda:cap.gate('normal')]:
            with self.assertRaises(model.Stop):action()
        with self.assertRaisesRegex(model.Stop,'DIAGNOSTIC_COMMAND'):
            io._owned_run(['wrong'],{'LC_ALL':'C'},self.f.now+10,sql_diagnostic=True)
    def test_strict_identity_and_session_output(self):
        good={'databaseMatched':True,'userMatched':True,'sessionsAbsent':True}
        self.assertIsNone(launch.sql_session_observation(good)['failure'])
        for key in good:
            for bad in [None,1,'true']:
                self.assertEqual(launch.sql_session_observation({**good,key:bad})['failure'],'SQL_OUTPUT_UNKNOWN')
        self.assertEqual(launch.sql_session_observation({**good,'sessionsAbsent':False})['failure'],'SQL_SESSIONS_PRESENT')
        self.assertEqual(launch.sql_session_observation({**good,'userMatched':False})['failure'],'SQL_IDENTITY_UNCONFIRMED')
        self.assertEqual(launch.sql_session_observation({**good,'extra':'PRIVATE'})['failure'],'SQL_OUTPUT_UNKNOWN')
    def test_conservative_error_categories(self):
        cases={b'ERROR:  42501':'SQL_PERMISSION_REFUSED',b'FATAL:  28P01':'SQL_AUTHENTICATION_REFUSED',
            b'psql: error: connection to server at "synthetic" (127.0.0.1), port 5432 failed: FATAL:  password authentication failed for user "neondb_owner"':'SQL_AUTHENTICATION_REFUSED',
            b'psql: error: connection to server at "synthetic", port 5432 failed: timeout expired':'SQL_CONNECTION_TIMEOUT',
            b'psql: error: could not translate host name "synthetic" to address: nodename unknown':'SQL_NAME_RESOLUTION_REFUSED',
            b'psql: error: connection to server at "synthetic", port 5432 failed: SSL error: certificate verify failed: synthetic':'SQL_TLS_REFUSED'}
        for raw,expected in cases.items():
            self.assertEqual(launch.sql_error_category(raw),expected)
            self.assertEqual(launch.sql_error_category(raw+b'\nPRIVATE_OTHER_FAILURE'),'SQL_ERROR_UNKNOWN')
        for raw in [b'PRIVATE_PASSWORD',b'ERROR:  XX000',b'\xff',b'x'*(launch.MAX_OUTPUT+1)]:self.assertEqual(launch.sql_error_category(raw),'SQL_ERROR_UNKNOWN')
    def test_actual_process_boundary_drains_both_pipes_and_classifies(self):
        import sys,time
        cap=self.cap();io=launch.RoleDiagnosticIO(cap);io.clock=time.time
        command=[sys.executable,'-c',"import sys;sys.stdout.write('x'*8000);sys.stderr.write('ERROR:  42501');sys.exit(1)"]
        with patch.object(launch,'sql_diagnostic_argv',return_value=command):
            with self.assertRaisesRegex(model.Stop,'SQL_PERMISSION_REFUSED'):io._owned_run(command,{'LC_ALL':'C'},time.time()+5,sql_diagnostic=True)
        self.assertFalse(io.children)
    def test_parent_death_keeps_history_unknown_and_single_independent_slot(self):
        cap=self.cap();cap.root.mkdir(mode=0o700)
        (cap.root/'entry.lock').touch(mode=0o600)
        model.reserve(cap.root/'envelope.json',cap.e);model.reserve(cap.root/'attempt.json',{'operationId':cap.e['operationId'],'scopeSha256':cap.scope_hash})
        cap.gate('role')
        close=self.cap('closeout')
        with patch.object(launch,'hidden_password',return_value='PRIVATE_SQL_PASSWORD'):
            r=launch.closeout_role_diagnostic(close,self.io(close,True))
        self.assertFalse(r['verified']);self.assertIn('PROCESS_HISTORY_UNKNOWN',r['residuals']);self.assertEqual(self.calls,['independent'])

    def test_actual_process_output_limit_and_timeout_reap_children(self):
        import sys,time
        for code,expected,seconds in [("import sys;sys.stdout.write('x'*100000);sys.stderr.write('y'*100000)",'PROCESS_OUTPUT_LIMIT',5),
                                      ('import time;time.sleep(10)','PROCESS_TIMEOUT',2.2)]:
            cap=self.cap();io=launch.RoleDiagnosticIO(cap);io.clock=time.time;command=[sys.executable,'-c',code]
            with patch.object(launch,'sql_diagnostic_argv',return_value=command):
                with self.assertRaisesRegex(model.Stop,expected):io._owned_run(command,{'LC_ALL':'C'},time.time()+seconds,sql_diagnostic=True)
            self.assertFalse(io.children)


class QualificationSqlReportingTests(unittest.TestCase):
    """Actual SQL command/process/reducer paths; substitute only harmless child programs."""
    setUp=ExternalBindingTests.setUp
    bind_decision=ExternalBindingTests.bind_decision
    read_commit=ExternalBindingTests.read_commit
    cap=ExternalBindingTests.cap
    seed=QualificationRestartTests.seed

    def transport(self,cap,faults=None):
        case=self;faults=faults or {};self.clients=[];self.dispatched=[];self.environments=[]
        class IO(launch.QualificationIO):
            def __init__(obj,cap,cleanup_only=False):
                super().__init__(cap,cleanup_only);obj.clock=time.time;case.clients.append(obj)
            def cli(obj,d,deadline):return case.case.io.cli(d,deadline)
            def https(obj,d,token,deadline):return case.case.io.https(d,token,deadline)
            def sql(obj,d,password,deadline):
                case.active=obj
                return super().sql(d,password,deadline)
            def independent(obj):return IO(cap,True)
        original=subprocess.Popen
        def child(argv,**kwargs):
            obj=case.active
            descriptors=[d for d in launch.current_sql_contract() if launch.qualification_sql_argv(d)==argv]
            case.assertEqual(len(descriptors),1,'unreviewed subprocess in SQL test');d=descriptors[0]
            phase='INDEPENDENT_CLOSEOUT' if obj.cleanup_only else 'NORMAL_CLOSEOUT' if d['id']=='closeout' else 'READ'
            case.dispatched.append((phase,d['id']));env=kwargs['env'];case.environments.append(env)
            case.assertEqual(env['LC_ALL'],'C');case.assertEqual(env['PGSSLMODE'],'verify-full')
            case.assertEqual(env['PGPASSWORD'],'SYNTHETIC_QSR_PASSWORD');case.assertIn('statement_timeout=15000',env['PGOPTIONS'])
            case.assertEqual(kwargs['stderr'],subprocess.PIPE)
            fault=faults.get(phase)
            if fault is None:
                value=case.case.io.sql(d,'synthetic',deadline=case.case.now+1)
                script='import sys;sys.stdout.write('+repr(json.dumps(value))+')'
            elif isinstance(fault,dict):script=fault['script']
            else:script='import sys;sys.stderr.write('+repr(fault)+');sys.exit(1)'
            return original([launch.sys.executable,'-c',script],**kwargs)
        return IO(cap,isinstance(cap,launch.QualificationCleanupCapability)),child

    def run_case(self,faults=None):
        cap=self.cap();transport,child=self.transport(cap,faults)
        with patch.object(launch,'hidden_password',return_value='SYNTHETIC_QSR_PASSWORD'),patch.object(subprocess,'Popen',side_effect=child):
            result=launch._produce_current(self.case.p,self.case.scope,transport,lambda:self.case.now,capability=cap)
        self.assertTrue(all(not c.children and c.closed for c in self.clients))
        self.assertTrue(all(e['PGPASSWORD']=='' for e in self.environments))
        retained=''.join(p.read_text() for p in self.root.iterdir())
        for private in ['SYNTHETIC_QSR_PASSWORD','PRIVATE_QSR_CANARY','FATAL:','ERROR:  ']:self.assertNotIn(private,retained)
        self.assertEqual(result['sqlFailures'],json.loads((self.root/'result.json').read_text())['sqlFailures'])
        self.assertLessEqual(len(result['sqlFailures']),4)
        return result

    def test_success_has_no_failures_and_same_four_queries(self):
        r=self.run_case();self.assertEqual(r['status'],'CURRENT_EVIDENCE_OBSERVED');self.assertEqual(r['sqlFailures'],[])
        self.assertEqual(r['residuals'],[]);self.assertEqual(r['transportReservations']['sql'],4)
        self.assertEqual([x[0] for x in self.dispatched],['READ','READ','NORMAL_CLOSEOUT','INDEPENDENT_CLOSEOUT'])
        self.assertIsNotNone(r['candidate'])

    def test_authentication_refusal_reaches_result_and_independent_cleanup(self):
        r=self.run_case({'READ':'FATAL:  28P01'})
        self.assertEqual(r['failure'],'SQL_AUTHENTICATION_REFUSED');self.assertEqual(r['failureStage'],'database')
        self.assertEqual(r['sqlFailures'],[{'slot':1,'phase':'READ','query':'qualification','category':'SQL_AUTHENTICATION_REFUSED'}])
        self.assertIsNone(r['candidate']);self.assertEqual(r['residuals'],[])
        self.assertEqual([x[0] for x in self.dispatched],['READ','NORMAL_CLOSEOUT','INDEPENDENT_CLOSEOUT'])

    def test_all_three_failures_have_distinct_reserved_phases(self):
        r=self.run_case({'READ':'FATAL:  28P01','NORMAL_CLOSEOUT':'ERROR:  42501','INDEPENDENT_CLOSEOUT':'PRIVATE_QSR_CANARY'})
        self.assertEqual([x['slot'] for x in r['sqlFailures']],[1,2,3])
        self.assertEqual([x['phase'] for x in r['sqlFailures']],['READ','NORMAL_CLOSEOUT','INDEPENDENT_CLOSEOUT'])
        self.assertEqual([x['category'] for x in r['sqlFailures']],['SQL_AUTHENTICATION_REFUSED','SQL_PERMISSION_REFUSED','SQL_ERROR_UNKNOWN'])
        self.assertEqual(r['residuals'],['CLOSEOUT_UNCONFIRMED','INDEPENDENT_UNCONFIRMED']);self.assertIsNone(r['candidate'])

    def test_normal_cleanup_failure_does_not_qualify(self):
        r=self.run_case({'NORMAL_CLOSEOUT':'ERROR:  42501'})
        self.assertIsNone(r['failure']);self.assertEqual(r['residuals'],['CLOSEOUT_UNCONFIRMED']);self.assertIsNone(r['candidate'])
        self.assertEqual(r['sqlFailures'],[{'slot':3,'phase':'NORMAL_CLOSEOUT','query':'closeout','category':'SQL_PERMISSION_REFUSED'}])

    def test_independent_failure_does_not_claim_containment(self):
        r=self.run_case({'INDEPENDENT_CLOSEOUT':'FATAL:  28P01'})
        self.assertIsNone(r['candidate']);self.assertEqual(r['residuals'],['INDEPENDENT_UNCONFIRMED'])
        self.assertEqual(r['sqlFailures'][0]['slot'],4);self.assertEqual(r['sqlFailures'][0]['phase'],'INDEPENDENT_CLOSEOUT')

    def test_malformed_json_is_bounded_validation_failure(self):
        r=self.run_case({'READ':{'script':"print('{invalid PRIVATE_QSR_CANARY')"}})
        self.assertEqual(r['failure'],'DATABASE_OUTPUT');self.assertEqual(r['sqlFailures'][0]['category'],'DATABASE_OUTPUT')
        self.assertIsNone(r['candidate'])

    def test_null_response_remains_rejected_by_existing_reducer(self):
        r=self.run_case({'READ':{'script':"print('null')"}})
        self.assertEqual(r['failure'],'DATABASE_OUTPUT');self.assertIsNone(r['candidate'])

    def test_missing_response_fields_remain_rejected(self):
        r=self.run_case({'READ':{'script':"print('{}')"}})
        self.assertEqual(r['failure'],'DATABASE_OUTPUT');self.assertIsNone(r['candidate'])

    def test_actual_combined_pipe_limit_preserves_cleanup(self):
        r=self.run_case({'READ':{'script':"import sys;sys.stdout.write('x'*40000);sys.stderr.write('y'*40000)"}})
        self.assertEqual(r['failure'],'PROCESS_OUTPUT_LIMIT');self.assertEqual(r['sqlFailures'][0]['category'],'PROCESS_OUTPUT_LIMIT')
        self.assertEqual(r['residuals'],[])

    def test_both_pipes_drained_without_deadlock(self):
        r=self.run_case({'READ':{'script':"import sys;sys.stdout.write('x'*8000);sys.stderr.write('ERROR:  42501');sys.exit(1)"}})
        self.assertEqual(r['failure'],'SQL_PERMISSION_REFUSED');self.assertEqual(r['residuals'],[])

    def test_timeout_category_and_independent_cleanup(self):
        original=launch.NativeIO._owned_run
        def bounded(obj,argv,env,deadline,**kw):return original(obj,argv,env,min(deadline,time.time()+2.2),**kw)
        with patch.object(launch.NativeIO,'_owned_run',bounded):
            r=self.run_case({'READ':{'script':'import time;time.sleep(10)'}})
        self.assertEqual(r['failure'],'PROCESS_TIMEOUT');self.assertEqual(r['sqlFailures'][0]['category'],'PROCESS_TIMEOUT')
        self.assertEqual(r['residuals'],[])

    def test_interruption_closes_process_and_keeps_failure(self):
        import signal
        original=subprocess.Popen;old=signal.signal(signal.SIGALRM,lambda *_:(_ for _ in ()).throw(KeyboardInterrupt()))
        def launch_with_alarm(*args,**kwargs):
            child=original(*args,**kwargs)
            if 'time.sleep(10)' in str(args):signal.setitimer(signal.ITIMER_REAL,.1)
            return child
        try:
            with patch.object(subprocess,'Popen',side_effect=launch_with_alarm):r=self.run_case({'READ':{'script':'import time;time.sleep(10)'}})
        finally:signal.setitimer(signal.ITIMER_REAL,0);signal.signal(signal.SIGALRM,old)
        self.assertEqual(r['failure'],'PROCESS_UNCONFIRMED');self.assertEqual(r['sqlFailures'][0]['category'],'PROCESS_UNCONFIRMED')
        self.assertEqual(r['residuals'],[])

    def test_wrong_command_capability_or_locale_refused_before_spawn(self):
        cap=self.cap();io=launch.QualificationIO(cap);argv=launch.qualification_sql_argv(launch.sql_contract()[0])
        for mutate in [lambda a:a+['extra'],lambda a:['foreign']+a[1:]]:
            with patch.object(subprocess,'Popen',side_effect=AssertionError('must not spawn')):
                with self.assertRaisesRegex(model.Stop,'DIAGNOSTIC_COMMAND'):io._owned_run(mutate(argv),{'LC_ALL':'C'},io.clock()+5,sql_diagnostic=True)
        with patch.object(subprocess,'Popen',side_effect=AssertionError('must not spawn')):
            with self.assertRaisesRegex(model.Stop,'DIAGNOSTIC_COMMAND'):io._owned_run(argv,{},io.clock()+5,sql_diagnostic=True)
            cleanup=launch.QualificationIO(cap,True)
            with self.assertRaisesRegex(model.Stop,'DIAGNOSTIC_COMMAND'):cleanup._owned_run(argv,{'LC_ALL':'C'},io.clock()+5,sql_diagnostic=True)
            io.capability=object()
            with self.assertRaisesRegex(model.Stop,'DIAGNOSTIC_COMMAND'):io._owned_run(argv,{'LC_ALL':'C'},io.clock()+5,sql_diagnostic=True)

    def test_pre_reservation_refusal_never_fabricates_sql_failure(self):
        cap=self.cap();io=launch.QualificationIO(cap,True)
        with patch.object(subprocess,'Popen',side_effect=AssertionError('must not spawn')):
            with self.assertRaisesRegex(model.Stop,'CLOSEOUT_ONLY'):io.sql(launch.sql_contract()[0],'synthetic',self.case.now+5)
        self.assertEqual(cap.sql_failures,[]);self.assertIsNone(cap.sql_slot)

    def test_cleanup_restart_only_records_its_own_attempt(self):
        cap=self.seed()
        for _ in range(3):launch.reserve_qualification_sql(self.root,cap.plan['operationId'])
        transport,child=self.transport(cap,{'INDEPENDENT_CLOSEOUT':'ERROR:  42501'})
        # The fresh recovery owns a cleanup transport; no old work diagnostic is reconstructed.
        original_init=launch.QualificationIO.__init__
        def init(obj,cap,cleanup_only=False):
            original_init(obj,cap,cleanup_only);obj.clock=time.time;self.active=obj;self.clients.append(obj)
        with patch.object(launch.QualificationIO,'__init__',init),patch.object(launch,'hidden_password',return_value='SYNTHETIC_QSR_PASSWORD'),patch.object(subprocess,'Popen',side_effect=child):
            r=launch.recover_current_external(cap)
        self.assertEqual(r['sqlFailures'],[{'slot':4,'phase':'INDEPENDENT_CLOSEOUT','query':'closeout','category':'SQL_PERMISSION_REFUSED'}])
        self.assertIn('OWNED_PROCESS_HISTORY_UNKNOWN',r['residuals']);self.assertIn('SESSIONS_UNCONFIRMED',r['residuals']);self.assertIsNone(r['candidate'])
        self.assertTrue(all(not c.children for c in self.clients))
        with self.assertRaisesRegex(model.Stop,'INDEPENDENT_CLOSEOUT_CONSUMED'):launch.recover_current_external(cap)
        self.assertEqual(len(self.dispatched),1)

    def test_safe_projection_rejects_arbitrary_exception_details(self):
        for error in [ValueError('PRIVATE_QSR_CANARY'),model.Stop('PRIVATE_QSR_CANARY'),model.Stop(None),model.Stop('SQL_AUTHENTICATION_REFUSED','PRIVATE')]:
            self.assertEqual(launch.qualification_sql_failure(error),'SQL_ERROR_UNKNOWN')
        self.assertEqual(launch.qualification_sql_failure(model.Stop('PROCESS_TIMEOUT')),'PROCESS_TIMEOUT')

    def test_connection_failure_category_through_actual_sql_process(self):
        r=self.run_case({'READ':'ERROR:  08006'})
        self.assertEqual(r['failure'],'SQL_CONNECTION_REFUSED');self.assertEqual(r['residuals'],[])

    def test_tls_failure_category_through_actual_sql_process(self):
        r=self.run_case({'READ':'psql: error: connection to server at "synthetic", port 5432 failed: SSL error: certificate verify failed: synthetic'})
        self.assertEqual(r['failure'],'SQL_TLS_REFUSED');self.assertEqual(r['residuals'],[])

    def test_dns_failure_category_through_actual_sql_process(self):
        r=self.run_case({'READ':'psql: error: could not translate host name "synthetic" to address: nodename unknown'})
        self.assertEqual(r['failure'],'SQL_NAME_RESOLUTION_REFUSED');self.assertEqual(r['residuals'],[])

    def test_connection_timeout_category_through_actual_sql_process(self):
        r=self.run_case({'READ':'psql: error: connection to server at "synthetic", port 5432 failed: timeout expired'})
        self.assertEqual(r['failure'],'SQL_CONNECTION_TIMEOUT');self.assertEqual(r['residuals'],[])

    def test_multiline_error_is_unknown_without_canary_retention(self):
        r=self.run_case({'READ':'FATAL:  28P01\nPRIVATE_QSR_CANARY'})
        self.assertEqual(r['failure'],'SQL_ERROR_UNKNOWN');self.assertEqual(r['residuals'],[])

    def test_sessions_present_diagnostic_keeps_cleanup_residual(self):
        r=self.run_case({'NORMAL_CLOSEOUT':{'script':"print('{\"sessionsAbsent\":false}')"}})
        self.assertEqual(r['residuals'],['CLOSEOUT_UNCONFIRMED']);self.assertIsNone(r['candidate'])
        self.assertEqual(r['sqlFailures'][0]['category'],'SQL_SESSIONS_PRESENT')

    def test_invalid_independent_session_shape_is_safe_unknown(self):
        r=self.run_case({'INDEPENDENT_CLOSEOUT':{'script':"print('{\"sessionsAbsent\":null}')"}})
        self.assertEqual(r['residuals'],['INDEPENDENT_UNCONFIRMED']);self.assertIsNone(r['candidate'])
        self.assertEqual(r['sqlFailures'][0]['category'],'SQL_OUTPUT_UNKNOWN')
