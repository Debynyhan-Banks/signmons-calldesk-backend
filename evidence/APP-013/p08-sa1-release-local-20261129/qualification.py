"""Read-only release prerequisites; successful metadata never implies future principal access."""
import datetime as dt
import re
import urllib.parse
import contract as c
import transport as t
from launch import Operation

REGISTRIES = {
 'node': {'host':'registry-1.docker.io','repo':'library/node','tag':'22-bookworm-slim',
          'realm':'https://auth.docker.io/token','service':'registry.docker.io','image':'docker.io/library/node'},
 'builder': {'host':'gcr.io','repo':'cloud-builders/docker','tag':'latest',
             'realm':'https://gcr.io/v2/token','service':'gcr.io','image':'gcr.io/cloud-builders/docker'}}
REGISTRY_LIMITS = {'node': 6, 'builder': 5}
NODE_CONFIG_CDN = 'production.cloudfront.docker.com'
MEDIA = ('application/vnd.oci.image.index.v1+json','application/vnd.docker.distribution.manifest.list.v2+json',
         'application/vnd.oci.image.manifest.v1+json','application/vnd.docker.distribution.manifest.v2+json')


def node_config_redirect(location):
    c.need(c.matches(r'[\x21-\x7e]+', location) and '\\' not in location and '#' not in location,
           'REGISTRY_REDIRECT_TARGET')
    try:
        url = urllib.parse.urlsplit(location)
    except ValueError:
        raise c.Stop('REGISTRY_REDIRECT_TARGET') from None
    c.need(url.scheme == 'https' and url.netloc.lower() in (NODE_CONFIG_CDN, NODE_CONFIG_CDN+':443')
           and url.path.startswith('/'), 'REGISTRY_REDIRECT_TARGET')
    return location


def registry_exchange(native, variables, deadline):
    """One fixed anonymous registry exchange; token/config/child URLs cannot be supplied."""
    c.need(type(variables) is dict and set(variables)=={'image','step'},'REGISTRY_VECTOR')
    key,step=variables['image'],variables['step'];c.need(key in REGISTRIES,'REGISTRY_IMAGE')
    r=REGISTRIES[key];state=native.context.setdefault('registry_'+key,{'next':'manifest','exchanges':0})
    c.need(step==state['next'] and state['exchanges']<REGISTRY_LIMITS[key],'REGISTRY_SEQUENCE');state['exchanges']+=1
    headers={'Accept':','.join(MEDIA)};url='https://'+r['host']+'/v2/'+r['repo']
    if step=='token':
        url=r['realm']+'?'+urllib.parse.urlencode({'service':r['service'],'scope':'repository:'+r['repo']+':pull'})
    elif step in ('manifest','authenticated'):url+='/manifests/'+r['tag']
    elif step=='child':url+='/manifests/'+state['child']
    elif step=='config':url+='/blobs/'+state['config']
    elif step=='config_redirect':
        c.need(key == 'node', 'REGISTRY_SEQUENCE')
        url = state.pop('redirect')
        headers = {}
    else:raise c.Stop('REGISTRY_SEQUENCE')
    if step not in ('token', 'config_redirect') and state.get('token'):headers['Authorization']='Bearer '+state['token']
    status,hs,raw=t.bounded_http('GET',url,None,headers,deadline)
    if status == 307 and key == 'node' and step == 'config':
        location = node_config_redirect(hs.get('location'))
        state.update(next='config_redirect', redirect=location, token='')
        return {'next':'config_redirect'}
    if status==401:
        c.need(step=='manifest' and not state.get('challenged'),'REGISTRY_CHALLENGE')
        challenge=hs.get('www-authenticate','')
        expected={'realm':r['realm'],'service':r['service'],'scope':'repository:'+r['repo']+':pull'}
        match=re.fullmatch(r'Bearer (.+)',challenge);c.need(match is not None,'REGISTRY_CHALLENGE')
        parts=re.findall(r'(realm|service|scope)="([^"\r\n]+)"',match[1])
        c.need(len(parts)==3 and dict(parts)==expected and
               re.fullmatch(r'(?:realm|service|scope)="[^"\r\n]+"(?:,\s*(?:realm|service|scope)="[^"\r\n]+"){2}',match[1]),'REGISTRY_CHALLENGE')
        state.update(next='token',challenged=True);return {'next':'token'}
    c.need(status==200,'REGISTRY_REDIRECT' if 300<=status<400 else 'REGISTRY_HTTP')
    value=c.strict_json(raw,1048576);c.need(type(value) is dict,'REGISTRY_JSON')
    if step=='token':
        token=value.get('token',value.get('access_token'))
        c.need(c.matches(r'[A-Za-z0-9._~+/=-]{20,8192}',token) and
               ('token' not in value or 'access_token' not in value or value['token']==value['access_token']),'REGISTRY_TOKEN')
        state.update(token=token,next='authenticated');return {'next':'authenticated'}
    digest='sha256:'+c.digest(raw)
    if step in ('config', 'config_redirect'):
        c.need(digest==state['config'] and value.get('os')=='linux' and value.get('architecture')=='amd64' and
               value.get('variant') in (None,''),'REGISTRY_PLATFORM')
        state.update(next='done',token='');return {'next':'done','image':r['image']+'@'+state['selected']}
    c.need(hs.get('docker-content-digest')==digest and value.get('schemaVersion')==2 and
           type(value.get('schemaVersion')) is int and value.get('mediaType') in MEDIA,'REGISTRY_DIGEST')
    if step=='child':c.need(digest==state['child'],'REGISTRY_CHILD_DIGEST')
    if value['mediaType'] in MEDIA[:2]:
        c.need(step in ('manifest','authenticated'),'REGISTRY_NESTED_INDEX')
        rows=value.get('manifests');c.need(type(rows) is list and 0<len(rows)<=100,'REGISTRY_INDEX')
        selected=[]
        for row in rows:
            c.need(type(row) is dict and type(row.get('platform')) is dict,'REGISTRY_INDEX')
            platform=row['platform']
            if platform.get('os')=='linux' and platform.get('architecture')=='amd64' and platform.get('variant') in (None,''):selected.append(row)
        c.need(len(selected)==1 and selected[0].get('mediaType') in MEDIA[2:] and
               c.matches('sha256:'+c.DIGEST,selected[0].get('digest')),'REGISTRY_PLATFORM')
        state.update(child=selected[0]['digest'],next='child');return {'next':'child'}
    config=value.get('config');c.need(type(config) is dict and c.matches('sha256:'+c.DIGEST,config.get('digest')) and
          type(value.get('layers')) is list,'REGISTRY_CONFIG')
    state.update(config=config['digest'],selected=digest,next='config');return {'next':'config'}


def build_resources(bucket,repo,number):
    """Bind reviewed retention/encryption/scanning metadata without retaining other provider output."""
    c.need(type(bucket) is dict and bucket.get('name')=='signmons_cloudbuild' and
           str(bucket.get('projectNumber'))==number and bucket.get('location') in ('US','US-EAST5') and
           bucket.get('storageClass')=='STANDARD','QUALIFY_BUCKET')
    c.need(type(repo) is dict and repo.get('name')==t.REPOSITORY and repo.get('format')=='DOCKER' and
           repo.get('mode','STANDARD_REPOSITORY')=='STANDARD_REPOSITORY','QUALIFY_REPOSITORY')
    # Explicit absence is retained as absence, never represented as a deletion guarantee.
    names=('retentionPolicy','lifecycle','softDeletePolicy','versioning','encryption','iamConfiguration')
    rn=('cleanupPolicies','cleanupPolicyDryRun','kmsKeyName','vulnerabilityScanningConfig','dockerConfig')
    for value in (bucket.get('retentionPolicy',{}),bucket.get('lifecycle',{}),bucket.get('encryption',{}),repo.get('cleanupPolicies',{})):
        c.need(type(value) is dict,'QUALIFY_RETENTION')
    # Customer-managed encryption adds permissions outside this build's reviewed dependency set.
    c.need(not bucket.get('encryption',{}).get('defaultKmsKeyName') and not repo.get('kmsKeyName'),'QUALIFY_ENCRYPTION_DEPENDENCY')
    retention=bucket.get('retentionPolicy',{})
    if retention:
        c.need(c.matches(r'[1-9][0-9]{0,11}',retention.get('retentionPeriod')) and
               type(retention.get('isLocked',False)) is bool,'QUALIFY_RETENTION')
    lifecycle=bucket.get('lifecycle',{}).get('rule',[])
    c.need(type(lifecycle) is list and len(lifecycle)<=100,'QUALIFY_RETENTION')
    for rule in lifecycle:
        c.need(type(rule) is dict and set(rule)=={'action','condition'} and type(rule['action']) is dict and
               rule['action'].get('type') in ('Delete','SetStorageClass','AbortIncompleteMultipartUpload') and
               type(rule['condition']) is dict and bool(rule['condition']),'QUALIFY_RETENTION')
    soft=bucket.get('softDeletePolicy',{});versioning=bucket.get('versioning',{})
    c.need(type(soft) is dict and (not soft or c.matches(r'[0-9]{1,12}',soft.get('retentionDurationSeconds'))) and
           type(versioning) is dict and type(versioning.get('enabled',False)) is bool,'QUALIFY_RETENTION')
    policies=repo.get('cleanupPolicies',{});c.need(len(policies)<=100 and type(repo.get('cleanupPolicyDryRun',False)) is bool,'QUALIFY_RETENTION')
    for name,policy in policies.items():
        c.need(type(name) is str and type(policy) is dict and policy.get('action') in ('KEEP','DELETE') and
               ((type(policy.get('condition')) is dict and bool(policy['condition'])) or
                (policy.get('action')=='KEEP' and type(policy.get('mostRecentVersions')) is dict and
                 type(policy['mostRecentVersions'].get('keepCount')) is int and policy['mostRecentVersions']['keepCount']>0)),'QUALIFY_RETENTION')
    return {'bucketSha256':c.digest({k:bucket.get(k) for k in ('name','projectNumber','location','storageClass',*names)}),
            'repositorySha256':c.digest({k:repo.get(k) for k in ('name','format','mode',*rn)}),
            'retentionPolicy':'RETAIN_REVIEWED_EXISTING_POLICY','encryption':'GOOGLE_MANAGED',
            'bucketRetentionPresent':bool(retention),'bucketLifecycleRules':len(lifecycle),
            'bucketVersioningEnabled':versioning.get('enabled',False),'bucketSoftDeleteSeconds':soft.get('retentionDurationSeconds','UNREPORTED'),
            'repositoryCleanupPolicies':len(policies),'repositoryCleanupDryRun':repo.get('cleanupPolicyDryRun',False),
            'costDisposition':'CONTINUING_STORAGE_IMAGE_LOG_COSTS_POSSIBLE'}


def project_failure_category(error):
    """Project-only fixed diagnostics; never format arbitrary exception text."""
    if isinstance(error,KeyboardInterrupt):return 'INTERRUPTED'
    if type(error) is not c.Stop or len(error.args)!=1 or type(error.args[0]) is not str:return 'UNKNOWN'
    code=error.args[0]
    if code in ('PROCESS_TIMEOUT','PROCESS_UNCONFIRMED','PROCESS_OUTPUT_LIMIT',
                'PROCESS_CLOSEOUT_UNCONFIRMED','PROCESS_DEADLINE','PROJECT_NUMBER'):return code
    if code in ('JSON_INVALID','JSON_SIZE','JSON_DUPLICATE','JSON_NONFINITE','JSON_DEPTH'):return 'JSON_INVALID'
    if code in ('BUILD_CLOCK','NATIVE_CLOCK','BUILD_DEADLINE'):return 'CLOCK_OR_DEADLINE'
    return 'UNKNOWN'


def policy_failure_category(error):
    if type(error) is c.Stop and len(error.args)==1 and type(error.args[0]) is str and error.args[0] in (
            'POLICY_OUTPUT','POLICY_DUPLICATE','QUALIFY_GRANT_EXISTS','QUALIFY_SERVICE_AGENT_POLICY'):
        return error.args[0]
    category=project_failure_category(error)
    return 'UNKNOWN' if category=='PROJECT_NUMBER' else category


def registry_failure_category(error):
    if isinstance(error, KeyboardInterrupt):
        return 'INTERRUPTED'
    if type(error) is not c.Stop or len(error.args) != 1 or type(error.args[0]) is not str:
        return 'UNKNOWN'
    code = error.args[0]
    if code in ('HTTP_UNCONFIRMED', 'HTTP_CLOSEOUT_UNKNOWN'):
        return 'TRANSPORT_UNCONFIRMED'
    if code in ('HTTP_DEADLINE', 'NATIVE_CLOCK', 'BUILD_CLOCK', 'BUILD_DEADLINE'):
        return 'CLOCK_OR_DEADLINE'
    if code in ('JSON_INVALID', 'JSON_SIZE', 'JSON_DUPLICATE', 'JSON_NONFINITE',
                'JSON_DEPTH', 'REGISTRY_JSON', 'HTTP_OUTPUT_LIMIT'):
        return 'RESPONSE_SHAPE'
    if code in ('REGISTRY_REDIRECT', 'REGISTRY_REDIRECT_TARGET', 'REGISTRY_HTTP', 'REGISTRY_CHALLENGE', 'REGISTRY_TOKEN',
                'REGISTRY_DIGEST', 'REGISTRY_CHILD_DIGEST', 'REGISTRY_PLATFORM', 'REGISTRY_INDEX',
                'REGISTRY_NESTED_INDEX', 'REGISTRY_CONFIG', 'REGISTRY_RESPONSE', 'REGISTRY_EXCHANGE_LIMIT'):
        return code.removeprefix('REGISTRY_')
    return 'UNKNOWN'


class Qualification(Operation):
    def common(self):
        c.need(self.call('owner')==[{'account':c.OWNER,'status':'ACTIVE'}],'QUALIFY_OWNER')
        cached=self.call('cache')
        c.need(type(cached) is dict and set(cached)=={'horizonVerified'} and cached['horizonVerified'] is True,'QUALIFY_CREDENTIAL_HORIZON')
        try:project=self.call('project')
        except (KeyboardInterrupt,Exception) as error:
            if self.p['stage']=='BUILD_QUALIFY':self.project_failure=project_failure_category(error)
            raise
        billing=self.call('billing');account=self.call('billing_account')
        c.need(type(project) is dict and project.get('projectId')=='signmons' and project.get('lifecycleState')=='ACTIVE'
               and c.matches(r'[1-9][0-9]{5,24}',project.get('projectNumber')) and
               c.digest(project['projectNumber'])==self.p['resources']['projectNumberSha256'],'QUALIFY_PROJECT')
        c.need(type(billing) is dict and billing.get('projectId')=='signmons' and billing.get('billingEnabled') is True and
               t.billing_digest(billing.get('billingAccountName'))==self.p['resources']['billingAccountSha256'] and
               type(account) is dict and account.get('open') is True,'QUALIFY_BILLING')
        self.number=project['projectNumber']
        services=t.SERVICES if self.p['stage']=='BUILD_QUALIFY' else ('run.googleapis.com','secretmanager.googleapis.com','iam.googleapis.com','serviceusage.googleapis.com')
        for service in services:
            c.need(self.call('services',{'service':service})=={'name':'projects/'+self.number+'/services/'+service,'state':'ENABLED'},'QUALIFY_SERVICE')
        self.observations={k:self.p['resources'][k] for k in ('projectNumberSha256','billingAccountSha256')}
        self.observations.update(credentialCoverageScope='THIS_QUALIFICATION_ONLY',
                                 credentialCoveredUntil=self.p['window']['purgeEnd'])
    def permissions(self,sets):
        for kind,permissions in sets.items():
            raw=self.call('owner_permissions',{'kind':kind})
            keys=({'permissions'},{'permissions','kind'}) if kind=='bucket' else ({'permissions'},)
            c.need(type(raw) is dict and set(raw) in keys and
                   ('kind' not in raw or raw['kind']=='storage#testIamPermissionsResponse') and
                   type(raw['permissions']) is list and
                   sorted(raw['permissions'])==sorted(permissions),'QUALIFY_EFFECTIVE_PERMISSION')
    def run(self):
        try:
            self.start({'status':'QUALIFYING'});self.common();self.collect()
            if hasattr(self,'composition'):self.composition.close_sessions()
            self.gate();checked=dt.datetime.fromtimestamp(self.clock(),dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
            receipt={'version':2,'execution':self.p['execution'],'operationId':self.p['operationId'],
                     'targetOperationId':self.p['resources']['targetOperationId'],
                     'status':self.p['stage'].removesuffix('_QUALIFY')+'_PREREQUISITES_QUALIFIED',
                     'sourceManifestSha256':self.p['sourceManifestSha256'],'checkedAt':checked,
                     'inventorySha256':c.digest(self.p['inventory']),'stageScopeSha256':c.digest({k:v for k,v in self.p.items() if k!='decision'}),
                     'principal':c.OWNER,
                     'qualifiedUntil':self.p['resources']['qualifiedUntil'],'resourcesSha256':c.digest(self.observations),
                     'observations':self.observations,'checks':dict.fromkeys(('owner','billing','services','resources','ownerEffectiveAccess','retention'),True)}
            self.j={'operationId':self.p['operationId'],'planSha256':c.digest(self.p),'status':receipt['status']};self.save()
            return self.finish({'status':receipt['status'],'receipt':receipt,'residuals':[]})
        except (KeyboardInterrupt,Exception):
            if self.j is None:raise
            if hasattr(self,'composition') and not self.named.get('sessions',0):
                try:self.composition.close_sessions()
                except (KeyboardInterrupt,Exception):pass
            residuals=['QUALIFICATION_UNCONFIRMED']
            if hasattr(self,'project_failure'):residuals.append('PROJECT_CHECK_'+self.project_failure)
            if hasattr(self,'policy_failure'):residuals.append(self.policy_failure)
            if hasattr(self,'registry_failure'):residuals.append(self.registry_failure)
            return self.finish({'status':'QUALIFICATION_UNKNOWN','receipt':None,'residuals':residuals})
        finally:self.close()


class BuildQualification(Qualification):
    def collect(self):
        from build import policy_membership
        c.need(self.p['stage']=='BUILD_QUALIFY','QUALIFY_STAGE')
        identity=self.call('identity')
        c.need(type(identity) is dict and set(identity) in ({'email'},{'email','disabled'}) and identity.get('email')==t.IDENTITY and identity.get('disabled',False) is False,'QUALIFY_BUILD_IDENTITY')
        agent='service-'+self.number+'@gcp-sa-cloudbuild.iam.gserviceaccount.com'
        policies={}
        for kind,_ in t.GRANTS:
            try:policies[kind]=self.call(kind+'_policy')
            except (KeyboardInterrupt,Exception) as error:
                self.policy_failure='POLICY_CHECK_'+kind.upper()+'_READ_'+policy_failure_category(error)
                raise
        for kind,role in t.GRANTS:
            try:c.need(policy_membership(policies[kind],role)=='ABSENT','QUALIFY_GRANT_EXISTS')
            except (KeyboardInterrupt,Exception) as error:
                self.policy_failure='POLICY_CHECK_'+kind.upper()+'_VALIDATE_'+policy_failure_category(error)
                raise
        try:
            bindings=policies['project'].get('bindings',[])
            matches=[x for x in bindings if x.get('role')=='roles/cloudbuild.serviceAgent' and 'serviceAccount:'+agent in x.get('members',[])]
            c.need(len(matches)==1 and 'condition' not in matches[0],'QUALIFY_SERVICE_AGENT_POLICY')
        except (KeyboardInterrupt,Exception) as error:
            self.policy_failure='POLICY_CHECK_SERVICE_AGENT_VALIDATE_'+policy_failure_category(error)
            raise
        self.observations.update(build_resources(self.call('bucket'),self.call('repository'),self.number))
        tags=self.call('tags');c.need(type(tags) is list and len(tags)<=1000,'QUALIFY_TAGS')
        seen=set();prefix=t.REPOSITORY+'/packages/signmons-calldesk-backend'
        for row in tags:
            c.need(type(row) is dict and set(row)=={'tag','version'} and c.matches(re.escape(prefix)+r'/tags/[A-Za-z0-9_.-]+',row['tag']) and
                   c.matches(re.escape(prefix)+'/versions/sha256:'+c.DIGEST,row['version']) and row['tag'] not in seen and
                   row['tag']!=prefix+'/tags/sa1-'+t.target(self.p).replace('-',''),'QUALIFY_TAG_EXISTS');seen.add(row['tag'])
        c.need(self.call('object_absence')=={'absent':True},'QUALIFY_SOURCE_EXISTS');self.permissions(t.PERMISSIONS)
        resolved={}
        for key in REGISTRIES:
            step='manifest'
            try:
                for _ in range(REGISTRY_LIMITS[key]):
                    attempted_step = step
                    name = 'registry_config_redirect' if step == 'config_redirect' else 'registry_metadata'
                    raw = self.call(name, {'image':key, 'step':step})
                    c.need(type(raw) is dict and raw.get('next') in
                           ('token','authenticated','child','config','config_redirect','done'),
                           'REGISTRY_RESPONSE')
                    step = raw['next']
                    if step == 'done':
                        resolved[key] = raw.get('image')
                        break
                else:
                    raise c.Stop('REGISTRY_EXCHANGE_LIMIT')
            except (KeyboardInterrupt, Exception) as error:
                self.registry_failure = 'REGISTRY_CHECK_'+key.upper()+'_'+attempted_step.upper()+'_'+registry_failure_category(error)
                raise
        c.resolved_inputs(resolved);self.observations.update(resolvedInputs=resolved,buildPrincipalAccess='PENDING_POST_GRANT')


class DeploymentQualification(Qualification):
    def collect(self):
        from lifecycle import Composition,permissions
        c.need(self.p['stage']=='DEPLOY_QUALIFY','QUALIFY_STAGE')
        self.composition=Composition(self)
        self.permissions(permissions(self.composition.restore))
        role=self.composition.retired_preflight(qualifying=True)
        self.observations.update(releaseSha256=c.digest(self.p['resources']['release']),returnUrl=self.p['resources']['returnUrl'],
             roleAclSha256=role,runtimeEnvironmentSha256=self.composition.environment_digest(),
             retentionPolicy='RETAIN_REVIEWED_EXISTING_POLICY')
