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
    need(type(raw) is dict and set(raw) <= {'bindings', 'etag', 'version'}, 'POLICY_OUTPUT')
    need('version' not in raw or type(raw['version']) is int and raw['version'] in (0, 1, 3), 'POLICY_OUTPUT')
    need('etag' not in raw or type(raw['etag']) is str, 'POLICY_OUTPUT')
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


class Build:
    def __init__(self, plan, ports, root, clock=time.time, monotonic=time.monotonic, pause=time.sleep):
        self.p = copy.deepcopy(plan); self.times = validate_plan(self.p)
        proof = self.p['execution'] == 'PROOF_ONLY'
        need((proof and getattr(ports, 'proof', False) is True) or
             (not proof and type(ports) is NativeTransport and ports.p == self.p and
              clock is time.time and monotonic is time.monotonic and pause is time.sleep), 'BUILD_PORT_AUTHORITY')
        self.ports, self.clock, self.monotonic, self.pause = ports, clock, monotonic, pause
        self.disk = storage(); self.root = self.disk.private_root(root)
        if not proof:
            need(self.root == Path('/private/tmp/signmons-sa1-build-' + self.p['operationId']), 'BUILD_CANONICAL_ROOT')
        self.lock = None; self.j = None; self.last = clock(); self.origin = self.last
        self.mono_start = monotonic(); self.phase_end = None; self.calls = 0
        self.persistence = True
        self.previous_handlers = {}
        ledgers = sorted(self.root.glob('call-*.json'))
        for ordinal, path in enumerate(ledgers, 1):
            need(path.name == f'call-{ordinal:03d}.json', 'BUILD_CALL_LEDGER')
            row = self.disk.read(path)
            need(type(row) is dict and set(row) == {'operationId', 'planSha256', 'name', 'cleanup'} and
                 row['operationId'] == self.p['operationId'] and row['planSha256'] == digest(self.p) and
                 row['name'] in self.p['inventory'] and type(row['cleanup']) is bool, 'BUILD_CALL_LEDGER')
        self.calls = len(ledgers)

    def reserve(self, path, value):
        self.disk.reserve(path, value)
        fd = os.open(self.root, os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)

    def signals(self):
        if threading.current_thread() is threading.main_thread():
            def interrupt(signum, frame):
                raise KeyboardInterrupt()
            for signum in (signal.SIGINT, signal.SIGTERM):
                self.previous_handlers[signum] = signal.signal(signum, interrupt)

    def restore_signals(self):
        for signum, handler in self.previous_handlers.items():
            signal.signal(signum, handler)
        self.previous_handlers.clear()

    def lock_entry(self):
        self.lock = os.open(self.root / 'entry.lock', os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        try:
            fcntl.flock(self.lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BaseException:
            os.close(self.lock); self.lock = None; raise Stop('BUILD_RUNNING') from None

    def unlock(self):
        if self.lock is not None:
            os.close(self.lock); self.lock = None

    def gate(self, cleanup=False):
        now = self.clock(); elapsed = self.monotonic() - self.mono_start
        need(now >= self.last and elapsed >= 0 and now - self.origin <= elapsed + 2, 'BUILD_CLOCK')
        self.last = now
        end = self.times['cleanupEnd' if cleanup else 'workEnd']
        if self.phase_end is not None:
            end = min(end, self.phase_end)
        need(self.times['start'] <= now < end, 'BUILD_DEADLINE')
        # Bound wall-clock rollback/stall using the monotonic interval too.
        need(elapsed < end - self.origin, 'BUILD_MONOTONIC_DEADLINE')
        return end

    def save(self):
        try:
            self.disk.atomic(self.root / 'journal.json', self.j)
        except BaseException:
            self.persistence = False
            raise

    def call(self, name, variables=None, cleanup=False):
        deadline = self.gate(cleanup)
        need(self.calls < self.p['maxCalls'] - (0 if cleanup else 12), 'BUILD_CALL_LIMIT')
        self.calls += 1
        self.reserve(self.root / f'call-{self.calls:03d}.json', {'operationId': self.p['operationId'],
                     'planSha256': digest(self.p), 'name': name, 'cleanup': cleanup})
        value = self.ports.call(name, variables or {}, deadline, cleanup)
        self.gate(cleanup)
        return value

    def preflight(self):
        need(self.call('owner') == [{'account': 'debynyhan@signmons.com', 'status': 'ACTIVE'}], 'BUILD_OWNER')
        need(self.call('identity') == {'email': IDENTITY, 'disabled': False}, 'BUILD_IDENTITY_STATE')
        need(self.call('bucket') == {'name': 'signmons_cloudbuild'}, 'BUILD_BUCKET')
        repo = self.call('repository')
        need(type(repo) is dict and set(repo) == {'name', 'format'} and repo['format'] == 'DOCKER' and
             repo['name'] == 'projects/signmons/locations/us-east5/repositories/signmons', 'BUILD_REPOSITORY')
        tags = self.call('tags'); need(type(tags) is list and len(tags) <= 1000, 'BUILD_TAGS')
        package = 'projects/signmons/locations/us-east5/repositories/signmons/packages/signmons-calldesk-backend'
        seen = set()
        for row in tags:
            need(type(row) is dict and set(row) == {'tag', 'version'} and
                 matches(re.escape(package) + r'/tags/[A-Za-z0-9_.-]+', row['tag']) and
                 matches(re.escape(package) + '/versions/sha256:' + DIGEST, row['version']), 'BUILD_TAG_OUTPUT')
            need(row['tag'] not in seen, 'BUILD_TAG_DUPLICATE'); seen.add(row['tag'])
            need(row['tag'] != package + '/tags/' + self.p['tag'], 'BUILD_TAG_EXISTS')
        for kind, role in GRANTS:
            need(policy_membership(self.call(kind + '_policy'), role) == 'ABSENT', 'BUILD_GRANT_PREEXISTS')
        for kind, role in GRANTS:
            self.gate(); need(self.clock() < self.times['cutoff'], 'BUILD_START_CUTOFF')
            self.j['intents'].append(kind); self.save()
            self.call(kind + '_add')
            need(policy_membership(self.call(kind + '_policy'), role) == 'EXACT', 'BUILD_GRANT_UNCONFIRMED')

    def observe(self):
        self.phase_end = min(self.times['workEnd'], self.clock() + 1300)
        self.j['submitted'] = True; self.save()  # Uncertain submit consumes the attempt.
        need(self.clock() < self.times['cutoff'], 'BUILD_START_CUTOFF')
        raw = self.call('submit')
        need(type(raw) is dict and matches(UUID, raw.get('id')) and raw.get('projectId') == 'signmons', 'BUILD_SUBMIT_OUTPUT')
        self.j['buildId'] = raw['id']; self.save()
        final = None
        for ordinal in range(self.p['maxPolls']):
            raw = self.call('poll', {'buildId': self.j['buildId']})
            need(type(raw) is dict and raw.get('id') == self.j['buildId'] and raw.get('projectId') == 'signmons', 'BUILD_POLL_ID')
            state = raw.get('status')
            need(state in ('QUEUED', 'WORKING', 'SUCCESS', 'FAILURE', 'INTERNAL_ERROR', 'TIMEOUT', 'CANCELLED', 'EXPIRED'), 'BUILD_STATUS')
            if state == 'SUCCESS':
                final = raw; break
            if state not in ('QUEUED', 'WORKING'):
                raise Stop('BUILD_TERMINAL_FAILURE')
            if ordinal + 1 < self.p['maxPolls']:
                self.pause(min(self.p['pollSeconds'], max(0, self.gate() - self.clock())))
        need(final is not None, 'BUILD_OBSERVATION_UNKNOWN')
        need(final.get('images') == [IMAGE_PREFIX + ':' + self.p['tag']] and
             final.get('serviceAccount') == 'projects/signmons/serviceAccounts/' + IDENTITY, 'BUILD_OUTPUT_PINS')
        images = final.get('results', {}).get('images')
        need(type(images) is list and len(images) == 1 and type(images[0]) is dict and
             images[0].get('name') == IMAGE_PREFIX + ':' + self.p['tag'] and
             matches('sha256:' + DIGEST, images[0].get('digest')), 'BUILD_IMAGE')
        image = IMAGE_PREFIX + '@' + images[0]['digest']
        provenance = final.get('sourceProvenance', {}).get('resolvedStorageSource')
        source = source_object(provenance)
        raw = self.call('source', {'sourceObjectGeneration': source})
        need(type(raw) is bytes and len(raw) == 610516 and digest(raw) == ARCHIVE, 'BUILD_SOURCE_PROVENANCE')
        registry = self.call('registry')
        summary = registry.get('image_summary') if type(registry) is dict else None
        need(type(summary) is dict and summary.get('fully_qualified_digest') == image and
             summary.get('digest') == images[0]['digest'], 'BUILD_REGISTRY_DIGEST')
        self.j['image'] = image; self.j['sourceVerified'] = True
        self.j['registryDigestVerified'] = True; self.save()

    def run(self):
        self.lock_entry(); self.signals()
        try:
            self.gate(); need(self.clock() < self.times['cutoff'], 'BUILD_START_CUTOFF')
            self.reserve(self.root / 'attempt.json', {'operationId': self.p['operationId'], 'planSha256': digest(self.p)})
            self.j = {'operationId': self.p['operationId'], 'planSha256': digest(self.p), 'intents': [],
                      'submitted': False, 'buildId': None, 'image': None, 'sourceVerified': False,
                      'registryDigestVerified': False, 'failure': None}
            try:
                self.save(); self.phase_end = min(self.times['workEnd'], self.clock() + 180)
                self.preflight(); self.observe()
            except BaseException as error:
                # Classification deliberately ignores arbitrary exception payloads.
                self.j['failure'] = ('INTERRUPTED' if isinstance(error, (KeyboardInterrupt, SystemExit)) else
                                     'BUILD_TERMINAL_FAILURE' if isinstance(error, Stop) and error.args == ('BUILD_TERMINAL_FAILURE',) else
                                     'BUILD_OUTCOME_UNKNOWN')
                try:
                    self.save()
                except BaseException:
                    self.persistence = False
            return self.cleanup()
        finally:
            self.ports.close(); self.restore_signals(); self.unlock()

    def cleanup(self):
        self.phase_end = min(self.times['cleanupEnd'], self.clock() + 180)
        states = {}; residuals = []
        for kind, role in GRANTS:
            if kind not in self.j['intents']:
                states[kind] = 'NOT_OWNED'; continue
            absent = self.root / (kind + '-absent.json')
            removal = self.root / (kind + '-remove-attempt.json')
            proof = {'operationId': self.p['operationId'], 'planSha256': digest(self.p), 'kind': kind}
            try:
                if absent.exists():
                    need(self.disk.read(absent) == proof, 'BUILD_CLEANUP_MARKER')
                    # Never touch a later membership after previously verified absence.
                    need(policy_membership(self.call(kind + '_policy', cleanup=True), role) == 'ABSENT', 'BUILD_LATER_MEMBERSHIP')
                    states[kind] = 'VERIFIED_ABSENT'; continue
                checked = self.root / (kind + '-cleanup-check.json')
                prior_check = checked.exists()
                if prior_check:
                    need(self.disk.read(checked) == proof, 'BUILD_CLEANUP_MARKER')
                else:
                    self.reserve(checked, proof)
                membership = policy_membership(self.call(kind + '_policy', cleanup=True), role)
                need(membership != 'CONDITIONAL', 'BUILD_GRANT_OWNERSHIP_UNKNOWN')
                if membership != 'ABSENT':
                    # One durable removal attempt: uncertainty cannot remove a later grant on retry.
                    need(not prior_check, 'BUILD_CLEANUP_OWNERSHIP_UNCERTAIN')
                    self.reserve(removal, proof)
                    self.call(kind + '_remove', cleanup=True)
                need(policy_membership(self.call(kind + '_policy', cleanup=True), role) == 'ABSENT', 'BUILD_CLEANUP_UNKNOWN')
                self.reserve(absent, proof); states[kind] = 'VERIFIED_ABSENT'
            except BaseException:
                states[kind] = 'UNKNOWN'; residuals.append(kind)
        all_absent = all(v == 'VERIFIED_ABSENT' for v in states.values())
        if not self.persistence:
            residuals.append('PERSISTENCE_UNKNOWN')
        result = {'operationId': self.p['operationId'], 'execution': self.p['execution'], 'status': 'BUILT' if
                  self.j['image'] and all_absent and not residuals and self.j['failure'] is None else 'BUILD_UNCONFIRMED',
                  'sourceCommit': self.p['sourceCommit'], 'archiveSha256': self.p['archiveSha256'],
                  'image': self.j['image'], 'sourceVerified': self.j['sourceVerified'],
                  'registryDigestVerified': self.j['registryDigestVerified'], 'grantsAbsent': all_absent,
                  'cleanup': states, 'residuals': residuals, 'failure': self.j['failure'], 'calls': self.calls}
        try:
            self.disk.atomic(self.root / 'result.json', result)
        except BaseException:
            result['status'] = 'BUILD_UNCONFIRMED'; result['residuals'].append('RESULT_PERSISTENCE_UNKNOWN')
        return result

    def closeout(self):
        self.lock_entry(); self.signals()
        try:
            self.phase_end = min(self.times['cleanupEnd'], self.clock() + 180); self.gate(True)
            proof = {'operationId': self.p['operationId'], 'planSha256': digest(self.p)}
            need(self.disk.read(self.root / 'attempt.json') == proof, 'BUILD_ATTEMPT_BINDING')
            self.reserve(self.root / 'independent-attempt.json', proof)
            self.j = self.disk.read(self.root / 'journal.json')
            need(type(self.j) is dict and set(self.j) == {'operationId', 'planSha256', 'intents', 'submitted',
                 'buildId', 'image', 'sourceVerified', 'registryDigestVerified', 'failure'} and
                 all(self.j[k] == v for k, v in proof.items()) and
                 type(self.j['intents']) is list and len(self.j['intents']) == len(set(self.j['intents'])) and
                 all(x in dict(GRANTS) for x in self.j['intents']), 'BUILD_JOURNAL_SCOPE')
            for key in ('submitted', 'sourceVerified', 'registryDigestVerified'):
                need(type(self.j[key]) is bool, 'BUILD_JOURNAL_SCOPE')
            need(self.j['buildId'] is None or matches(UUID, self.j['buildId']), 'BUILD_JOURNAL_SCOPE')
            need(self.j['image'] is None or matches(re.escape(IMAGE_PREFIX) + '@sha256:' + DIGEST, self.j['image']), 'BUILD_JOURNAL_SCOPE')
            need(self.j['failure'] in (None, 'INTERRUPTED', 'BUILD_TERMINAL_FAILURE', 'BUILD_OUTCOME_UNKNOWN'), 'BUILD_JOURNAL_SCOPE')
            return self.cleanup()
        finally:
            self.ports.close(); self.restore_signals(); self.unlock()

    def adoption_receipt(self, result):
        need(self.p['execution'] == 'EXTERNAL' and type(self.ports) is NativeTransport and
             result.get('execution') == 'EXTERNAL' and result == self.disk.read(self.root / 'result.json') and
             result.get('status') == 'BUILT' and result.get('residuals') == [] and
             result.get('grantsAbsent') is True, 'BUILD_NOT_ADOPTABLE')
        return {k: result[k] for k in ('operationId', 'execution', 'status', 'sourceCommit', 'archiveSha256',
                                     'image', 'sourceVerified', 'registryDigestVerified', 'grantsAbsent')}
