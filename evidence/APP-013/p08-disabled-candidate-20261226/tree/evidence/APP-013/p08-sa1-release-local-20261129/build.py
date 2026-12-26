"""Single-attempt build/provenance state machine; tests use explicit proof ports only."""
import copy
import fcntl
import importlib.util
import os
from pathlib import Path
import re
import sys
import signal
import threading
import time
import datetime as dt
from contract import (APP, UUID, DIGEST, IMAGE_PREFIX, digest, matches, need, strict_json, Stop)
from transport import validate_plan, NativeTransport, GRANTS, MEMBER, IDENTITY, ARCHIVE


def storage():
    path = APP / 'p08-key-correction-20261110/correction.py'
    old = list(sys.path)
    try:
        sys.path.insert(0, str(path.parent))
        spec = importlib.util.spec_from_file_location('sa1_build_storage', path)
        m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
        return m
    finally:
        sys.path[:] = old


def policy_membership(raw, role):
    need(type(raw) is dict and set(raw) <= {'bindings', 'etag', 'version', 'auditConfigs'}, 'POLICY_OUTPUT')
    need('version' not in raw or type(raw['version']) is int and raw['version'] in (0, 1, 3), 'POLICY_OUTPUT')
    need('etag' not in raw or type(raw['etag']) is str, 'POLICY_OUTPUT')
    # Audit settings do not grant membership. Validate without altering or retaining them.
    audits = raw.get('auditConfigs', []); need(type(audits) is list, 'POLICY_OUTPUT')
    for audit in audits:
        need(type(audit) is dict and {'service'} <= set(audit) <= {'service', 'auditLogConfigs'} and
             type(audit['service']) is str, 'POLICY_OUTPUT')
        logs = audit.get('auditLogConfigs', []); need(type(logs) is list, 'POLICY_OUTPUT')
        for log in logs:
            need(type(log) is dict and {'logType'} <= set(log) <= {'logType', 'exemptedMembers'} and
                 type(log['logType']) is str and log['logType'] in
                 ('LOG_TYPE_UNSPECIFIED', 'ADMIN_READ', 'DATA_READ', 'DATA_WRITE'), 'POLICY_OUTPUT')
            exempt = log.get('exemptedMembers', [])
            need(type(exempt) is list and all(type(member) is str for member in exempt), 'POLICY_OUTPUT')
    rows = raw.get('bindings', []); need(type(rows) is list, 'POLICY_OUTPUT')
    found = []
    for row in rows:
        need(type(row) is dict and {'role', 'members'} <= set(row) <= {'role', 'members', 'condition'} and
             type(row['role']) is str and type(row['members']) is list and
             all(type(v) is str for v in row['members']), 'POLICY_OUTPUT')
        if 'condition' in row:
            need(type(row['condition']) is dict and {'title', 'expression'} <= set(row['condition']) <=
                 {'title', 'expression', 'description', 'location'} and
                 all(type(v) is str for v in row['condition'].values()), 'POLICY_OUTPUT')
        if row['role'] == role and MEMBER in row['members']:
            found.append('CONDITIONAL' if 'condition' in row else 'EXACT')
    need(len(found) <= 1, 'POLICY_DUPLICATE')
    return found[0] if found else 'ABSENT'


def source_object(value):
    need(type(value) is dict and set(value) == {'bucket', 'object', 'generation'} and
         value['bucket'] == 'signmons_cloudbuild' and
         matches(r'source/[A-Za-z0-9_.-]+', value['object']) and
         matches(r'[1-9][0-9]{0,24}', value['generation']), 'BUILD_SOURCE_OBJECT')
    return 'gs://' + value['bucket'] + '/' + value['object'] + '#' + value['generation']



import contract as c
import transport as t
import artifact
from launch import Operation
SOURCE = c.APPLICATION_SOURCE
LOG_WRITER = dict(GRANTS)['project']


def project_stamp(policy, *, content_only=False):
    """Compare set-valued fields independent of order. Never journal policy contents."""
    policy_membership(policy, LOG_WRITER)
    policy_membership(policy, t.QUOTA_ROLE)
    need(policy.get('etag', '').strip() and policy.get('version', 1) in (1, 3), 'PROJECT_ETAG_VERSION')
    rows = []
    keys = set()
    for row in policy.get('bindings', []):
        condition = row.get('condition')
        key = (row['role'], c.canonical(condition))
        need(row['role'] and '_withcond_' not in row['role'] and key not in keys and
             row['members'] and all(row['members']) and len(row['members']) == len(set(row['members'])) and
             (condition is None or policy.get('version') == 3 and condition['title'] and condition['expression']),
             'PROJECT_BINDING')
        keys.add(key)
        rows.append(dict(row, members=sorted(row['members'])))
    audits = copy.deepcopy(policy.get('auditConfigs', []))
    for audit in audits:
        logs = audit.get('auditLogConfigs', [])
        for log in logs:
            log.get('exemptedMembers', []).sort()
        logs.sort(key=c.canonical)
    body = {'bindings':sorted(rows, key=c.canonical), 'auditConfigs':sorted(audits, key=c.canonical)}
    if not content_only:
        body['etag'] = policy['etag']
    return digest(body)


def project_edit(before, plan, removing):
    project_stamp(before)
    result = copy.deepcopy(before)
    result['version'] = 3
    rows = result.setdefault('bindings', [])
    window = plan['window']
    title = 'SA1-quota-' + plan['operationId']
    quota = {'role': t.QUOTA_ROLE, 'members':[MEMBER], 'condition':{
        'title':title, 'expression':"request.time >= timestamp('{}') && request.time < timestamp('{}')".format(
            window['start'], window['purgeEnd'])}}
    conflicts = [r for r in rows if r['role'] == t.QUOTA_ROLE or r.get('condition', {}).get('title') == title]
    writer = next((r for r in rows if r['role'] == LOG_WRITER and 'condition' not in r), None)
    state = policy_membership(before, LOG_WRITER)
    if removing:
        need(conflicts == [quota] and writer and state == 'EXACT', 'PROJECT_INVERSE')
        rows.remove(quota)
        writer['members'].remove(MEMBER)
        if not writer['members']:
            rows.remove(writer)
    else:
        need(not conflicts and state == 'ABSENT', 'PROJECT_PREEXISTS')
        if writer is None:
            writer = {'role': LOG_WRITER, 'members':[]}
            rows.append(writer)
        writer['members'].append(MEMBER)
        rows.append(quota)
    return result


def quota_role_stamp(role):
    need(type(role) is dict and set(role) <= {'name','title','description','stage','deleted','includedPermissions','etag'}
         and role.get('name') == t.QUOTA_ROLE and role.get('title') == 'Signmons Build Quota Use'
         and role.get('includedPermissions') == [t.QUOTA_PERMISSION] and role.get('stage') == 'GA'
         and role.get('deleted', False) is False and type(role.get('description','')) is str
         and type(role.get('etag')) is str and role['etag'].strip(), 'QUOTA_ROLE')
    return digest(role)


BUCKET_PROOFS = ('bucketBeforeSha256', 'bucketContentSha256', 'bucketGrantSha256')
PROJECT_PROOFS = ('projectBeforeSha256','projectContentSha256','quotaRoleSha256','projectGrantSha256')


class Build(Operation):
    def __init__(self,*args,**kwargs):
        super().__init__(*args,**kwargs)
        need(self.p['stage']=='BUILD','BUILD_STAGE')
        # A receipt on disk never grants a new process permission to write.
        self._preflight_digest = None

    def preflight_record(self):
        return {
            'operationId': self.p['operationId'],
            'planSha256': digest(self.p),
            'permissionSetsSha256': digest(t.PERMISSIONS),
            'credentialVerifiedPast': self.p['window']['purgeEnd'],
            'submissionCutoff': self.p['window']['cutoff'],
        }

    def require_preflight(self):
        # A single locked forward attempt must have completed the checks and
        # persisted their exact result. Recovery uses separate ownership proofs.
        need(self.mode == 'run' and self.lock is not None and self.persistence
             and self._preflight_digest is not None, 'BUILD_PREFLIGHT_REQUIRED')
        proof = self.preflight_record()
        need(self.j.get('preflight') == proof and digest(proof) == self._preflight_digest
             and self.read(self.root/'journal.json') == self.j
             and self.read(self.root/'attempt.json') == {
                 'operationId': proof['operationId'], 'planSha256': proof['planSha256']},
             'BUILD_PREFLIGHT_DRIFT')
        self.gate()
        need(max(self.last, self.origin + (self.monotonic() - self.mono_start))
             < self.times['cutoff'], 'BUILD_PREFLIGHT_EXPIRED')

    @staticmethod
    def verified_repository_stamp(acknowledgement, policy):
        stamp = t.repository_policy_digest(policy)
        need(matches(DIGEST, stamp) and type(acknowledgement) is dict and acknowledgement == {'policySha256': stamp},
             'BUILD_REPOSITORY_POLICY_READBACK')
        return stamp

    def quota_identity(self, cleanup=False):
        account = self.call('quota_account', cleanup=cleanup)
        prefix = 'projects/signmons/serviceAccounts/'
        need(type(account) is dict and set(account) <= {'name','projectId','email','uniqueId','disabled'}
             and account.get('email') == IDENTITY and account.get('disabled',False) is False
             and account.get('projectId') == 'signmons' and matches(r'[1-9][0-9]{5,29}',account.get('uniqueId'))
             and account.get('name') in (prefix+IDENTITY, prefix+account['uniqueId'])
             and digest(account['uniqueId']) == t.ACCOUNT_PIN, 'QUOTA_ACCOUNT')
        return quota_role_stamp(self.call('quota_role', cleanup=cleanup))

    def project_admission(self, policy):
        project_edit(policy, self.p, False)
        project = self.call('project')
        need(type(project) is dict and project.get('projectId') == 'signmons' and project.get('lifecycleState') == 'ACTIVE'
             and matches(r'[1-9][0-9]{5,24}',project.get('projectNumber'))
             and digest(project['projectNumber']) == self.p['resources']['projectNumberSha256'] == t.PROJECT_PIN,
             'QUOTA_PROJECT')
        self.j.update(projectBeforeSha256=project_stamp(policy),
                      projectContentSha256=project_stamp(policy, content_only=True),
                      quotaRoleSha256=self.quota_identity())
        need(self.call('quota_service') == {'enabled':True}, 'QUOTA_SERVICE')
        need(self.call('quota_explanation') == {'state':'MISSING_ALLOW_NO_DENY'}, 'QUOTA_ACCESS_UNKNOWN')

    def change_bucket(self, before, removing):
        expected = t.bucket_edit(before, removing)
        original = expected if removing else before
        need(t.bucket_stamp(original, content_only=True) == self.j['bucketContentSha256'], 'BUCKET_INVERSE')
        answer = self.call('bucket_remove' if removing else 'bucket_add', cleanup=removing)
        stamp = t.bucket_stamp(answer)
        need(answer['etag'] != before['etag'] and stamp == t.bucket_stamp(dict(expected, etag=answer['etag'])),
             'BUCKET_ACK')
        need(t.bucket_stamp(self.call('bucket_policy', cleanup=removing)) == stamp, 'BUCKET_READBACK')
        return stamp

    def bucket_proof(self):
        return {key: self.j[key] for key in ('operationId', 'planSha256', *BUCKET_PROOFS)}

    def close_bucket(self, absent, checked):
        # Intent alone, even with a matching member, cannot authorize deletion.
        proof = self.bucket_proof()
        need('bucket' not in self.j['uncertain'] and
             all(matches(DIGEST, proof[key]) for key in BUCKET_PROOFS) and
             self.read(self.root/'bucket-grant.json') == proof, 'BUCKET_NO_GRANT_PROOF')
        saved = self.read(self.root/'journal.json')
        need(all(saved.get(k) == v for k, v in proof.items()) and 'bucket' in saved['intents'] and
             'bucket' not in saved['uncertain'], 'BUCKET_JOURNAL_DRIFT')
        current = self.call('bucket_policy', cleanup=True)
        stamp = t.bucket_stamp(current)
        if absent.exists():
            need(self.read(absent) == dict(proof, restoredSha256=stamp) and
                 t.bucket_stamp(current, content_only=True) == proof['bucketContentSha256'],
                 'BUCKET_RESTORED_DRIFT')
            return
        need(stamp == proof['bucketGrantSha256'], 'BUCKET_OWNERSHIP')
        self.reserve(checked, proof)
        self.reserve(self.root/'bucket-remove-attempt.json', proof)
        restored = self.change_bucket(current, True)
        self.reserve(absent, dict(proof, restoredSha256=restored))

    def change_project(self, before, removing):
        expected = project_edit(before, self.p, removing)
        if removing:
            need(project_stamp(expected, content_only=True) == self.j['projectContentSha256'], 'PROJECT_INVERSE')
        answer = self.call('project_remove' if removing else 'project_add', cleanup=removing)
        stamp = project_stamp(answer)
        need(answer['etag'] != before['etag'] and stamp == project_stamp(dict(expected, etag=answer['etag'])),
             'PROJECT_ACK')
        need(project_stamp(self.call('project_policy', cleanup=removing)) == stamp and
             self.quota_identity(removing) == self.j['quotaRoleSha256'], 'PROJECT_READBACK')
        return stamp

    def close_project(self, proof, absent, checked):
        current = self.call('project_policy', cleanup=True)
        stamp = project_stamp(current)
        need(self.quota_identity(True) == self.j['quotaRoleSha256'], 'PROJECT_ROLE_DRIFT')
        if absent.exists():
            need(self.read(absent) == dict(proof, restoredSha256=stamp) and
                 project_stamp(current, content_only=True) == self.j['projectContentSha256'], 'PROJECT_LATER_DRIFT')
            project_edit(current, self.p, False)  # Prove both absent without sending a write.
            return
        need('project' not in self.j['uncertain'] and self.j['projectGrantSha256'] == stamp
             and self.read(self.root/'journal.json')['projectGrantSha256'] == stamp, 'PROJECT_OWNERSHIP')
        self.reserve(checked, proof)
        self.reserve(self.root/'project-remove-attempt.json', proof)
        restored = self.change_project(current, True)
        self.reserve(absent, dict(proof, restoredSha256=restored))

    def require_submission_time(self):
        # Reserve the nominal call caps from the first edit through submission.
        # Charge elapsed time against both clocks, including the propagation wait.
        remaining = (
            'bucket_add', 'bucket_policy', 'repository_add', 'repository_policy',
            'quota_account', 'quota_role', 'project_policy', 'project_add', 'project_policy',
            'quota_account', 'quota_role', 'quota_account', 'quota_role', 'project_policy',
            'build_token', 'principal_permissions', 'principal_permissions',
            'upload', 'source', 'principal_source', 'submit',
        )
        seconds = t.BUILD_SETTLE + sum(t.call_seconds(name, self.p['inventory'][name]) for name in remaining)
        end = self.gate()
        now = max(self.clock(), self.origin + (self.monotonic() - self.mono_start))
        need(now + seconds < end, 'BUILD_SUBMISSION_TIME')

    def preflight(self):
        need(self.call('owner')==[{'account':c.OWNER,'status':'ACTIVE'}],'BUILD_OWNER')
        refresh = self.call('owner_refresh')
        need(type(refresh) is dict and set(refresh) == {'completed'} and refresh['completed'] is True, 'OWNER_REFRESH')
        token = self.call('owner_token')
        need(type(token) is dict and set(token) == {'ready'} and token['ready'] is True, 'OWNER_TOKEN')
        coverage=self.call('cache')
        need(type(coverage) is dict and set(coverage)=={'horizonVerified'} and coverage['horizonVerified'] is True,'OWNER_CREDENTIAL_HORIZON')
        identity=self.call('identity')
        need(type(identity) is dict and set(identity) in ({'email'}, {'email', 'disabled'}) and
             identity.get('email') == IDENTITY and identity.get('disabled', False) is False,
             'BUILD_IDENTITY_STATE')
        bucket=self.call('bucket');repo=self.call('repository')
        need(type(bucket) is dict and bucket.get('name')=='signmons_cloudbuild','BUILD_BUCKET')
        need(type(repo) is dict and repo.get('name')==t.REPOSITORY and repo.get('format')=='DOCKER','BUILD_REPOSITORY')
        if self.p['execution']=='EXTERNAL':
            from qualification import build_resources
            ref=c.receipt_reference(self.p['qualification']);qualified=c.strict_json(c.read_receipt(ref))['observations']
            number=str(bucket.get('projectNumber'));need(c.digest(number)==self.p['resources']['projectNumberSha256'],'BUILD_PROJECT_DRIFT')
            current=build_resources(bucket,repo,number)
            need(all(qualified.get(k)==v for k,v in current.items()),'BUILD_RETENTION_DRIFT')
        tags=self.call('tags');need(type(tags) is list and len(tags)<=1000,'BUILD_TAGS')
        package=t.REPOSITORY+'/packages/signmons-calldesk-backend';seen=set()
        for row in tags:
            need(type(row) is dict and set(row)=={'tag','version'} and matches(re.escape(package)+r'/tags/[A-Za-z0-9_.-]+',row['tag'])
                 and matches(re.escape(package)+'/versions/sha256:'+DIGEST,row['version']),'BUILD_TAG_OUTPUT')
            need(row['tag'] not in seen and row['tag']!=package+'/tags/sa1-'+self.p['operationId'].replace('-',''),'BUILD_TAG_EXISTS');seen.add(row['tag'])
        need(self.call('object_absence')=={'absent':True},'BUILD_OBJECT_EXISTS')
        for kind,role in GRANTS:
            policy = self.call(kind+'_policy')
            if kind == 'bucket':
                t.bucket_edit(policy, False)
                self.j.update(bucketBeforeSha256=t.bucket_stamp(policy),
                              bucketContentSha256=t.bucket_stamp(policy, content_only=True))
                continue
            need(policy_membership(policy,role)=='ABSENT','BUILD_GRANT_PREEXISTS')
            if kind == 'project':
                self.project_admission(policy)
        self.require_owner_permissions(t.PERMISSIONS)
        for kind,role in GRANTS:
            if kind == 'bucket':
                before = self.call('bucket_policy')
                need(t.bucket_stamp(before) == self.j['bucketBeforeSha256'], 'BUCKET_DRIFT')
                self.require_submission_time()
                # All owner checks, the policy explanation and the final bucket
                # fingerprint matched. Save the proof before recording any intent.
                self.j['preflight'] = self.preflight_record()
                self.save()
                self._preflight_digest = digest(self.j['preflight'])
                self.require_submission_time()
            if kind == 'project':
                need(self.quota_identity() == self.j['quotaRoleSha256'], 'PROJECT_ROLE_DRIFT')
                before = self.call('project_policy')
                need(project_stamp(before) == self.j['projectBeforeSha256'], 'PROJECT_DRIFT')
            self.require_preflight()
            self.j['intents'].append(kind);self.save()
            try:
                if kind == 'bucket':
                    self.j['bucketGrantSha256'] = self.change_bucket(before, False)
                    self.save()
                    self.reserve(self.root/'bucket-grant.json', self.bucket_proof())
                    continue
                if kind == 'project':
                    self.j['projectGrantSha256'] = self.change_project(before, False)
                    self.save()
                    continue
                acknowledgement = self.call(kind+'_add')
                if kind == 'repository':
                    policy = self.call('repository_policy')
                    need(policy_membership(policy, role) == 'EXACT', 'BUILD_GRANT_UNCONFIRMED')
                    self.j['repositoryGrantSha256'] = self.verified_repository_stamp(acknowledgement, policy)
                    self.save()
            except BaseException:
                if kind == 'bucket':
                    self.j['bucketGrantSha256'] = None
                if kind == 'project':
                    self.j['projectGrantSha256'] = None
                if kind == 'repository':
                    self.j['repositoryGrantSha256'] = None
                self.j['uncertain'].append(kind)
                raise
        self.wait(t.BUILD_SETTLE)
        need(self.quota_identity() == self.j['quotaRoleSha256'] and
             project_stamp(self.call('project_policy')) == self.j['projectGrantSha256'], 'PROJECT_SETTLE_DRIFT')
    def upload_and_qualify(self):
        token=self.call('build_token');need(type(token) is dict and token.get('principal')==IDENTITY and
             type(token.get('expiresAt')) in (int,float) and self.clock()+60<token['expiresAt']<=self.clock()+602,'BUILD_TOKEN_HORIZON')
        for kind,permissions in [('repository',['artifactregistry.repositories.uploadArtifacts','artifactregistry.repositories.downloadArtifacts']),
                                  ('project',['logging.logEntries.create','serviceusage.services.use'])]:
            value=self.call('principal_permissions',{'kind':kind})
            need(type(value) is dict and set(value)=={'permissions'} and type(value['permissions']) is list and
                 sorted(value['permissions'])==sorted(permissions),'BUILD_EFFECTIVE_ACCESS')
        need(self.clock()+60 < token['expiresAt'], 'BUILD_TOKEN_HORIZON')
        self.j['uploaded']=True;self.save()
        raw=self.call('upload');obj=artifact.object_name(self.p['operationId']);pin=self.p['resources']['upload']
        need(type(raw) is dict and raw.get('bucket')=='signmons_cloudbuild' and raw.get('name')==obj and
             matches(r'[1-9][0-9]{0,24}',raw.get('generation')) and raw.get('size')==str(pin['bytes']),'UPLOAD_ACK')
        self.j['generation']=raw['generation'];self.save()
        variables={'generation':self.j['generation']}
        data=self.call('source',variables);need(type(data) is bytes and len(data)==pin['bytes'] and digest(data)==pin['sha256'],'UPLOAD_HASH')
        need(self.clock()+60 < token['expiresAt'], 'BUILD_TOKEN_HORIZON')
        data=self.call('principal_source',variables)
        need(type(data) is bytes and len(data)==pin['bytes'] and digest(data)==pin['sha256'],'BUILD_PRINCIPAL_SOURCE')
        self.j['principalVerified']=True;self.save()
    def owned(self,raw):
        need(type(raw) is dict and matches(UUID,raw.get('id')) and raw.get('projectId')=='signmons','BUILD_POLL_ID')
        expected=artifact.build_request(self.p['operationId'],self.p['resources']['resolvedInputs'],self.j['generation'])
        for key in ('source','images','tags','serviceAccount','timeout','queueTtl'):need(raw.get(key)==expected[key],'BUILD_OUTPUT_PINS')
        need(raw.get('options')==expected['options'],'BUILD_OPTIONS')
        steps=raw.get('steps');need(type(steps) is list and len(steps)==2 and all(type(a) is dict and
             set(b)<=set(a)<=set(b)|{'timing','pullTiming','status','exitCode'} and
             all(a.get(k)==v for k,v in b.items()) for a,b in zip(steps,expected['steps'])),'BUILD_STEPS')
        need(not any(raw.get(k) for k in ('substitutions','secrets','availableSecrets','buildTriggerId','logsBucket','artifacts','approval')),'BUILD_UNREQUESTED_CONFIGURATION')
        try:created=dt.datetime.fromisoformat(raw['createTime'].replace('Z','+00:00'))
        except (KeyError,ValueError,TypeError,AttributeError):raise c.Stop('BUILD_CREATE_TIME') from None
        need(created.tzinfo is not None and self.times['start']<=created.timestamp()<=self.times['workEnd'],'BUILD_CREATE_TIME')
        need(self.j['buildId'] is None or raw['id']==self.j['buildId'],'BUILD_FOREIGN_ID')
        state=raw.get('status');need(state in ('PENDING','QUEUED','WORKING','SUCCESS','FAILURE','INTERNAL_ERROR','TIMEOUT','CANCELLED','EXPIRED'),'BUILD_STATUS')
        return state
    def success(self,raw,cleanup=False):
        pin=self.p['resources']['upload'];resolved=self.p['resources']['resolvedInputs'];result=raw.get('results')
        need(type(result) is dict and result.get('buildStepImages')==[resolved['builder'].split('@')[1]]*2,'BUILDER_PROVENANCE')
        images=result.get('images');name=c.IMAGE_PREFIX+':sa1-'+self.p['operationId'].replace('-','')
        need(type(images) is list and len(images)==1 and type(images[0]) is dict and images[0].get('name')==name
             and matches('sha256:'+DIGEST,images[0].get('digest')),'BUILD_IMAGE')
        source=raw.get('sourceProvenance',{}).get('resolvedStorageSource')
        need(source=={'bucket':'signmons_cloudbuild','object':artifact.object_name(self.p['operationId']),'generation':self.j['generation']},'BUILD_SOURCE_OBJECT')
        data=self.call('source',{'generation':self.j['generation']},cleanup)
        need(type(data) is bytes and len(data)==pin['bytes'] and digest(data)==pin['sha256'],'BUILD_SOURCE_PROVENANCE')
        registry=self.call('registry',cleanup=cleanup)
        need(type(registry) is dict and registry.get('name')==t.REPOSITORY+'/packages/signmons-calldesk-backend/tags/sa1-'+self.p['operationId'].replace('-','')
             and registry.get('version')==t.REPOSITORY+'/packages/signmons-calldesk-backend/versions/'+images[0]['digest'],'BUILD_REGISTRY_DIGEST')
        self.j['image']=c.IMAGE_PREFIX+'@'+images[0]['digest'];self.j['sourceVerified']=True
        self.j['registryDigestVerified']=True;self.save()
    def observe(self):
        need(self.clock()<self.times['cutoff'],'BUILD_START_CUTOFF')
        request=artifact.build_request(self.p['operationId'],self.p['resources']['resolvedInputs'],self.j['generation'])
        self.j['requestSha256']=digest(request);self.j['submitted']=True;self.save()
        self.phase_end=self.times['cutoff']
        response=self.call('submit',{'generation':self.j['generation']})
        self.phase_end=None
        need(type(response) is dict and type(response.get('metadata')) is dict and
             response['metadata'].get('@type')=='type.googleapis.com/google.devtools.cloudbuild.v1.BuildOperationMetadata','BUILD_OPERATION_OUTPUT')
        raw=response['metadata'].get('build');self.owned(raw)
        need(c.matches(r'projects/(signmons|[0-9]+)/locations/global/operations/[A-Za-z0-9_-]+',response.get('name')),'BUILD_OPERATION_NAME')
        self.j['buildId']=raw['id'];self.save()
        started = self.monotonic()
        for ordinal in range(t.BUILD_POLLS):
            if ordinal:
                target = started + ordinal * t.BUILD_POLL_SPAN / (t.BUILD_POLLS - 1)
                delay = target - self.monotonic()
                if delay > 0:
                    self.wait(delay)
                # A slow response or scheduler delay can span several slots.
                # Keep the newest due observation, including the final one.
                self.gate()
                if ordinal < t.BUILD_POLLS - 1:
                    following = started + (ordinal + 1) * t.BUILD_POLL_SPAN / (t.BUILD_POLLS - 1)
                    if self.monotonic() >= following:
                        continue
            raw=self.call('poll',{'buildId':self.j['buildId']});state=self.owned(raw)
            if state not in ('PENDING','QUEUED','WORKING'):
                self.j['terminal']=state;self.save()
                if state=='SUCCESS':self.success(raw);return
                raise c.Stop('BUILD_TERMINAL_FAILURE')
        raise c.Stop('BUILD_OBSERVATION_UNKNOWN')
    def run(self):
        try:
            self.start({**dict.fromkeys(PROJECT_PROOFS + BUCKET_PROOFS),'intents':[],'uncertain':[],'uploaded':False,'generation':None,'submitted':False,'buildId':None,
                        'terminal':None,'image':None,'sourceVerified':False,'registryDigestVerified':False,
                        'principalVerified':False,'requestSha256':None,'failure':None,'repositoryGrantSha256':None})
            try:
                self.phase_end=min(self.times['cutoff'],self.clock()+1200)
                self.preflight();self.upload_and_qualify();self.phase_end=None;self.observe()
            except BaseException as error:
                self.j['failure']='INTERRUPTED' if isinstance(error,(KeyboardInterrupt,SystemExit)) else 'BUILD_OUTCOME_UNKNOWN'
                try:self.save()
                except BaseException:self.persistence=False
            return self.cleanup()
        finally:self.close()
    def provider_closeout(self):
        if not self.j['submitted']:return []
        residual=[]
        try:
            if self.j['buildId'] is None:
                for _ in range(2 if self.mode=='closeout' else 1):
                    response=self.call('reconcile',cleanup=True)
                    need(type(response) is dict and set(response)<={'builds','nextPageToken'} and not response.get('nextPageToken'),'BUILD_RECONCILE_PAGE')
                    rows=response.get('builds',[]);need(type(rows) is list and len(rows)<=1,'BUILD_RECONCILE_AMBIGUOUS')
                    if rows:
                        self.owned(rows[0]);self.j['buildId']=rows[0]['id'];self.save();break
            need(self.j['buildId'] is not None,'BUILD_ID_UNKNOWN')
            for ordinal in range(6):
                raw=self.call('poll',{'buildId':self.j['buildId']},True);state=self.owned(raw)
                if state not in ('PENDING','QUEUED','WORKING'):
                    self.j['terminal']=state;self.save();return []
                if not self.named.get('cancel',0):self.call('cancel',{'buildId':self.j['buildId']},True)
                if ordinal<5:self.wait(2,True)
            residual.append('PROVIDER_TERMINAL_UNKNOWN')
        except BaseException:residual.append('PROVIDER_TERMINAL_UNKNOWN')
        return residual
    def cleanup(self):
        self.phase_end=None;residuals=self.provider_closeout();states={}
        for kind,role in GRANTS:
            if kind not in self.j['intents']:states[kind]='NOT_OWNED';continue
            proof={'operationId':self.p['operationId'],'planSha256':digest(self.p),'kind':kind}
            absent=self.root/(kind+'-absent.json');checked=self.root/(kind+'-cleanup-check.json')
            try:
                if kind == 'bucket':
                    self.close_bucket(absent, checked)
                elif kind == 'project':
                    self.close_project(proof, absent, checked)
                elif absent.exists():
                    need(self.read(absent)==proof and policy_membership(self.call(kind+'_policy',cleanup=True),role)=='ABSENT','BUILD_LATER_MEMBERSHIP')
                else:
                    prior=checked.exists()
                    if prior:need(self.read(checked)==proof,'BUILD_CLEANUP_MARKER')
                    else:self.reserve(checked,proof)
                    policy = self.call(kind+'_policy', cleanup=True)
                    state = policy_membership(policy, role)
                    need(state!='CONDITIONAL','BUILD_GRANT_OWNERSHIP_UNKNOWN')
                    acknowledgement = None
                    if state!='ABSENT':
                        need(not prior,'BUILD_CLEANUP_OWNERSHIP_UNCERTAIN')
                        if kind == 'repository':
                            stamp = self.j.get('repositoryGrantSha256')
                            need(kind not in self.j['uncertain'] and matches(DIGEST, stamp)
                                 and stamp == t.repository_policy_digest(policy), 'BUILD_REPOSITORY_GRANT_OWNERSHIP')
                        self.reserve(self.root/(kind+'-remove-attempt.json'),proof)
                        acknowledgement = self.call(kind+'_remove',cleanup=True)
                    readback = self.call(kind+'_policy', cleanup=True)
                    need(policy_membership(readback, role) == 'ABSENT','BUILD_CLEANUP_UNKNOWN')
                    if kind == 'repository' and state != 'ABSENT':
                        self.verified_repository_stamp(acknowledgement, readback)
                    self.reserve(absent,proof)
                states[kind]='VERIFIED_ABSENT'
            except BaseException:states[kind]='UNKNOWN';residuals.append(kind)
        residuals+=['MUTATION_UNCERTAIN:'+x for x in self.j['uncertain']]
        if not self.persistence:residuals.append('PERSISTENCE_UNKNOWN')
        # Lost evidence blocks success, never an independently owned inverse.
        if self.j['intents'] and self.j.get('preflight') != self.preflight_record():
            residuals.append('PREFLIGHT_UNCONFIRMED')
        clean=all(v=='VERIFIED_ABSENT' for v in states.values())
        good=bool(self.j['image'] and self.j['terminal']=='SUCCESS' and self.j['principalVerified'] and
                  self.j['sourceVerified'] and self.j['registryDigestVerified'] and clean and not residuals and self.j['failure'] is None)
        result={'version':2,'status':('BUILT' if self.mode=='closeout' else 'BUILD_AWAITING_INDEPENDENT') if good else 'BUILD_UNCONFIRMED',
                'sourceCommit':SOURCE,'archiveSha256':ARCHIVE,'image':self.j['image'],'sourceVerified':self.j['sourceVerified'],
                'registryDigestVerified':self.j['registryDigestVerified'],'grantsAbsent':clean,
                'cleanup':states,'residuals':residuals,'failure':self.j['failure'],'terminalState':self.j['terminal'],
                'buildId':self.j['buildId'],'uploadedArchiveSha256':self.p['resources']['upload']['sha256'],
                'uploadedArchiveBytes':self.p['resources']['upload']['bytes'],
                'effectiveDockerfileSha256':self.p['resources']['upload']['dockerfileSha256'],
                'requestSha256':self.j['requestSha256'],'resolvedInputs':self.p['resources']['resolvedInputs']}
        return self.finish(result)
    def closeout(self):
        try:
            self.mode='closeout';self.resume()
            fields={'operationId','planSha256','intents','uncertain','uploaded','generation','submitted','buildId','terminal','image',
                    'sourceVerified','registryDigestVerified','principalVerified','requestSha256','failure'}
            # Missing bucket proof blocks only the bucket inverse. Preserve independent
            # cleanup of other verified resources even if a bucket field was lost.
            need(set(self.j) - set(BUCKET_PROOFS) - {'preflight'} == fields | {'repositoryGrantSha256'} | set(PROJECT_PROOFS),
                 'BUILD_JOURNAL_SCOPE')
            for key in PROJECT_PROOFS:
                need(self.j[key] is None or matches(DIGEST, self.j[key]),'BUILD_JOURNAL_SCOPE')
            for field in ('intents','uncertain'):
                value=self.j[field];need(type(value) is list and len(value)==len(set(value)) and all(x in dict(GRANTS) for x in value),'BUILD_JOURNAL_SCOPE')
            for field in ('uploaded','submitted','sourceVerified','registryDigestVerified','principalVerified'):need(type(self.j[field]) is bool,'BUILD_JOURNAL_SCOPE')
            need(self.j['buildId'] is None or matches(UUID,self.j['buildId']),'BUILD_JOURNAL_SCOPE')
            need(self.j['generation'] is None or matches(r'[1-9][0-9]{0,24}',self.j['generation']),'BUILD_JOURNAL_SCOPE')
            need(self.j['image'] is None or matches(re.escape(c.IMAGE_PREFIX)+'@sha256:'+DIGEST,self.j['image']),'BUILD_JOURNAL_SCOPE')
            need(self.j['failure'] in (None,'INTERRUPTED','BUILD_OUTCOME_UNKNOWN'),'BUILD_JOURNAL_SCOPE')
            need(self.j['terminal'] in (None,'SUCCESS','FAILURE','INTERNAL_ERROR','TIMEOUT','CANCELLED','EXPIRED') and
                 (self.j['requestSha256'] is None or matches(DIGEST,self.j['requestSha256'])) and
                 set(self.j['uncertain'])<=set(self.j['intents']),'BUILD_JOURNAL_SCOPE')
            repository_stamp = self.j.get('repositoryGrantSha256')
            need(repository_stamp is None or (matches(DIGEST, repository_stamp)
                 and 'repository' in self.j['intents'] and 'repository' not in self.j['uncertain']), 'BUILD_JOURNAL_SCOPE')
            need(self.call('owner',cleanup=True)==[{'account':c.OWNER,'status':'ACTIVE'}],'BUILD_OWNER')
            need(self.call('owner_token',cleanup=True)=={'ready':True},'OWNER_TOKEN')
            coverage=self.call('cache',cleanup=True)
            need(type(coverage) is dict and set(coverage)=={'horizonVerified'} and coverage['horizonVerified'] is True,'OWNER_CREDENTIAL_HORIZON')
            return self.cleanup()
        finally:self.close()
    def adoption_receipt(self,result,independent_ref=None):
        need(self.p['execution']=='EXTERNAL' and type(self.ports) is NativeTransport and result==self.read(self.root/'independent-result.json')
             and result['status']=='BUILT' and result['independent'] is True and not result['residuals'],'BUILD_NOT_ADOPTABLE')
        keys=('version','operationId','execution','status','sourceCommit','archiveSha256','image','sourceVerified','registryDigestVerified',
              'grantsAbsent','uploadedArchiveSha256','uploadedArchiveBytes','effectiveDockerfileSha256','requestSha256','resolvedInputs','buildId','terminalState')
        payload={k:result[k] for k in keys}
        if independent_ref is None:return payload
        ref=c.receipt_reference(independent_ref);raw=c.read_receipt(ref)
        need(c.digest(raw)==ref['sha256'] and c.strict_json(raw)=={'version':2,'operationId':self.p['operationId'],'execution':'EXTERNAL',
             'status':'INDEPENDENTLY_VERIFIED','evidenceSha256':digest(payload)},'INDEPENDENT_RECEIPT')
        return {**payload,'independentCloseout':ref}
