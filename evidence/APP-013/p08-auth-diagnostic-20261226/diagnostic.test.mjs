import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { exercise } from './exercise.mjs';
import { reviewer, rehearse } from './diagnostic.mjs';

test('no connected mode or arbitrary scope can be requested', () => {
  for (const mode of [[], ['--run'], ['--rehearse', '{}']]) {
    assert.throws(() => execFileSync(process.execPath, [
      fileURLToPath(new URL('./diagnostic.mjs', import.meta.url)), ...mode,
    ], { env: {}, stdio: 'pipe' }), error => error.status === 2 && error.stdout.length === 0);
  }
});

test('unrelated scope and failed first attempt both consume a review', async () => {
  let review;
  const proof = await exercise('accepted', scope => { review = reviewer(scope); });
  assert.throws(() => reviewer({ ...proof.scope, revision: 'signmons-calldesk-staging-other' }), /REVISION/);
  const changed = structuredClone(proof);
  changed.scope.jobId = changed.request.jobId = '00000000-0000-4000-8000-000000000041';
  assert.deepEqual(review(changed), { outcome: 'AUTH_OUTCOME_UNKNOWN' });
  assert.throws(() => review(proof), /ALREADY_REVIEWED/);
  const one = reviewer(proof.scope);
  const settled = await Promise.allSettled([1, 2].map(async () => one(proof)));
  assert.deepEqual(settled.map(x => x.status), ['fulfilled', 'rejected']);
  assert.equal(settled[0].value.outcome, 'GUARD_ACCEPTED');
});

test('real guard plus deadline produce fixed, anonymous outcomes', async () => {
  const result = await rehearse();
  assert.equal(result.authentication, 'AUTH_OUTCOME_UNKNOWN');
  assert.equal(result.externalActionAuthorized, false);
  assert.equal(result.workerRootsPurged, 5);
  assert.deepEqual(result.results.refused, {
    outcome: 'GUARD_REFUSED', category: 'TOKEN_REVOKED', elapsedMs: 6740, httpStatus: 401,
  });
  assert.equal(result.results.accepted.outcome, 'GUARD_ACCEPTED');
  assert.equal(result.results.postGuard.outcome, 'POST_GUARD_FAILURE');
  for (const name of ['timeout', 'missing']) {
    assert.deepEqual(result.results[name], { outcome: 'AUTH_OUTCOME_UNKNOWN' });
  }
  assert.doesNotMatch(JSON.stringify(result), /jobId|attemptId|tenantId|operationId|Bearer|revision|fixture/);
});

test('a scoped evidence pair can only produce a redacted offline classification', async () => {
  const envelope = await exercise('refused');
  const scope = JSON.stringify(envelope.scope);
  const proof = JSON.stringify(envelope);
  const read = input => execFileSync(process.execPath, [
    fileURLToPath(new URL('./diagnostic.mjs', import.meta.url)), '--correlate',
  ], { input, env: {}, stdio: 'pipe', timeout: 5000 }).toString();
  const pair = scope + '\n' + proof + '\n';
  const output = JSON.parse(read(pair));
  assert.equal(output.providerAuthenticityVerified, false);
  assert.equal(output.authentication, 'AUTH_OUTCOME_UNKNOWN');
  assert.equal(output.externalActionAuthorized, false);
  assert.equal(output.result.outcome, 'GUARD_REFUSED');
  assert.ok(!JSON.stringify(output).includes(envelope.scope.jobId));
  for (const raw of [pair + pair, proof, pair.replace('{', '{"version":1,'),
    pair.replace(envelope.scope.jobId, envelope.scope.operationId),
    pair.replace('"events":', '"extra":"sentinel","events":'), 'x'.repeat(8193)]) {
    assert.throws(() => read(raw), error => error.status === 2 &&
      !String(error.stderr).includes('sentinel') && !String(error.stdout).includes('sentinel'));
  }
});
