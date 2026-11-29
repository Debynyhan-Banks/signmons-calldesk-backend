"""Deployment-only composition of existing renderer, role parser and retirement seams."""
import copy
import importlib.util
import os
import sys
import time
from types import SimpleNamespace
import contract as c
import transport as t
import deployment
from launch import Operation


def modules():
    binding=t.load('p08-key-correction-20261110/binding.py','sa1_lifecycle_binding')
    base,sha=binding.base()
    restore=t.load('p08-restoration-local-20261028/source/restore.py','sa1_lifecycle_restore')
    binding.apply_restore(restore,base)
    legacy=t.load('p08-restoration-local-20261028/source/legacy/controller.py','sa1_lifecycle_legacy')
    return restore,legacy,base,sha


def native_modules():
    old=list(sys.path)
    try:
        sys.path.insert(0,str(c.APP/'p08-native-entry-local-20261101/source'))
        entry=t.load('p08-native-entry-local-20261101/source/entry.py','sa1_lifecycle_entry')
        io=t.load('p08-native-entry-local-20261101/source/native_io.py','sa1_lifecycle_native_io')
        return entry,io
    finally:sys.path[:]=old


def permissions(restore):
    return {'project':['run.services.get','run.services.update','run.revisions.get','run.revisions.list','serviceusage.services.use'],
            'identity':['iam.serviceAccounts.get','iam.serviceAccounts.enable','iam.serviceAccounts.disable','iam.serviceAccounts.actAs'],
            **{'secret:'+n:['secretmanager.secrets.getIamPolicy','secretmanager.secrets.setIamPolicy',
                           'secretmanager.versions.get','secretmanager.versions.enable','secretmanager.versions.disable'] for n in restore.POLICIES}}


def rows(restore,p):return restore.operations({**p,'iam':[]})


def descriptors(p):
    restore,legacy,base,sha=modules();r=p['resources'];restore.CANDIDATE=r['release']['revision'];restore.IMAGE=r['release']['image']
    qualify=p['stage']=='DEPLOY_QUALIFY';v={'sessions':{'kind':'sql','descriptor':'EXISTING_NATIVE_SESSION_ABSENCE'}}
    for i,(kind,name) in enumerate(rows(restore,p)):
        key=f'r{i:02d}'
        if kind=='role':
            # Actual ACL source is loaded only when composing the stage; inventory binds the fixed projection name.
            v[key+'_read']={'kind':'sql','descriptor':'EXISTING_LIFECYCLE_ROLE_PROJECTION'}
        else:
            if kind=='identity':args=['iam','service-accounts','describe',name,'--project=signmons','--format=json(email,disabled)']
            elif kind=='version':args=['secrets','versions','describe',base['stripeVersion'] if name.endswith('stripe-secret-key') else '1','--secret='+name,'--project=signmons','--format=json(state)']
            elif kind=='secretBinding':args=['secrets','get-iam-policy',name,'--project=signmons','--format=json']
            elif kind=='tag':args=['run','services','describe','signmons-calldesk-staging','--project=signmons','--region=us-east5','--format=json(status.traffic)']
            else:raise c.Stop('LIFECYCLE_RESOURCE')
            v[key+'_read']={'kind':'cli','args':args}
        if not qualify:
            for enable in (True,False):
                if kind=='tag' and enable:continue
                action=key+('_enable' if enable else '_disable')
                v[action]=({'kind':'sql','descriptor':'EXISTING_ROLE_ACTIVATE' if enable else 'EXISTING_ROLE_RETIRE'} if kind=='role'
                           else {'kind':'cli','args':restore.command(p,kind,name,enable)+['--format=json']})
    v['revisions']={'kind':'cli','args':['run','revisions','list','--service=signmons-calldesk-staging','--project=signmons','--region=us-east5','--format=json(metadata.name)']}
    if not qualify:
        args,kw,env,origin=deployment.render_inventory(r['release'],base,r['returnUrl'])
        v['deploy']={'kind':'cli','args':args+['--format=json']}
        v['deployed_service']={'kind':'cli','args':['run','services','describe','signmons-calldesk-staging','--project=signmons','--region=us-east5','--format=json']}
        v['deployed_revision']={'kind':'cli','args':['run','revisions','describe',r['release']['revision'],'--project=signmons','--region=us-east5','--format=json']}
        for name in ('liveness','readiness'):v['health_'+name]={'kind':'https','descriptor':origin+'/health/'+name}
    return v


class StageCapability:
    """NativeIO receives this stage's real gates; no authentication capability is constructed."""
    def __init__(self,operation,restore,legacy):
        self.operation=operation;self.external=(operation.p['execution']=='EXTERNAL' and type(operation.ports) is t.NativeTransport)
        c.need(self.external,'NATIVE_STAGE_AUTHORITY')
        self.plan=operation.p;self.mode=operation.mode;self.modules={'restore':restore};self.clock=operation.clock
        self.e={'database':{'host':legacy.DB_HOST,'port':5432,'database':legacy.DB_NAME,'user':legacy.DB_ADMIN}}
        self.active=None;self.input_end=None
    def gate(self,cleanup=False):
        end=self.operation.gate(cleanup)
        if self.input_end is not None:
            end=min(end,self.input_end);c.need(self.clock()<end,'HIDDEN_INPUT_DEADLINE')
        return end
    def spend(self,kind,cleanup=False):
        c.need(self.active is not None and self.active[0]==kind and self.active[1] is cleanup,'NATIVE_DISPATCH_RESERVATION')
        return self.gate(cleanup)


class StageIO:
    def __init__(self,composition):
        self.co=composition;self.op=composition.op;self.native=self.op.ports
        self.cap=StageCapability(self.op,composition.restore,composition.legacy)
        _,io_module=native_modules();outer=self
        class OwnedSQL(io_module.NativeIO):
            def credentials(self):
                if not self.password:
                    end=self.cap.gate(self.cleanup)
                    # The original hidden-input seam keeps its phase guard. Reserve the
                    # actual remaining cleanup branch before it can consume the window.
                    reserve=cleanup_seconds(outer.co,outer.op.j) if self.cleanup and outer.op.p['stage']=='DEPLOY' else 8
                    self.cap.input_end=min(end-reserve,self.cap.clock()+120)
                    try:return super().credentials()
                    finally:self.cap.input_end=None
                return super().credentials()
            def _run(self,argv,kind,input_bytes=None,extra=None):
                c.need(kind=='sql' and input_bytes in {q.encode() for q in self.allowed_sql},'DEPLOY_SQL_SCOPE')
                db=self.cap.e['database'];expected=[self.legacy.PSQL,'-X','-q','-A','-t','-v','ON_ERROR_STOP=1',
                       '-h',db['host'],'-p',str(db['port']),'-U',db['user'],'-d',db['database']]
                c.need(argv==expected and type(extra) is dict and set(extra)=={'PGPASSWORD','PGSSLMODE','PGSSLROOTCERT','PGCONNECT_TIMEOUT','PGAPPNAME','PGOPTIONS'}
                       and extra['PGSSLMODE']=='verify-full' and extra['PGSSLROOTCERT']=='/etc/ssl/cert.pem'
                       and extra['PGCONNECT_TIMEOUT']=='5' and extra['PGAPPNAME']=='p08-runtime-'+self.cap.plan['operationId']
                       and extra['PGOPTIONS']=='-c statement_timeout=5000 -c lock_timeout=2000','DEPLOY_SQL_VECTOR')
                end=self.cap.spend('sql',self.cleanup);env=outer.native.environment();env.update(extra)
                try:
                    raw=t.owned_process(argv,time.monotonic()+min(8,end-outer.op.clock()),env,65536,input_bytes)
                    self.cap.gate(self.cleanup);return raw.decode('utf-8','strict').strip()
                finally:env.pop('PGPASSWORD',None)
            def ensure_owner(self):
                self.cap.gate(self.cleanup);c.need(outer.native.owner_token,'OWNER_TOKEN_UNAVAILABLE');self.token=outer.native.owner_token
            def child(self,*a,**kw):raise c.Stop('DEPLOY_CHILD_REFUSED')
            def https(self,*a,**kw):raise c.Stop('DEPLOY_GENERIC_HTTP_REFUSED')
            def cli(self,*a,**kw):raise c.Stop('DEPLOY_GENERIC_CLI_REFUSED')
        self.io=OwnedSQL(self.cap)
        if self.op.p['stage']=='DEPLOY_QUALIFY':self.io.allowed_sql={composition.acl.lifecycle_role_query()}
        self.io.allowed_sql.add(composition.sql['sessions'])
    def dispatch(self,name,variables,end,cleanup):
        c.need(variables=={} and name in self.co.sql,'DEPLOY_SQL_VECTOR')
        self.io.cleanup=cleanup;self.cap.active=('sql',cleanup)
        try:return self.io.sql(self.co.sql[name],end)
        finally:self.cap.active=None
    def http(self,name,variables,deadline):
        c.need(name in ('health_liveness','health_readiness') and variables=={} and self.op.mode=='run','DEPLOY_HEALTH_SCOPE')
        url=self.op.p['inventory'][name]['descriptor']
        status,headers,raw=t.bounded_http('GET',url,None,{},deadline,65536)
        c.need(status==200,'DEPLOY_HEALTH_REFUSED');return '200'
    def clear(self):self.io.clear();self.cap.active=None


class Composition:
    def __init__(self,op):
        self.op=op;self.restore,self.legacy,self.base,self.base_sha=modules()
        r=op.p['resources'];self.restore.CANDIDATE=r['release']['revision'];self.restore.IMAGE=r['release']['image']
        self.resources=rows(self.restore,op.p);self.cleanup=False;entry,io=native_modules();self.acl=io.load_acl()
        cap=SimpleNamespace(e={'database':{'database':self.legacy.DB_NAME,'user':self.legacy.DB_ADMIN}})
        parent=self
        class Adapter(self.restore.NativeAdapter):
            role=entry.RuntimeAdapter.role
            def readback(self,kind,name,enabled,p,deadline):
                if kind=='role':return entry.RuntimeAdapter.readback(self,kind,name,enabled,p,deadline)
                return super().readback(kind,name,enabled,p,deadline)
            def authenticate(self,*a,**kw):raise c.Stop('DEPLOY_AUTH_REFUSED')
            def close_authentication(self,*a,**kw):raise c.Stop('DEPLOY_AUTH_REFUSED')
        self.adapter=Adapter(self.legacy,'',runner=self.cloud,sql=self.query,clock=op.clock)
        self.adapter.cap=cap;self.adapter.acl=self.acl;self.adapter.p=op.p
        self.adapter.q={'roleAclSha256':r.get('roleAclSha256')}
        self.sql={'sessions':("BEGIN TRANSACTION READ ONLY; SELECT json_build_object('sessionsAbsent',"
            "NOT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name='p08-runtime-"+
            op.p['operationId']+"' AND pid<>pg_backend_pid()))::text; ROLLBACK;")}
        for i,(kind,name) in enumerate(self.resources):
            if kind=='role':
                self.sql[f'r{i:02d}_read']=self.acl.lifecycle_role_query()
                if op.p['stage']=='DEPLOY':
                    self.sql[f'r{i:02d}_enable']=self.restore.role_sql(True,op.p['window']['workEnd'])
                    self.sql[f'r{i:02d}_disable']=self.restore.role_sql(False)
        if op.p['execution']=='EXTERNAL':op.ports.stage_io=StageIO(self)
        reader=getattr(op.ports,'receipt_reader',None) if op.p['execution']=='PROOF_ONLY' else None
        self.renderer=deployment.Deployment(r['release'],self.base,self.base_sha,r['returnUrl'],self.deploy_cloud,self.health,reader)
    def invoke(self,name):return self.op.call(name,cleanup=self.cleanup)
    def cloud(self,args,deadline):
        candidates=[k for k,d in self.op.p['inventory'].items() if d['kind']=='cli' and d.get('args') in (args,args+['--format=json'])]
        c.need(len(candidates)==1,'DEPLOY_CLI_SCOPE');value=self.invoke(candidates[0])
        if args[:3]==['iam','service-accounts','describe']:
            c.need(type(value) is dict and set(value)=={'email','disabled'} and type(value['disabled']) is bool,'DEPLOY_IDENTITY_OUTPUT')
        return value
    def query(self,text,deadline):
        candidates=[k for k,q in self.sql.items() if text==q]
        c.need(len(candidates)==1,'DEPLOY_SQL_SCOPE');return self.invoke(candidates[0])
    def deploy_cloud(self,args,kwargs):
        c.need(kwargs in ({'timeout':300},{'json_out':True}),'DEPLOY_RENDER_KWARGS')
        return self.cloud(args,self.op.gate(self.cleanup))
    def health(self,args,kwargs):
        for key in ('health_liveness','health_readiness'):
            expected=['/usr/bin/curl','-sS','-o','/dev/null','-w','%{http_code}','--max-time','20',self.op.p['inventory'].get(key,{}).get('descriptor')]
            if args==expected and kwargs=={'timeout':30}:return self.invoke(key)
        raise c.Stop('DEPLOY_HEALTH_VECTOR')
    def environment_digest(self):
        return c.digest(deployment.render_inventory(self.op.p['resources']['release'],self.base,self.op.p['resources']['returnUrl'])[2])
    def close_sessions(self):
        self.cleanup=True
        raw=self.invoke('sessions');value=c.strict_json(raw)
        c.need(type(value) is dict and set(value)=={'sessionsAbsent'} and value['sessionsAbsent'] is True,'SQL_SESSION_CLOSEOUT_UNKNOWN')
    def read(self,i,enabled=False):
        kind,name=self.resources[i]
        return self.adapter.readback(kind,name,enabled,self.op.p,self.op.gate(self.cleanup)) is True
    def retired_preflight(self,qualifying=False):
        values=self.invoke('revisions');c.need(type(values) is list and len(values)<=1000,'DEPLOY_REVISIONS')
        names=[]
        for row in values:
            c.need(type(row) is dict and set(row)=={'metadata'} and type(row['metadata']) is dict and set(row['metadata'])=={'name'}
                   and c.matches(r'signmons-calldesk-staging-[a-z0-9-]+',row['metadata']['name']),'DEPLOY_REVISION_LIST');names.append(row['metadata']['name'])
        c.need(len(names)==len(set(names)) and self.restore.CANDIDATE not in names,'DEPLOY_REVISION_EXISTS')
        role=self.adapter.role(self.op.gate());sha=c.digest(role['acl'])
        c.need(role['login'] is False and role['limit']==0 and role['expired'] is True and role['sessions']==0,'DEPLOY_ROLE_NOT_RETIRED')
        if qualifying:self.adapter.q={'roleAclSha256':sha}
        else:c.need(sha==self.op.p['resources']['roleAclSha256'] and self.environment_digest()==self.op.p['resources']['runtimeEnvironmentSha256'],'DEPLOY_QUALIFICATION_DRIFT')
        for i,(kind,name) in enumerate(self.resources):
            if kind!='role':c.need(self.read(i),'DEPLOY_PREREQUISITE')
        return sha


class DeploymentLifecycle(Operation):
    def __init__(self,*a,**kw):
        super().__init__(*a,**kw);c.need(self.p['stage']=='DEPLOY','DEPLOY_STAGE');self.co=Composition(self)
    def owner(self,cleanup=False):
        c.need(self.call('owner',cleanup=cleanup)==[{'account':c.OWNER,'status':'ACTIVE'}],'DEPLOY_OWNER')
        c.need(self.call('owner_token',cleanup=cleanup)=={'ready':True},'DEPLOY_TOKEN')
        coverage=self.call('cache',cleanup=cleanup)
        c.need(type(coverage) is dict and set(coverage)=={'horizonVerified'} and coverage['horizonVerified'] is True,'OWNER_CREDENTIAL_HORIZON')
    def run(self):
        try:
            self.start({'intents':[],'uncertain':[],'deployed':False,'deployAcknowledged':False,'readyObserved':False,'failure':None})
            try:
                self.owner();self.co.retired_preflight()
                c.need(self.clock()<self.times['cutoff'],'DEPLOY_ACTIVATION_CUTOFF')
                for i,(kind,name) in enumerate(self.co.resources):
                    if kind=='tag':continue
                    self.j['intents'].append(i);self.save()
                    try:self.co.adapter.change(kind,name,True,self.p,self.gate())
                    except BaseException:self.j['uncertain'].append(i);raise
                    c.need(self.co.read(i,True),'DEPLOY_ACTIVATION_UNCONFIRMED')
                self.wait(420);self.j['deployed']=True;self.save()
                self.co.renderer.deploy();self.j['deployAcknowledged']=True;self.save()
                self.co.renderer.readback();self.j['readyObserved']=True;self.save()
            except (KeyboardInterrupt,Exception) as error:
                self.j['failure']='INTERRUPTED' if isinstance(error,KeyboardInterrupt) else 'DEPLOY_OUTCOME_UNKNOWN'
                try:self.save()
                except BaseException:self.persistence=False
            return self.cleanup()
        finally:self.close()
    def cleanup(self):
        self.phase_end=None;self.co.cleanup=True;residual=[]
        if self.j['deployed'] and not self.j['deployAcknowledged']:residual.append('LATE_DEPLOYMENT_UNKNOWN')
        order={'role':0,'tag':1,'secretBinding':2,'version':3,'identity':4}
        for i,(kind,name) in sorted(enumerate(self.co.resources),key=lambda row:order[row[1][0]]):
            absent=self.root/f'retire-{i:02d}-absent.json';attempt=self.root/f'retire-{i:02d}-attempt.json'
            checked=self.root/f'retire-{i:02d}-check.json';proof={'operationId':self.p['operationId'],'ordinal':i}
            owned=i in self.j['intents'] or kind=='tag' and self.j['deployed']
            try:
                prior=checked.exists()
                for marker in (absent,attempt,checked):
                    if marker.exists():c.need(self.read(marker)==proof,'RETIRE_MARKER')
                if not prior:self.reserve(checked,proof)
                if self.co.read(i):
                    if not absent.exists():self.reserve(absent,proof)
                else:
                    c.need(owned and not prior and not absent.exists() and not attempt.exists(),'RETIRE_OWNERSHIP')
                    self.reserve(attempt,proof)
                    self.co.adapter.change(kind,name,False,self.p,self.gate(True))
                    c.need(self.co.read(i),'RETIRE_UNCONFIRMED')
                    self.reserve(absent,proof)
                c.need(i not in self.j['uncertain'],'LATE_ACTIVATION_UNKNOWN')
            except (KeyboardInterrupt,Exception):residual.append('RESOURCE_'+str(i)+'_RETIREMENT_UNKNOWN')
        if not self.persistence:residual.append('JOURNAL_PERSISTENCE_UNKNOWN')
        try:self.co.close_sessions()
        except (KeyboardInterrupt,Exception):residual.append('SQL_SESSION_CLOSEOUT_UNKNOWN')
        good=not residual and self.j['readyObserved'] and self.j['failure'] is None
        return self.finish({'version':2,'status':('DEPLOYED_RETIRED' if self.mode=='closeout' else 'DEPLOY_AWAITING_INDEPENDENT') if good else 'DEPLOY_UNCONFIRMED',
             'sourceCommit':c.APPLICATION_SOURCE,'archiveSha256':c.APPLICATION_ARCHIVE,'image':self.p['resources']['release']['image'],
             'revision':self.p['resources']['release']['revision'],'scopeSha256':c.digest(self.p['resources']['release']['scope']),
             'buildReceiptSha256':self.p['resources']['release']['buildReceipt']['sha256'],
             'readyObserved':self.j['readyObserved'],'independentRetirementVerified':self.mode=='closeout' and not residual,
             'residuals':residual,'failure':self.j['failure']})
    def closeout(self):
        try:
            self.resume();c.need(set(self.j)=={'operationId','planSha256','intents','uncertain','deployed','deployAcknowledged','readyObserved','failure'},'DEPLOY_JOURNAL')
            for name in ('intents','uncertain'):
                c.need(type(self.j[name]) is list and len(self.j[name])==len(set(self.j[name])) and
                       all(type(i) is int and 0<=i<len(self.co.resources) and self.co.resources[i][0]!='tag' for i in self.j[name]),'DEPLOY_JOURNAL')
            c.need(set(self.j['uncertain'])<=set(self.j['intents']) and all(type(self.j[k]) is bool for k in ('deployed','deployAcknowledged','readyObserved'))
                   and self.j['failure'] in (None,'INTERRUPTED','DEPLOY_OUTCOME_UNKNOWN'),'DEPLOY_JOURNAL')
            required=cleanup_seconds(self.co,self.j)+sum(t.call_seconds(n,self.p['inventory'][n],True) for n in ('owner','owner_token','cache'))
            c.need(self.clock()+required<self.gate(True),'INDEPENDENT_BRANCH_TIME')
            self.owner(True);return self.cleanup()
        finally:self.close()
    def adoption_receipt(self,independent_reference=None):
        c.need(self.p['execution']=='EXTERNAL' and type(self.ports) is t.NativeTransport,'PROOF_NOT_ADOPTABLE')
        result=self.read(self.root/'independent-result.json')
        c.need(result['operationId']==self.p['operationId'] and result['status']=='DEPLOYED_RETIRED' and
               result['execution']=='EXTERNAL' and result['independent'] is True and result['residuals']==[],'DEPLOY_ADOPTION')
        payload={k:result[k] for k in ('version','operationId','execution','status','sourceCommit','archiveSha256','image','revision',
                                      'scopeSha256','buildReceiptSha256','readyObserved','independentRetirementVerified')}
        if independent_reference is None:return payload
        ref=c.receipt_reference(independent_reference);raw=c.read_receipt(ref)
        c.need(c.digest(raw)==ref['sha256'] and c.strict_json(raw)=={'version':2,'operationId':self.p['operationId'],
               'execution':'EXTERNAL','status':'INDEPENDENTLY_VERIFIED','evidenceSha256':c.digest(payload)},'DEPLOY_CLOSEOUT_RECEIPT')
        return payload|{'independentCloseout':ref}


def cleanup_seconds(composition,journal):
    """Worst remaining branch from actual descriptors; missing/uncertain markers only reserve more."""
    op=composition.op;seconds=8  # Existing session-absence projection.
    for i,(kind,name) in enumerate(composition.resources):
        key=f'r{i:02d}';read=t.call_seconds(key+'_read',op.p['inventory'][key+'_read'],True)
        seconds+=read
        owned=i in journal['intents'] or kind=='tag' and journal['deployed']
        if owned and not (op.root/f'retire-{i:02d}-absent.json').exists() and not (op.root/f'retire-{i:02d}-attempt.json').exists():
            seconds+=t.call_seconds(key+'_disable',op.p['inventory'][key+'_disable'],True)+read
    return seconds
