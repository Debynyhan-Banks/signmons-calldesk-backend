"""Exact SA1 stage transport. No native operation is reachable without committed authority."""
import copy
import datetime as dt
import importlib.util
import math
import os
from pathlib import Path
import re
import selectors
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import contract as c
from contract import need, strict_json
import artifact

GCLOUD='/opt/homebrew/bin/gcloud'
PYTHON='/opt/homebrew/Cellar/python@3.14/3.14.2/Frameworks/Python.framework/Versions/3.14/bin/python3.14'
IDENTITY='signmons-build@signmons.iam.gserviceaccount.com'
MEMBER='serviceAccount:'+IDENTITY
BUCKET='gs://signmons_cloudbuild'
REPOSITORY_ROLE='roles/artifactregistry.writer'
GRANTS=(('bucket','roles/storage.objectViewer'),('repository',REPOSITORY_ROLE),('project','roles/logging.logWriter'))
QUOTA_ROLE='projects/signmons/roles/SignmonsBuildQuotaUse'
QUOTA_PERMISSION='serviceusage.services.use'
PROJECT_PIN='37d4aa0f46ca5b8f0b81b1148bda235a0f4a9a424b6b4638ec993d889563be54'
ACCOUNT_PIN='b5b458d1f327360fc7582a069f7c7e0cd37bd60a1706269ddf30945d602a0b5c'
EXPLANATION_FIELDS=('overallAccessState,accessTuple(principal,fullResourceName,permission,'
                    'conditionContext(request(receiveTime))),allowPolicyExplanation(allowAccessState),'
                    'denyPolicyExplanation(denyAccessState,permissionDeniable)')
SOURCE=c.APPLICATION_SOURCE
ARCHIVE=c.APPLICATION_ARCHIVE
CONFIG='7a0fb42b31a1ab26a419ed4f109f36464e881d0c6bfaa42d014366dcb48ba5c5'
REPOSITORY='projects/signmons/locations/us-east5/repositories/signmons'
SERVICES=('cloudbuild.googleapis.com','storage.googleapis.com','artifactregistry.googleapis.com','logging.googleapis.com',
          'iam.googleapis.com','iamcredentials.googleapis.com','serviceusage.googleapis.com')
PERMISSIONS={
 'project':['cloudbuild.builds.create','cloudbuild.builds.get','cloudbuild.builds.list','cloudbuild.builds.update',
            'resourcemanager.projects.getIamPolicy','resourcemanager.projects.setIamPolicy','serviceusage.services.use'],
 'bucket':['storage.buckets.get','storage.buckets.getIamPolicy','storage.buckets.setIamPolicy','storage.objects.create','storage.objects.get'],
 'repository':['artifactregistry.repositories.get','artifactregistry.repositories.getIamPolicy','artifactregistry.repositories.setIamPolicy',
               'artifactregistry.dockerimages.get','artifactregistry.tags.list','artifactregistry.tags.get'],
 'identity':['iam.serviceAccounts.get','iam.serviceAccounts.actAs','iam.serviceAccounts.getAccessToken']}


def load(relative,name):
    spec=importlib.util.spec_from_file_location(name,c.APP/relative);m=importlib.util.module_from_spec(spec)
    old=list(sys.path)
    try:
        sys.path.insert(0,str((c.APP/relative).parent));spec.loader.exec_module(m);return m
    finally:sys.path[:]=old


def billing_digest(value):
    # Existing billing authority pins UTF-8 bytes; project pins remain canonical JSON.
    need(c.matches(r'billingAccounts/[0-9A-F]{6}-[0-9A-F]{6}-[0-9A-F]{6}',value),'BILLING_ACCOUNT_SHAPE')
    return c.digest(value.encode('utf-8'))


def target(p):return p['resources'].get('targetOperationId',p['operationId'])


BUCKET_ROLE = dict(GRANTS)['bucket']
BUCKET_RESOURCE = 'projects/_/buckets/signmons_cloudbuild'
BUCKET_IAM_URL = 'https://storage.googleapis.com/storage/v1/b/signmons_cloudbuild/iam'


def bucket_stamp(policy, *, content_only=False):
    """Validate the Storage response before projecting set-valued fields for comparison."""
    from build import policy_membership
    need(type(policy) is dict and set(policy) == {'kind','resourceId','version','etag','bindings'}
         and policy['kind'] == 'storage#policy' and policy['resourceId'] == BUCKET_RESOURCE
         and type(policy['version']) is int and policy['version'] in (1, 3)
         and c.matches(r'[!-~]{1,1024}', policy['etag']), 'BUCKET_POLICY_SHAPE')
    policy_membership({'bindings': policy['bindings']}, BUCKET_ROLE)
    normalized = []
    seen = set()
    for row in policy['bindings']:
        condition = row.get('condition')
        key = (row['role'], c.canonical(condition))
        members = row['members']
        need(row['role'].strip() and '_withcond_' not in row['role'] and key not in seen and
             members and all(member.strip() for member in members) and len(members) == len(set(members)),
             'BUCKET_BINDING')
        if condition is not None:
            need(policy['version'] == 3 and 'location' not in condition and
                 condition['title'].strip() and condition['expression'].strip(), 'BUCKET_CONDITION')
        seen.add(key)
        normalized.append(dict(row, members=sorted(members)))
    value = dict(policy, bindings=sorted(normalized, key=c.canonical))
    if content_only:
        del value['etag']
    return c.digest(value)


def bucket_edit(before, removing):
    """Only add or invert the unconditioned member, preserving every other row."""
    from build import policy_membership
    bucket_stamp(before)
    state = policy_membership({'bindings': before['bindings']}, BUCKET_ROLE)
    need(state == ('EXACT' if removing else 'ABSENT'), 'BUCKET_POLICY_MEMBERSHIP')
    result = copy.deepcopy(before)
    rows = result['bindings']
    row = next((r for r in rows if r['role'] == BUCKET_ROLE and 'condition' not in r), None)
    if removing:
        row['members'].remove(MEMBER)
        if not row['members']:
            rows.remove(row)
    elif row is None:
        rows.append({'role': BUCKET_ROLE, 'members': [MEMBER]})
    else:
        row['members'].append(MEMBER)
    return result


def repository_policy_bindings(policy):
    from build import policy_membership
    need(type(policy) is dict and set(policy) <= {'bindings', 'etag', 'version'}, 'REPOSITORY_POLICY_SHAPE')
    policy_membership(policy, REPOSITORY_ROLE)
    need(bool(policy.get('etag', '').strip()), 'REPOSITORY_POLICY_ETAG')
    bindings = policy.get('bindings', [])
    need(all('_withcond_' not in row['role'] for row in bindings) and
         (policy.get('version') == 3 or not any('condition' in row for row in bindings)),
         'REPOSITORY_POLICY_VERSION')
    return sorted((dict(row, members=sorted(row['members'])) for row in bindings), key=c.canonical)


def repository_policy_digest(policy):
    bindings = repository_policy_bindings(policy)
    return c.digest({'etag': policy['etag'], 'bindings': bindings})


def vectors(p):
    """Descriptors are compared exactly before native construction; not executable prefixes."""
    stage=p['stage']; build=stage.startswith('BUILD'); qualify=stage.endswith('_QUALIFY')
    v={'owner':{'kind':'cli','args':['auth','list','--filter=status:ACTIVE','--format=json(account,status)']},
       'owner_token':{'kind':'cli','args':['auth','print-access-token','--account='+c.OWNER]},
       'project':{'kind':'cli','args':['projects','describe','signmons','--format=json(projectId,projectNumber,lifecycleState)']},
       'billing':{'kind':'cli','args':['billing','projects','describe','signmons','--format=json(projectId,billingEnabled,billingAccountName)']},
       'billing_account':{'kind':'cli','args':['billing','accounts','describe','<OBSERVED_BILLING>','--format=json(open)']}}
    v['cache']={'kind':'cache','descriptor':'EXISTING_OWNER_HORIZON_ONLY'}
    if build:
        v.update({'identity':{'kind':'cli','args':['iam','service-accounts','describe',IDENTITY,'--project=signmons','--format=json(email,disabled)']},
          'bucket':{'kind':'cli','args':['storage','buckets','describe',BUCKET,'--raw','--format=json']},
          'repository':{'kind':'cli','args':['artifacts','repositories','describe','signmons','--location=us-east5','--project=signmons','--format=json']},
          'tags':{'kind':'cli','args':['artifacts','docker','tags','list',c.IMAGE_PREFIX,'--project=signmons','--format=json(tag,version)']}})
        names=['object_absence','repository_policy']
        if qualify:
            v['bucket_policy']={'kind':'cli','args':['storage','buckets','get-iam-policy',BUCKET,'--format=json']}
            v['project_policy']={'kind':'cli','args':['projects','get-iam-policy','signmons','--format=json']}
            names += ['services','owner_permissions','registry_metadata','registry_config_redirect']
        else:
            v['owner_refresh']={'kind':'cli','args':['config','config-helper','--account='+c.OWNER,
                                '--min-expiry=3570s','--format=json','--quiet','--verbosity=none']}
            v['quota_role']={'kind':'cli','args':['iam','roles','describe','SignmonsBuildQuotaUse',
                             '--project=signmons','--format=json']}
            v['quota_account']={'kind':'cli','args':['iam','service-accounts','describe',IDENTITY,
                                '--project=signmons','--format=json(name,projectId,email,uniqueId,disabled)']}
            names += ['owner_permissions','bucket_policy','bucket_add','bucket_remove']
            names += ['quota_service','quota_explanation','project_policy','project_add','project_remove']
            names += ['repository_add','repository_remove','upload','source','build_token','principal_permissions','principal_source','submit','poll','reconcile','cancel','registry']
    else:
        from lifecycle import descriptors
        v.update(descriptors(p))
        names=['services','owner_permissions'] if qualify else []
    for name in names:v[name]={'kind':'https','descriptor':'SA1_V2_'+name.upper()}
    return v


# Cleanup: at most 14 provider calls (12 polls, one early reconciliation and
# cancel, or fewer polls after late reconciliation), bucket 4, repo 5, project 4.
BUILD_RESERVE = {'cli':12, 'https':28, 'cache':1}
# Allocate one request per owner resource without borrowing from either cleanup.
BUILD_POLLS = 164
BUILD_POLL_SPAN = 1336
BUILD_SETTLE = 420


def validate_plan(p):
    times=c.validate_stage(p)
    need(p['inventory']==vectors(p),'BUILD_INVENTORY')
    # Conservative whole-stage branches, including both closeouts; narrower packets must still cover them.
    minimum={'BUILD_QUALIFY':{'cli':12,'https':24,'sql':0,'cache':1},
             # Forward includes the four owner tests, all polls and final provenance reads.
             'BUILD':{k: n + BUILD_RESERVE.get(k, 0) for k, n in
                      {'cli':16, 'https':24 + len(PERMISSIONS) + BUILD_POLLS, 'sql':0, 'cache':1}.items()},
             'DEPLOY_QUALIFY':{'cli':21,'https':13,'sql':2,'cache':1},
             'DEPLOY':{'cli':118,'https':2,'sql':9,'cache':2}}[p['stage']]
    need(all(p['limits'][k]>=n for k,n in minimum.items()),'STAGE_BRANCH_BUDGET')
    return times


def call_seconds(name,descriptor,cleanup=False):
    kind=descriptor['kind'];args=descriptor.get('args',[])
    if name=='deploy':return 300
    if name.startswith('health_'):return 20
    iam=(name.endswith(('_add','_remove')) or
         args[:3] in (['iam','service-accounts','enable'],['iam','service-accounts','disable']) or
         args[:2] in (['secrets','add-iam-policy-binding'],['secrets','remove-iam-policy-binding']) or
         args[:3]==['run','services','update-traffic'])
    if name in ('owner_refresh','owner_token','upload','submit','source','principal_source') or iam:return 30
    if kind=='https':return 10
    if kind=='cli' and cleanup and not name.endswith(('_enable','_disable')):return 6
    return 8


def authorize_native(p,mode):
    times=validate_plan(p)
    need(p['execution']=='EXTERNAL' and mode in ('run','closeout'),'BUILD_NATIVE_AUTHORITY')
    ref=c.receipt_reference(p['decision']);raw=c.read_receipt(ref);a=c.strict_json(raw)
    # The owner approves a conditional operation. Actual credential coverage and
    # effective permissions must be proven inside this attempt before any grant.
    review = {}
    if p['stage']=='BUILD':
        need(p['resources']['projectNumberSha256']==PROJECT_PIN,'BUILD_PROJECT_PIN')
        review={'coordinatedReview':{'visibility':'COMPLETE_ALLOW_DENY_NO_CONFLICT',
                'cleanup':'REQUIRE_VERIFICATION_BEFORE_GRANTS','cleanupAuthorityReviewed':True,
                'role':QUOTA_ROLE,'principal':MEMBER,
                'quotaStart':p['window']['start'],'quotaEnd':p['window']['purgeEnd'],
                'accountIdSha256':ACCOUNT_PIN,'ownerRefreshOnce':True}}
    need(c.digest(raw)==ref['sha256'] and c.canonical(a)==c.canonical({**review,'owner':'Debynyhan Banks','decision':'APPROVE_EXACT_SA1_'+p['stage'],
         'externalActionAuthorized':True,'operationId':p['operationId'],
         'scopeSha256':c.digest({k:v for k,v in p.items() if k!='decision'})}),'BUILD_OWNER_APPROVAL')
    manifest=c.verify_local()
    need(c.digest(c.local_bytes(c.HERE/'source-manifest.json'))==p['sourceManifestSha256'],'BUILD_SOURCE_MANIFEST')
    entries={str((c.HERE/n).relative_to(c.BACKEND)):h for n,h in manifest['files'].items()}
    entries.update({str((c.APP/n).relative_to(c.BACKEND)):h for n,h in manifest['reuse'].items()})
    entries[str((c.HERE/'source-manifest.json').relative_to(c.BACKEND))]=p['sourceManifestSha256']
    for relative,h in p['dependencyManifests'].items():
        path=c.APP/relative;need(c.digest(c.local_bytes(path))==h,'DEPENDENCY_MANIFEST_DRIFT')
        entries[str(path.relative_to(c.BACKEND))]=h
        dep=c.strict_json(path.read_bytes())
        for name,pin in dep.get('files',{}).items():entries[str((path.parent/name).relative_to(c.BACKEND))]=pin
        for name,pin in dep.get('lockedSources',{}).items():
            # Native paths are APP relative; qualifier has symbolic historical keys.
            if '/' in name:entries[str((c.APP/name).relative_to(c.BACKEND))]=pin
        for name,pin in dep.get('producerDependencies',{}).items():entries[str((c.APP/name).relative_to(c.BACKEND))]=pin
    for name,expected in entries.items():
        need(c.digest(c.local_bytes(c.BACKEND/name))==expected,'CURRENT_SOURCE_DRIFT')
        raw=subprocess.run(['/usr/bin/git','show',p['toolCommit']+':'+name],cwd=c.BACKEND,capture_output=True,timeout=5)
        need(raw.returncode==0 and c.digest(raw.stdout)==expected,'BUILD_COMMITTED_SOURCE')
    old=list(sys.path)
    try:
        sys.path[:0]=[str(c.APP/'p08-native-entry-local-20261101/source'),str(c.APP/'p08-https-output-category-local-20261029/source')]
        authority=load('p08-native-entry-local-20261101/source/authority.py','sa1_authority_guard');authority.verify_sources()
        q=load('p08-https-output-category-local-20261029/source/qualification_launch.py','sa1_qualification_guard')
        q.model.verify_local_manifest();q.model.verify_locked_sources()
    finally:sys.path[:]=old
    sdk=p['sdkReview']
    need(type(sdk) is dict and set(sdk)=={'files','exception'} and sdk['exception']=='EXACT_REVIEWED_SDK_REFRESH_CACHE_INTERNAL_RETRIES_ONLY'
         and type(sdk['files']) is dict and {GCLOUD,PYTHON}<=set(sdk['files']),'BUILD_SDK_REVIEW')
    expected=c.strict_json((c.APP/c.DEPENDENCY_MANIFESTS[0]).read_bytes())['sdkReview']['files']
    need(set(expected)<=set(sdk['files']),'SDK_REVIEW_CLOSURE')
    for name,pin in sdk['files'].items():
        need(Path(name).is_absolute() and c.matches(c.DIGEST,pin) and c.digest(Path(name).read_bytes())==pin,'BUILD_SDK_DRIFT')
    if not p['stage'].endswith('_QUALIFY'):
        ref=c.receipt_reference(p['qualification']);raw=c.read_receipt(ref)
        need(c.digest(raw)==ref['sha256'],'QUALIFICATION_DIGEST')
        c.qualification_receipt(p,c.strict_json(raw),times)
    if p['stage'].startswith('DEPLOY'):
        binding=load('p08-key-correction-20261110/binding.py','sa1_base_binding');base,sha=binding.base()
        c.validate_release(p['resources']['release'],base,sha,for_deployment=True)
    return times


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):return None


def bounded_http(method,url,body,headers,deadline,limit=1048576):
    """One request, no proxy/redirect/retry; disposal shares the absolute deadline."""
    acl=load('p08-narrow-access-check-local-20261101/source/access_check.py','sa1_http_deadline')
    remaining=deadline-time.monotonic();need(remaining>0,'HTTP_DEADLINE')
    response=None
    try:
        with acl.http_deadline(max(.001,remaining-min(1,remaining/2))):
            request=urllib.request.Request(url,data=body,headers=headers,method=method)
            opener=urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect())
            try:response=opener.open(request,timeout=remaining)
            except urllib.error.HTTPError as error:response=error
            raw=response.read(limit+1);need(len(raw)<=limit,'HTTP_OUTPUT_LIMIT')
            return response.code,{k.lower():v for k,v in response.headers.items()},raw
    except (OSError,TimeoutError,ValueError):raise c.Stop('HTTP_UNCONFIRMED') from None
    finally:
        if response is not None:
            left=deadline-time.monotonic();need(left>0,'HTTP_CLOSEOUT_UNKNOWN')
            with acl.http_deadline(left):response.close()
        need(time.monotonic()<=deadline,'HTTP_DEADLINE')


class NativeTransport:
    proof=False
    def __init__(self,p,mode='run'):
        self.p=copy.deepcopy(p);self.mode=mode;self.times=authorize_native(self.p,mode)
        self.owner_token='';self.build_token='';self.password='';self.context={};self.closed=False
        self.last=time.time();self.origin=self.last;self.mono=time.monotonic();self.stage_io=None
        self.counts={k:0 for k in p['limits']}
        self.operation=None;self.active=None
        self.upload_bytes=None
        if p['stage']=='BUILD' and mode=='run':
            self.upload_bytes,pins=artifact.prepared_upload(p['operationId'],p['resources']['resolvedInputs'])
            need(pins==p['resources']['upload'],'UPLOAD_DRIFT')
    def environment(self):
        env={k:v for k,v in os.environ.items() if not k.startswith(('PG','CLOUDSDK_','GOOGLE_','GCLOUD_')) and k!='DATABASE_URL'}
        env.update({'CLOUDSDK_CORE_DISABLE_PROMPTS':'true','CLOUDSDK_CORE_DISABLE_FILE_LOGGING':'true',
          'CLOUDSDK_CORE_LOG_HTTP':'false','CLOUDSDK_CORE_ACCOUNT':c.OWNER,'CLOUDSDK_CORE_PROJECT':'signmons','CLOUDSDK_PYTHON':PYTHON})
        return env
    def clock_gate(self,end):
        now=time.time();need(not self.closed and now>=self.last and now-self.origin<=time.monotonic()-self.mono+2
                            and self.times['start']<=now<end,'NATIVE_CLOCK');self.last=now;return now
    def call(self,name,variables,deadline,cleanup=False):
        op=self.operation
        need(op is not None and getattr(op,'dispatch_reservation',None)==(op.calls,name,c.digest(variables),cleanup)
             and self.active is None,'NATIVE_UNRESERVED_DISPATCH')
        expected={'generation'} if name in ('source','principal_source','submit') else {'buildId'} if name in ('poll','cancel') else \
                 {'kind'} if name in ('owner_permissions','principal_permissions') else {'service'} if name=='services' else \
                 {'image','step'} if name in ('registry_metadata','registry_config_redirect') else set()
        need(type(variables) is dict and set(variables)==expected,'NATIVE_VARIABLE_SCOPE')
        self.active=(name,variables)
        try:return self._dispatch(name,variables,deadline,cleanup)
        finally:self.active=None
    def _dispatch(self,name,variables,deadline,cleanup=False):
        need(self.active==(name,variables),'NATIVE_UNRESERVED_DISPATCH')
        need(name in self.p['inventory'],'BUILD_VECTOR')
        need(self.mode!='closeout' or cleanup,'CLOSEOUT_FORWARD_REFUSED')
        if cleanup:need(name not in ('owner_permissions','owner_refresh','upload','submit','build_token','deploy') and not name.endswith(('_add','_enable')),'CLEANUP_MUTATION_SCOPE')
        end=min(deadline,self.times['cleanupEnd' if cleanup else 'workEnd']);now=self.clock_gate(end)
        d=self.p['inventory'][name];kind=d['kind'];need(self.counts[kind]<self.p['limits'][kind],'NATIVE_LIMIT')
        self.counts[kind]+=1
        seconds=call_seconds(name,d,cleanup)
        absolute=time.monotonic()+min(seconds,end-now)
        if kind=='cli':
            args=list(d['args'])
            args=[x.replace('<OBSERVED_BILLING>',self.context.get('billing','')).replace('<OBSERVED_PROJECT_NUMBER>',self.context.get('number','')) for x in args]
            need(not ('<OBSERVED_' in ''.join(args)) and (name!='billing_account' or self.context.get('billing')),'CLI_CONTEXT')
            if name in ('owner_token','owner_refresh'):
                restore=load('p08-restoration-local-20261028/source/restore.py','sa1_environment');restore.local_environment_gate()
            if name=='owner_refresh':
                owned_process([GCLOUD,*args],absolute,self.environment(),discard_output=True)
                value={'completed':True}
            else:
                raw=owned_process([GCLOUD,*args],absolute,self.environment())
                if name!='owner_token':value=c.strict_json(raw)
            if name=='owner_token':
                token=raw.decode('utf-8','strict').strip();need(c.matches(r'[A-Za-z0-9._~+/=-]{20,4096}',token),'TOKEN_SHAPE')
                self.owner_token=token;value={'ready':True}
            if name=='project':
                number=value.get('projectNumber');need(c.matches(r'[1-9][0-9]{5,24}',number) and
                    c.digest(number)==self.p['resources']['projectNumberSha256'],'PROJECT_NUMBER');self.context['number']=number
            if name=='billing':
                account=value.get('billingAccountName');need(billing_digest(account)==self.p['resources']['billingAccountSha256'],'BILLING_ACCOUNT');self.context['billing']=account.split('/')[1]
        elif kind=='cache':
            load('p08-restoration-local-20261028/source/restore.py','sa1_cache_environment').local_environment_gate()
            acl=load('p08-narrow-access-check-local-20261101/source/access_check.py','sa1_cache')
            with acl.http_deadline(min(8,end-now)):
                cached=acl.read_cached_token(acl.CONFIG_ROOT,self.times['purgeEnd'])
            if not self.p['stage'].endswith('_QUALIFY'):
                need(bool(self.owner_token) and cached==self.owner_token,'OWNER_TOKEN_CACHE_MISMATCH')
            self.owner_token=cached;cached=None
            value={'horizonVerified':True}
        elif kind=='https':value=self.http_call(name,variables,absolute,cleanup=cleanup)
        else:
            need(self.stage_io is not None,'DEPLOY_IO_UNBOUND')
            value=self.stage_io.dispatch(name,variables,end,cleanup)
        self.clock_gate(end);return value
    def _request(self,method,url,body,deadline,principal='owner',raw=False,allow_absent=False,headers=None):
        need(self.active is not None and not self.closed,'NATIVE_UNRESERVED_HTTP')
        need(principal in ('owner','build','public'),'HTTP_PRINCIPAL')
        hs=dict(headers or {})
        if principal!='public':
            token=self.owner_token if principal=='owner' else self.build_token
            need(token and urllib.parse.urlsplit(url).hostname in ('storage.googleapis.com','cloudbuild.googleapis.com',
                 'artifactregistry.googleapis.com','cloudresourcemanager.googleapis.com','iam.googleapis.com',
                 'iamcredentials.googleapis.com','serviceusage.googleapis.com','policytroubleshooter.googleapis.com','secretmanager.googleapis.com','run.googleapis.com'),'HTTP_AUTH_HOST')
            hs.update({'Authorization':'Bearer '+token,'x-goog-user-project':'signmons'})
        if isinstance(body,dict):body=c.canonical(body).encode();hs['Content-Type']='application/json'
        status,response_headers,data=bounded_http(method,url,body,hs,deadline)
        if allow_absent and status==404:return {'absent':True}
        need(200<=status<300,'HTTP_REFUSED')
        return data if raw else c.strict_json(data)
    def repository_iam(self, name, deadline, cleanup):
        from build import policy_membership
        url = 'https://artifactregistry.googleapis.com/v1/' + REPOSITORY
        snapshot = self.context.pop('repository_policy', None)
        if name == 'repository_policy':
            policy = self._request('GET', url + ':getIamPolicy?options.requestedPolicyVersion=3', None, deadline)
            repository_policy_bindings(policy)
            if self.p['stage'] == 'BUILD':
                self.context['repository_policy'] = (cleanup, copy.deepcopy(policy))
            return policy

        removing = name == 'repository_remove'
        need(self.p['stage'] == 'BUILD' and snapshot is not None and snapshot[0] == cleanup == removing,
             'REPOSITORY_POLICY_SNAPSHOT')
        policy = snapshot[1]
        need(policy_membership(policy, REPOSITORY_ROLE) == ('EXACT' if removing else 'ABSENT'),
             'REPOSITORY_POLICY_MEMBERSHIP')
        bindings = policy.setdefault('bindings', [])
        target_rows = [row for row in bindings if row['role'] == REPOSITORY_ROLE and 'condition' not in row]
        need(len(target_rows) <= 1, 'REPOSITORY_POLICY_DUPLICATE')
        if removing:
            entry = target_rows[0]
            need(entry['members'].count(MEMBER) == 1, 'REPOSITORY_POLICY_DUPLICATE')
            entry['members'].remove(MEMBER)
            if not entry['members']:
                bindings.remove(entry)
        elif target_rows:
            target_rows[0]['members'].append(MEMBER)
        else:
            bindings.append({'role': REPOSITORY_ROLE, 'members': [MEMBER]})
        policy['version'] = 3
        expected = repository_policy_bindings(policy)
        result = self._request('POST', url + ':setIamPolicy', {'policy': policy}, deadline)
        need(repository_policy_bindings(result) == expected, 'REPOSITORY_POLICY_READBACK')
        return {'policySha256': repository_policy_digest(result)}

    def bucket_iam(self, name, deadline, cleanup):
        need(self.p['stage'] == 'BUILD', 'BUCKET_STAGE')
        snapshot = self.context.pop('bucket_policy', None)
        if name == 'bucket_policy':
            policy = self._request('GET', BUCKET_IAM_URL+'?optionsRequestedPolicyVersion=3', None, deadline)
            bucket_stamp(policy)
            self.context['bucket_policy'] = (cleanup, copy.deepcopy(policy))
            return policy

        removing = name == 'bucket_remove'
        need(snapshot and snapshot[0] == cleanup == removing, 'BUCKET_POLICY_SNAPSHOT')
        before = snapshot[1]
        journal = self.operation.j
        key = 'bucketGrantSha256' if removing else 'bucketBeforeSha256'
        need(journal.get(key) == bucket_stamp(before), 'BUCKET_POLICY_CHANGED')
        expected = bucket_edit(before, removing)
        restored = expected if removing else before
        need(bucket_stamp(restored, content_only=True) == journal.get('bucketContentSha256'), 'BUCKET_INVERSE')
        # Storage takes a policy directly. Its etag guards the read-to-write interval.
        body = {k: expected[k] for k in ('bindings', 'version', 'etag')}
        return self._request('PUT', BUCKET_IAM_URL, body, deadline)

    def project_iam(self, name, deadline, cleanup):
        from build import project_stamp, project_edit
        url = 'https://cloudresourcemanager.googleapis.com/v1/projects/signmons:'
        snapshot = self.context.pop('project_policy', None)
        need(self.p['stage']=='BUILD', 'PROJECT_STAGE')
        if name == 'project_policy':
            policy = self._request('POST', url+'getIamPolicy', {'options':{'requestedPolicyVersion':3}}, deadline)
            project_stamp(policy)
            self.context['project_policy'] = (cleanup, copy.deepcopy(policy))
            return policy
        removing = name == 'project_remove'
        need(snapshot and snapshot[0] == cleanup == removing, 'PROJECT_POLICY_SNAPSHOT')
        before = snapshot[1]
        key = 'projectGrantSha256' if removing else 'projectBeforeSha256'
        need(self.operation.j.get(key) == project_stamp(before), 'PROJECT_POLICY_CHANGED')
        policy = project_edit(before, self.p, removing)
        return self._request('POST', url+'setIamPolicy',
                             {'policy':policy,'updateMask':'bindings,etag'}, deadline)

    def quota_read(self, name, deadline):
        number = self.context['number']
        need(self.p['stage']=='BUILD' and c.digest(number)==PROJECT_PIN,'BUILD_PROJECT_PIN')
        if name=='quota_service':
            service='projects/'+number+'/services/policytroubleshooter.googleapis.com'
            result=self._request('GET','https://serviceusage.googleapis.com/v1/'+service+'?fields=name,state',None,deadline)
            need(result=={'name':service,'state':'ENABLED'},'QUOTA_SERVICE')
            return {'enabled':True}
        when=dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        target={'principal':IDENTITY,'permission':QUOTA_PERMISSION,
                'fullResourceName':'//cloudresourcemanager.googleapis.com/projects/'+number,
                'conditionContext':{'request':{'receiveTime':when}}}
        result=self._request('POST','https://policytroubleshooter.googleapis.com/v3/iam:troubleshoot',
                             {'accessTuple':target},deadline,headers={'X-Goog-FieldMask':EXPLANATION_FIELDS})
        expected={'accessTuple':target,'overallAccessState':'CANNOT_ACCESS',
                  'allowPolicyExplanation':{'allowAccessState':'ALLOW_ACCESS_STATE_NOT_GRANTED'},
                  'denyPolicyExplanation':{'denyAccessState':'DENY_ACCESS_STATE_NOT_DENIED','permissionDeniable':True}}
        need(c.canonical(result)==c.canonical(expected),'QUOTA_ACCESS_UNKNOWN')
        return {'state':'MISSING_ALLOW_NO_DENY'}

    def http_call(self,name,v,deadline,*,cleanup=False):
        need(self.active==(name,v),'NATIVE_UNRESERVED_HTTP')
        if name in ('bucket_policy','bucket_add','bucket_remove'):
            return self.bucket_iam(name, deadline, cleanup)
        if name in ('project_policy','project_add','project_remove'):
            return self.project_iam(name, deadline, cleanup)
        if name in ('quota_service','quota_explanation'):
            return self.quota_read(name, deadline)
        if name in ('repository_policy', 'repository_add', 'repository_remove'):
            return self.repository_iam(name, deadline, cleanup)
        p=self.p;r=p['resources'];op=target(p);quote=urllib.parse.quote
        obj=artifact.object_name(op);base='https://cloudbuild.googleapis.com/v1/projects/signmons/locations/global/builds'
        storage='https://storage.googleapis.com/storage/v1/b/signmons_cloudbuild/o/'+quote(obj,safe='')
        if name=='object_absence':return self._request('GET',storage+'?fields=bucket,name,generation',None,deadline,allow_absent=True)
        if name=='upload':
            data=self.upload_bytes
            need(type(data) is bytes and len(data)==r['upload']['bytes'] and c.digest(data)==r['upload']['sha256'],'UPLOAD_DRIFT')
            return self._request('POST','https://storage.googleapis.com/upload/storage/v1/b/signmons_cloudbuild/o?uploadType=media&ifGenerationMatch=0&name='+quote(obj,safe=''),data,deadline,headers={'Content-Type':'application/gzip'})
        if name in ('source','principal_source'):
            generation=v.get('generation');need(c.matches(r'[1-9][0-9]{0,24}',generation),'SOURCE_GENERATION')
            return self._request('GET',storage+'?alt=media&generation='+generation,None,deadline,
                                'build' if name=='principal_source' else 'owner',raw=True)
        if name=='build_token':
            value=self._request('POST','https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/'+IDENTITY+':generateAccessToken',
                               {'scope':['https://www.googleapis.com/auth/cloud-platform'],'lifetime':'600s'},deadline)
            need(type(value) is dict and set(value)=={'accessToken','expireTime'} and
                 c.matches(r'[A-Za-z0-9._~+/=-]{20,4096}',value['accessToken']),'BUILD_TOKEN')
            try:expiry=dt.datetime.fromisoformat(value['expireTime'].replace('Z','+00:00')).timestamp()
            except Exception:raise c.Stop('BUILD_TOKEN_EXPIRY') from None
            need(time.time()+60<expiry<=time.time()+602,'BUILD_TOKEN_EXPIRY');self.build_token=value['accessToken']
            return {'principal':IDENTITY,'expiresAt':expiry}
        if name=='submit':
            generation=v.get('generation');need(c.matches(r'[1-9][0-9]{0,24}',generation),'SOURCE_GENERATION')
            body=artifact.build_request(p['operationId'],r['resolvedInputs'],generation)
            need(c.digest(artifact.build_request(p['operationId'],r['resolvedInputs']))==r['upload']['templateSha256'],'BUILD_TEMPLATE')
            return self._request('POST',base+'?projectId=signmons',body,deadline)
        if name in ('poll','cancel'):
            bid=v.get('buildId');need(c.matches(c.UUID,bid),'BUILD_RETURNED_ID')
            return self._request('POST' if name=='cancel' else 'GET',base+'/'+bid+(':cancel' if name=='cancel' else ''),
                 {'projectId':'signmons','id':bid} if name=='cancel' else None,deadline)
        if name=='reconcile':
            filter_text='tags="sa1-'+op.replace('-','')+'" AND createTime>="'+p['window']['start']+'" AND createTime<="'+p['window']['workEnd']+'"'
            return self._request('GET',base+'?'+urllib.parse.urlencode({'projectId':'signmons','pageSize':2,'filter':filter_text}),None,deadline)
        if name=='registry':
            tag='sa1-'+op.replace('-','');url='https://artifactregistry.googleapis.com/v1/'+REPOSITORY+'/packages/signmons-calldesk-backend/tags/'+tag
            return self._request('GET',url,None,deadline)
        if name=='services':
            service=v.get('service');allowed=SERVICES+(('run.googleapis.com','secretmanager.googleapis.com') if p['stage'].startswith('DEPLOY') else ())
            need(service in allowed and self.context.get('number'),'SERVICE_SCOPE')
            return self._request('GET','https://serviceusage.googleapis.com/v1/projects/'+self.context['number']+'/services/'+service+'?fields=name,state',None,deadline)
        if name in ('owner_permissions','principal_permissions'):
            principal='build' if name=='principal_permissions' else 'owner';kind=v.get('kind')
            if principal=='build':
                sets={'repository':['artifactregistry.repositories.uploadArtifacts','artifactregistry.repositories.downloadArtifacts'],
                      'project':['logging.logEntries.create','serviceusage.services.use']}
            elif p['stage'].startswith('DEPLOY'):
                from lifecycle import modules,permissions
                sets=permissions(modules()[0])
            else:sets=PERMISSIONS
            need(kind in sets,'PERMISSION_SCOPE');permissions=sets[kind]
            urls={'project':'https://cloudresourcemanager.googleapis.com/v1/projects/signmons:testIamPermissions',
                  'repository':'https://artifactregistry.googleapis.com/v1/'+REPOSITORY+':testIamPermissions',
                  'identity':'https://iam.googleapis.com/v1/projects/-/serviceAccounts/'+IDENTITY+':testIamPermissions'}
            if p['stage'].startswith('DEPLOY'):
                from lifecycle import modules
                restore=modules()[0]
                urls['identity']='https://iam.googleapis.com/v1/projects/-/serviceAccounts/'+restore.IDENTITY+':testIamPermissions'
                if kind.startswith('secret:'):urls[kind]='https://secretmanager.googleapis.com/v1/projects/signmons/secrets/'+kind.removeprefix('secret:')+':testIamPermissions'
            if kind=='bucket':
                return self._request('GET','https://storage.googleapis.com/storage/v1/b/signmons_cloudbuild/iam/testPermissions?'+urllib.parse.urlencode({'permissions':permissions},doseq=True),None,deadline,principal)
            return self._request('POST',urls[kind],{'permissions':permissions},deadline,principal)
        if name in ('registry_metadata', 'registry_config_redirect'):
            need((name == 'registry_config_redirect') == (v.get('step') == 'config_redirect'), 'REGISTRY_VECTOR')
            from qualification import registry_exchange
            return registry_exchange(self,v,deadline)
        if self.stage_io is not None:return self.stage_io.http(name,v,deadline)
        raise c.Stop('HTTP_VECTOR')
    def close(self):
        if self.stage_io is not None:self.stage_io.clear()
        self.owner_token=self.build_token=self.password='';self.upload_bytes=None;self.context.clear();self.closed=True


def owned_process(argv, deadline, env, limit=1048576, input_bytes=None, *, discard_output=False):
    """Bound stdout+stderr while reaping only the process group we just created."""
    need(isinstance(argv, list) and argv and all(type(x) is str for x in argv), 'PROCESS_VECTOR')
    need(type(limit) is int and 1 <= limit <= 1048576 and time.monotonic() < deadline, 'PROCESS_DEADLINE')
    started = time.monotonic()
    reserve = min(2.0, max(0, (deadline - started) / 2))
    run_end = deadline - reserve
    need(started < run_end, 'PROCESS_DEADLINE')
    need(input_bytes is None or type(input_bytes) is bytes and len(input_bytes) <= 1048576, "PROCESS_INPUT")
    output = subprocess.DEVNULL if discard_output else subprocess.PIPE
    proc = subprocess.Popen(argv, stdin=subprocess.PIPE if input_bytes is not None else subprocess.DEVNULL, stdout=output,
                            stderr=output, env=env, start_new_session=True)
    pending = memoryview(input_bytes or b"")
    chunks = bytearray(); total = 0; selector = selectors.DefaultSelector()
    try:
        if proc.stdin is not None:
            os.set_blocking(proc.stdin.fileno(), False)
            if pending: selector.register(proc.stdin, selectors.EVENT_WRITE)
            else: proc.stdin.close()
        for pipe in (proc.stdout, proc.stderr):
            if pipe is None: continue
            os.set_blocking(pipe.fileno(), False); selector.register(pipe, selectors.EVENT_READ)
        while selector.get_map():
            remaining = run_end - time.monotonic(); need(remaining > 0, 'PROCESS_TIMEOUT')
            for key, _ in selector.select(min(.05, remaining)):
                if key.fileobj is proc.stdin:
                    try: pending = pending[os.write(proc.stdin.fileno(), pending[:65536]):]
                    except BrokenPipeError: pending = memoryview(b"")
                    if not pending: selector.unregister(proc.stdin); proc.stdin.close()
                    continue
                data = os.read(key.fileobj.fileno(), 65536)
                if not data:
                    selector.unregister(key.fileobj); continue
                total += len(data); need(total <= limit, 'PROCESS_OUTPUT_LIMIT')
                if key.fileobj is proc.stdout:
                    chunks.extend(data)
        proc.wait(timeout=max(.001, run_end - time.monotonic()))
        need(proc.returncode == 0 and time.monotonic() <= deadline, 'PROCESS_UNCONFIRMED')
        return bytes(chunks)
    finally:
        # Kill a lingering descendant even if the leader has already exited.
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        try:
            proc.wait(timeout=max(.001, deadline - time.monotonic()))
            need(time.monotonic() <= deadline, 'PROCESS_CLOSEOUT_UNCONFIRMED')
        finally:
            selector.close()
            for pipe in (proc.stdout, proc.stderr):
                if pipe is not None: pipe.close()
            if proc.stdin is not None: proc.stdin.close()
