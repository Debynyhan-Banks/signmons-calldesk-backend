"""Stage-local authority, durable ownership and shared normal/independent budgets."""
import copy
import fcntl
import os
from pathlib import Path
import signal
import stat
import threading
import time
import contract as c


class Operation:
    def __init__(self,plan,ports,root,clock=time.time,monotonic=time.monotonic,pause=time.sleep,mode='run'):
        import transport as t
        self.p=copy.deepcopy(plan);self.times=t.validate_plan(self.p)
        proof=self.p['execution']=='PROOF_ONLY'
        c.need((proof and getattr(ports,'proof',False) is True) or
               (not proof and type(ports) is t.NativeTransport and ports.p==self.p and ports.mode==mode
                and clock is time.time and monotonic is time.monotonic and pause is time.sleep),'BUILD_PORT_AUTHORITY')
        c.need(mode in ('run','closeout'),'OPERATION_MODE')
        self.ports,self.clock,self.monotonic,self.pause,self.mode=ports,clock,monotonic,pause,mode
        self.disk=t.load('p08-key-correction-20261110/correction.py','sa1_private_storage')
        self.root=self.disk.private_root(root)
        if not proof:c.need(self.root==canonical_root(self.p),'BUILD_CANONICAL_ROOT')
        self.lock=None;self.release_lock=None;self.j=None;self.last=self.origin=clock();self.mono_start=monotonic()
        self.phase_end=None;self.persistence=True;self.previous_handlers={};self.counts=dict.fromkeys(self.p['limits'],0)
        self.named={};self.calls=0;self.cache_phases=set()
        for ordinal,path in enumerate(sorted(self.root.glob('call-*.json')),1):
            c.need(path.name==f'call-{ordinal:04d}.json','CALL_LEDGER_ORDER');row=self.read(path)
            c.need(type(row) is dict and set(row)=={'operationId','planSha256','name','kind','cleanup','variablesSha256'}
                 and row['operationId']==self.p['operationId'] and row['planSha256']==c.digest(self.p)
                 and row['name'] in self.p['inventory'] and row['kind']==self.p['inventory'][row['name']]['kind']
                 and type(row['cleanup']) is bool and c.matches(c.DIGEST,row['variablesSha256']),'CALL_LEDGER')
            if row['kind']=='cache':
                c.need(row['cleanup'] not in self.cache_phases,'CACHE_LEDGER_PHASE')
                self.cache_phases.add(row['cleanup'])
            self.counts[row['kind']]+=1;self.named[row['name']]=self.named.get(row['name'],0)+1;self.calls+=1
        c.need(all(self.counts[k]<=self.p['limits'][k] for k in self.counts),'CALL_LEDGER_LIMIT')
        if not proof:
            c.need(getattr(ports,'operation',None) is None,'NATIVE_OPERATION_REBIND')
            ports.operation=self
    def read(self,path):
        c.need(not path.is_symlink() and stat.S_IMODE(path.stat().st_mode)==0o600 and path.stat().st_uid==os.getuid(),'PRIVATE_RECORD')
        return c.strict_json(c.local_bytes(path))
    def reserve(self,path,value):
        self.disk.reserve(path,value);fd=os.open(self.root,os.O_RDONLY)
        try:os.fsync(fd)
        finally:os.close(fd)
    def save(self):
        try:self.disk.atomic(self.root/'journal.json',self.j)
        except BaseException:self.persistence=False;raise
    def lock_entry(self):
        if self.p['execution']=='EXTERNAL':
            self.release_lock=os.open('/private/tmp/signmons-sa1-release.lock',os.O_WRONLY|os.O_CREAT|os.O_NOFOLLOW,0o600)
            try:
                st=os.fstat(self.release_lock)
                c.need(stat.S_ISREG(st.st_mode) and st.st_uid==os.getuid() and stat.S_IMODE(st.st_mode)==0o600,'RELEASE_LOCK')
                fcntl.flock(self.release_lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            except BaseException:os.close(self.release_lock);self.release_lock=None;raise c.Stop('RELEASE_RUNNING') from None
        self.lock=os.open(self.root/'entry.lock',os.O_WRONLY|os.O_CREAT|os.O_NOFOLLOW,0o600)
        try:fcntl.flock(self.lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BaseException:os.close(self.lock);self.lock=None;raise c.Stop('BUILD_RUNNING') from None
    def unlock(self):
        if self.lock is not None:os.close(self.lock);self.lock=None
        if self.release_lock is not None:os.close(self.release_lock);self.release_lock=None
    def signals(self):
        if threading.current_thread() is threading.main_thread():
            def interrupt(*args):raise KeyboardInterrupt()
            for s in (signal.SIGINT,signal.SIGTERM):self.previous_handlers[s]=signal.signal(s,interrupt)
    def restore_signals(self):
        for s,old in self.previous_handlers.items():signal.signal(s,old)
        self.previous_handlers.clear()
    def gate(self,cleanup=False):
        now=self.clock();elapsed=self.monotonic()-self.mono_start
        c.need(now>=self.last and elapsed>=0 and now-self.origin<=elapsed+2,'BUILD_CLOCK');self.last=now
        end=self.times[('cleanupEnd' if self.mode=='closeout' else 'normalEnd') if cleanup else 'workEnd']
        if self.phase_end is not None:end=min(end,self.phase_end)
        c.need(self.times['start']<=now<end and elapsed<end-self.origin,'BUILD_DEADLINE')
        return end
    def wait(self,seconds,cleanup=False):
        c.need(type(seconds) in (int,float) and seconds>=0,'WAIT_SCOPE')
        c.need(self.clock()+seconds<self.gate(cleanup),'WAIT_DEADLINE')
        self.pause(seconds);self.gate(cleanup)
    def require_preflight(self):
        # A generic Operation cannot supply Build evidence.
        raise c.Stop('BUILD_PREFLIGHT_REQUIRED')

    def call(self,name,variables=None,cleanup=False):
        c.need(name in self.p['inventory'],'BUILD_VECTOR');end=self.gate(cleanup)
        if self.p['stage'] == 'BUILD' and (name.endswith('_add') or name in ('build_token', 'upload', 'submit')):
            c.need(not cleanup, 'CLEANUP_MUTATION_SCOPE')
            self.require_preflight()
        from transport import BUILD_POLLS, BUILD_RESERVE
        kind=self.p['inventory'][name]['kind'];reserved={'BUILD':BUILD_RESERVE,'DEPLOY':{'cli':60,'https':4,'sql':8,'cache':1}}.get(self.p['stage'],{})
        c.need(self.counts[kind]<self.p['limits'][kind]-(0 if cleanup else reserved.get(kind,0)),'BUILD_CALL_LIMIT')
        if kind=='cache':
            c.need(cleanup==(self.mode=='closeout') and cleanup not in self.cache_phases,'CACHE_PHASE_CONSUMED')
        if name=='owner_refresh':c.need(not cleanup and self.mode=='run','REFRESH_FORWARD_ONLY')
        one=name in ('owner_refresh','upload','submit','build_token','cancel','deploy') or name.endswith(('_add','_remove','_enable','_disable'))
        if one:c.need(self.named.get(name,0)==0,'MUTATION_CONSUMED')
        if name=='poll':c.need(self.named.get(name,0)<BUILD_POLLS + (12 if cleanup else 0),'POLL_LIMIT')
        if name=='reconcile':c.need(self.named.get(name,0)<3,'RECONCILE_LIMIT')
        self.calls+=1;variables=variables or {}
        self.reserve(self.root/f'call-{self.calls:04d}.json',{'operationId':self.p['operationId'],'planSha256':c.digest(self.p),
                     'name':name,'kind':kind,'cleanup':cleanup,'variablesSha256':c.digest(variables)})
        if kind=='cache':self.cache_phases.add(cleanup)
        self.counts[kind]+=1;self.named[name]=self.named.get(name,0)+1
        self.dispatch_reservation=(self.calls,name,c.digest(variables),cleanup)
        try:value=self.ports.call(name,variables,end,cleanup)
        finally:self.dispatch_reservation=None
        self.gate(cleanup);return value
    def require_owner_permissions(self, sets):
        for kind,permissions in sets.items():
            raw=self.call('owner_permissions',{'kind':kind})
            keys=({'permissions'},{'permissions','kind'}) if kind=='bucket' else ({'permissions'},)
            c.need(type(raw) is dict and set(raw) in keys and
                   ('kind' not in raw or raw['kind']=='storage#testIamPermissionsResponse') and
                   type(raw['permissions']) is list and
                   all(type(p) is str for p in raw['permissions']) and
                   sorted(raw['permissions'])==sorted(permissions),'QUALIFY_EFFECTIVE_PERMISSION')

    def start(self,initial):
        self.lock_entry();self.signals();self.gate()
        c.need(self.clock()<self.times['cutoff'],'BUILD_START_CUTOFF')
        proof={'operationId':self.p['operationId'],'planSha256':c.digest(self.p)}
        self.reserve(self.root/'attempt.json',proof);self.j={**proof,**initial};self.save()
    def resume(self):
        self.lock_entry();self.signals();self.gate(True)
        proof={'operationId':self.p['operationId'],'planSha256':c.digest(self.p)}
        c.need(self.read(self.root/'attempt.json')==proof,'BUILD_ATTEMPT_BINDING')
        self.reserve(self.root/'independent-attempt.json',proof);self.j=self.read(self.root/'journal.json')
        c.need(type(self.j) is dict and all(self.j.get(k)==v for k,v in proof.items()),'JOURNAL_SCOPE')
    def finish(self,result):
        result={**result,'operationId':self.p['operationId'],'execution':self.p['execution'],
                'independent':self.mode=='closeout','calls':self.calls,'counts':dict(self.counts)}
        try:self.disk.atomic(self.root/('independent-result.json' if self.mode=='closeout' else 'result.json'),result)
        except BaseException:result['status']='PERSISTENCE_UNKNOWN';result['residuals'].append('RESULT_PERSISTENCE_UNKNOWN')
        return result
    def close(self):
        try:self.ports.close()
        finally:self.restore_signals();self.unlock()


def canonical_root(p):
    return Path('/private/tmp/signmons-sa1-'+p['stage'].lower().replace('_','-')+'-'+p['operationId'])


def validate(p,stage):
    import transport as t
    c.need(stage in ('BUILD_QUALIFY','BUILD','BUILD_CLOSEOUT','DEPLOY_QUALIFY','DEPLOY','DEPLOY_CLOSEOUT'),'LAUNCH_STAGE')
    mode='closeout' if stage.endswith('_CLOSEOUT') else 'run'
    c.need(p['stage']==stage.removesuffix('_CLOSEOUT'),'LAUNCH_STAGE_BINDING')
    return t.validate_plan(p),mode


def execute(p,stage,*,ports=None,root=None,clock=time.time,monotonic=time.monotonic,pause=time.sleep):
    """No inferred mode, fallback, credential reuse or automatic chaining."""
    import transport as t
    _,mode=validate(p,stage)
    if p['execution']=='EXTERNAL':
        c.need(ports is None and root is None and clock is time.time and monotonic is time.monotonic and pause is time.sleep,'NATIVE_INJECTION')
        ports=t.NativeTransport(p,mode);root=canonical_root(p)
        if mode=='run':root.mkdir(mode=0o700)
    else:c.need(ports is not None and getattr(ports,'proof',False) is True and root is not None,'PROOF_PORTS')
    if p['stage']=='BUILD':
        from build import Build
        obj=Build(p,ports,root,clock,monotonic,pause,mode)
    elif p['stage']=='DEPLOY':
        from lifecycle import DeploymentLifecycle
        obj=DeploymentLifecycle(p,ports,root,clock,monotonic,pause,mode)
    else:
        from qualification import BuildQualification,DeploymentQualification
        obj=(BuildQualification if p['stage']=='BUILD_QUALIFY' else DeploymentQualification)(p,ports,root,clock,monotonic,pause,mode)
    try:return obj.run() if mode=='run' else obj.closeout()
    finally:obj.close()


def purge(p,root,clock=time.time):
    """Only approved local artifacts, after admission closes and with exclusive ownership."""
    import transport as t
    times=t.validate_plan(p);root=Path(root)
    c.need(root==canonical_root(p) and times['cutoff']<clock()<times['purgeEnd'],'PURGE_WINDOW')
    disk=t.load('p08-key-correction-20261110/correction.py','sa1_purge_storage');disk.private_root(root)
    fd=os.open(root/'entry.lock',os.O_WRONLY|os.O_NOFOLLOW)
    try:
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        expected={'operationId':p['operationId'],'planSha256':c.digest(p)}
        c.need(c.strict_json(c.local_bytes(root/'attempt.json'))==expected,'PURGE_OWNERSHIP')
        names={x.name for x in root.iterdir()}
        allowed={'bucket-grant.json','entry.lock','attempt.json','journal.json','independent-attempt.json','result.json','independent-result.json',
                 'journal.tmp','result.tmp','independent-result.tmp'}
        c.need(all(n in allowed or c.matches(r'call-[0-9]{4}\.json',n) or c.matches(r'(bucket|repository|project)-(absent|cleanup-check|remove-attempt)\.json',n) or
                   c.matches(r'retire-[0-9]{2}-(attempt|absent|check)\.json',n) for n in names),'PURGE_INVENTORY')
        for x in root.iterdir():c.need(x.is_file() and not x.is_symlink() and stat.S_IMODE(x.stat().st_mode)==0o600 and x.stat().st_uid==os.getuid(),'PURGE_FILE')
        for x in root.iterdir():x.unlink()
        root.rmdir();c.need(clock()<times['purgeEnd'],'PURGE_LATE')
    finally:os.close(fd)
