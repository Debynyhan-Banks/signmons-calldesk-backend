import assert from 'node:assert/strict';
import test from 'node:test';
import { correlate } from './correlate.mjs';

const base = Date.UTC(2026, 11, 26);
const unknown = { outcome: 'AUTH_OUTCOME_UNKNOWN' };
function fixture(stage = 'AUTH_CONTEXT', category = 'ACCEPTED', httpStatus = 200) {
  const operationId = '00000000-0000-4000-8000-000000000001';
  const jobId = '00000000-0000-4000-8000-000000000002';
  const attemptId = '00000000-0000-4000-8000-000000000003';
  const revision = 'signmons-calldesk-staging-test';
  const identity = { operationId, jobId, revision };
  const record = { version: 1, operationId, attemptId };
  return {
    scope: { version: 1, ...identity, notBefore: '2026-12-26T00:00:00Z', expiresAt: '2026-12-26T01:15:00Z' },
    request: { ...identity, method: 'GET', startedAt: base, completedAt: base + 7999, httpStatus },
    events: [
      { revision, at: base + 100, record: { ...record, event: 'BEGIN', stage: 'ENTRY', category: 'PENDING', elapsedMs: 0 } },
      { revision, at: base + 6841, record: { ...record, event: 'END', stage, category, elapsedMs: 6741 } },
    ],
    cleanup: { operationId, completedAt: base + 8100, workerExited: true, rootAbsent: true },
  };
}

test('only the allowlisted outcome is returned for each consistent status and category', () => {
  for (const [stage, category, httpStatus, outcome] of [
    ['AUTH_CONTEXT', 'ACCEPTED', 200, 'GUARD_ACCEPTED'],
    ['AUTH_CONTEXT', 'ACCEPTED', 500, 'POST_GUARD_FAILURE'],
    ['ENTRY', 'DEV_HEADERS_REJECTED', 403, 'GUARD_REFUSED'],
    ['ENTRY', 'MISSING_BEARER', 401, 'GUARD_REFUSED'],
    ['SDK_ACCESS', 'SDK_CREDENTIAL_INVALID', 401, 'GUARD_REFUSED'],
    ['SDK_VERIFY', 'TOKEN_EXPIRED', 401, 'GUARD_REFUSED'],
    ['ISSUER_AUDIENCE', 'ISSUER_MISMATCH', 401, 'GUARD_REFUSED'],
    ['CLAIMS', 'MISSING_TENANT_IDENTITY', 401, 'GUARD_REFUSED'],
  ]) {
    const input = fixture(stage, category, httpStatus);
    const before = structuredClone(input);
    assert.deepEqual(correlate(input), { outcome, category, elapsedMs: 6741, httpStatus });
    assert.deepEqual(input, before);
  }
});

test('ambiguous, contradictory and missing server outcomes stay unknown', () => {
  for (const [stage, category, status] of [
    ['AUTH_CONTEXT', 'ACCEPTED', null],
    ['AUTH_CONTEXT', 'ACCEPTED', 401],
    ['AUTH_CONTEXT', 'ACCEPTED', 403],
    ['AUTH_CONTEXT', 'ACCEPTED', '200'],
    ['ENTRY', 'DEV_HEADERS_REJECTED', 401],
    ['CLAIMS', 'MISSING_ROLE', 403],
    ['SDK_VERIFY', 'TOKEN_INVALID', 200],
    ['SDK_VERIFY', 'UNKNOWN', 401],
    ['SDK_VERIFY', 'MISSING_ROLE', 401],
    ['ENTRY', 'ACCEPTED', 200],
    ['ENTRY', 'PENDING', 401],
    ['SDK_VERIFY', 'unexpected detail', 401],
  ]) assert.deepEqual(correlate(fixture(stage, category, status)), unknown);
});

test('every field is required and no extra metadata is allowed at any level', () => {
  for (const select of [e => e, e => e.scope, e => e.request, e => e.cleanup,
    e => e.events, e => e.events[0], e => e.events[1], e => e.events[0].record, e => e.events[1].record]) {
    const input = fixture();
    const obj = select(input);
    for (const key of Object.keys(obj)) {
      const old = obj[key];
      delete obj[key];
      assert.deepEqual(correlate(input), unknown, 'missing ' + key);
      obj[key] = old;
    }
    Object.defineProperty(obj, 'privateDetail', { value: 'never include' });
    assert.deepEqual(correlate(input), unknown);
  }
});

test('getters, coercion, inherited data and proxy traps are never used', () => {
  const fail = () => assert.fail('unexpected property or coercion');
  const input = fixture();
  Object.defineProperty(input, 'events', { get: fail });
  for (const value of [null, undefined, 'raw data', input, Object.create(fixture()),
    new Proxy(fixture(), { ownKeys: fail, get: fail, getPrototypeOf: fail })]) {
    assert.deepEqual(correlate(value), unknown);
  }
  assert.deepEqual(correlate(fixture('SDK_VERIFY', { toString: fail }, 401)), unknown);
});

function rejectChanges(changes) {
  for (const change of changes) {
    const e = fixture();
    change(e);
    assert.deepEqual(correlate(e), unknown, change.toString());
  }
}

test('another job, attempt, operation, revision, marker or a duplicate cannot match', () => {
  rejectChanges([
    e => { e.scope.version = 2; },
    e => { e.request.method = 'POST'; },
    e => { e.request.jobId = e.scope.operationId; },
    e => { e.request.operationId = e.scope.jobId; },
    e => { e.scope.jobId = e.request.jobId = 'invalid'; },
    e => { e.scope.jobId = e.request.jobId = e.scope.operationId; },
    e => { e.events[0].revision = 'signmons-calldesk-staging-other'; },
    e => { e.request.revision = 'signmons-calldesk-staging-other'; },
    e => { e.scope.revision = e.request.revision = e.events[0].revision = e.events[1].revision = 'unscoped'; },
    e => { e.events[1].record.version = '1'; },
    e => { e.events[1].record.operationId = e.scope.jobId; },
    e => { e.events[1].record.attemptId = '00000000-0000-4000-8000-000000000004'; },
    e => { e.events[0].record.attemptId = e.events[1].record.attemptId = ''; },
    e => { e.events[0].record.category = 'ACCEPTED'; },
    e => { e.events[0].record.stage = 'SDK_VERIFY'; },
    e => { e.events[0].record.elapsedMs = 1; },
    e => { e.events.reverse(); },
    e => { e.events[1] = e.events[0]; },
    e => { e.events.push(e.events[1]); },
    e => { e.events.splice(0, 1); },
  ]);
});

test('scope, guard duration, protected read deadline and independent cleanup must all agree', () => {
  rejectChanges([
    e => { e.scope.notBefore = '2026-12-25T23:59:59Z'; },
    e => { e.scope.notBefore = '2026-12-26T00:00:00.000Z'; },
    e => { e.scope.expiresAt = '2026-12-26T00:00:00Z'; },
    e => { e.request.startedAt = base - 1; },
    e => { e.request.startedAt = base + 101; },
    e => { e.events[0].at = base + 0.5; },
    e => { e.events[1].at = base + 99; e.events[1].record.elapsedMs = -1; },
    e => { e.events[1].at = NaN; },
    e => { e.events[1].record.elapsedMs = 6742; },
    e => { e.request.completedAt = base + 6840; },
    e => { e.request.completedAt = base + 8000; },
    e => { e.cleanup.operationId = e.scope.jobId; },
    e => { e.cleanup.completedAt = base + 7998; },
    e => { e.cleanup.completedAt = Date.parse(e.scope.expiresAt); },
    e => { e.cleanup.workerExited = false; },
    e => { e.cleanup.rootAbsent = 1; },
  ]);
});
