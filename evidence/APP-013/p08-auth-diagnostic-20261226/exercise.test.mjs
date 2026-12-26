import { strict as assert } from 'node:assert';
import test from 'node:test';
import { exercise } from './exercise.mjs';

test('rejects unexpected inputs before any worker starts', async () => {
  let count = 0;
  const seen = () => { count++; };
  for (const bad of [null, {}, true, 'external', 'accepted ', ['accepted']]) {
    await assert.rejects(exercise(bad, seen), /EXERCISE_INPUT/);
  }
  await assert.rejects(exercise('accepted', seen, {}), /EXERCISE_INPUT/);
  await assert.rejects(exercise('accepted', {}), /EXERCISE_INPUT/);
  assert.equal(count, 0);
});

test('a refused scope reservation stops before dispatch', async () => {
  await assert.rejects(exercise('accepted', async scope => {
    assert.ok(Object.isFrozen(scope));
    throw new Error('SCOPE_REJECTED');
  }), /SCOPE_REJECTED/);
});

test('concurrent synthetic reads isolate scopes, attempts, virtual clocks and cleanup', async () => {
  const originalNow = Date.now;
  const originalFetch = globalThis.fetch;
  const operationIds = new Set();
  const attempts = new Set();
  const jobs = new Set();
  const modes = [
    ['accepted', 200], ['accepted', 200], ['refused', 401],
    ['postGuard', 500], ['timeout', null], ['missing', 200],
  ];
  await Promise.all(modes.map(async ([name, expectedStatus]) => {
    let registered;
    const proof = await exercise(name, scope => {
      assert.equal(registered, undefined);
      assert.ok(Object.isFrozen(scope));
      assert.equal(scope.revision, 'signmons-calldesk-staging-sa1' + scope.operationId.replaceAll('-', '').slice(0, 12));
      registered = scope;
      operationIds.add(scope.operationId);
      jobs.add(scope.jobId);
    });
    const { scope, request, events, cleanup } = proof;
    assert.equal(scope, registered);
    assert.equal(request.operationId, scope.operationId);
    assert.equal(request.jobId, scope.jobId);
    assert.equal(request.revision, scope.revision);
    assert.equal(request.method, 'GET');
    assert.equal(request.httpStatus, expectedStatus);
    assert.equal(request.completedAt - request.startedAt, name === 'timeout' ? 8000 : 6740);
    assert.ok(Date.parse(scope.notBefore) <= request.startedAt);
    assert.ok(cleanup.completedAt >= request.completedAt);
    assert.ok(cleanup.completedAt < Date.parse(scope.expiresAt));
    assert.equal(cleanup.operationId, scope.operationId);
    assert.equal(cleanup.workerExited, true);
    assert.equal(cleanup.rootAbsent, true);
    assert.equal(events.length, name === 'missing' ? 1 : 2);
    const [begin, end] = events;
    assert.equal(begin.record.event, 'BEGIN');
    assert.equal(begin.record.category, 'PENDING');
    attempts.add(begin.record.attemptId);
    for (const event of events) {
      assert.equal(event.record.attemptId, begin.record.attemptId);
      assert.equal(event.record.operationId, scope.operationId);
      assert.equal(event.revision, scope.revision);
      assert.equal(event.record.elapsedMs, event.at - begin.at);
    }
    if (end) {
      assert.equal(end.record.event, 'END');
      assert.equal(end.record.category, name === 'refused' ? 'TOKEN_REVOKED' : 'ACCEPTED');
      assert.equal(end.record.stage, name === 'refused' ? 'SDK_VERIFY' : 'AUTH_CONTEXT');
      assert.equal(end.record.elapsedMs, 6740);
    }
    assert.doesNotMatch(JSON.stringify(proof), /Bearer|authorization|fixture|synthetic-|P08_AUTH_DIAGNOSTIC|https:/i);
  }));
  assert.equal(operationIds.size, modes.length);
  assert.equal(jobs.size, modes.length);
  assert.equal(attempts.size, modes.length);
  assert.equal(Date.now, originalNow);
  assert.equal(globalThis.fetch, originalFetch);
});
