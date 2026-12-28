import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { reviewer } from './diagnostic.mjs';
import { exercise } from './exercise.mjs';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { compileFunction } from 'node:vm';
import { setTimeout as delay } from 'node:timers/promises';
import { localCapture, reviewPair } from './timing-review.mjs';

const unknown = { outcome: 'AUTH_OUTCOME_UNKNOWN' };
const pair = (expected, evidence) => JSON.stringify(expected) + '\n' + JSON.stringify(evidence) + '\n';

async function fixture(mode) {
  let expected;
  const envelope = await exercise(mode, scope => { expected = scope; });
  return { expected, envelope };
}

function check(expected, envelope, signal) {
  const raw = pair(expected, envelope);
  const report = reviewPair(raw);
  assert.deepEqual(report.result, reviewer(expected)(envelope));
  if (signal !== 'EXACT') assert.deepEqual(report.result, unknown);
  assert.equal(report.timing.signal, signal);
  assert.equal(report.authentication, unknown.outcome);
  assert.equal(report.externalActionAuthorized, false);
  assert.equal(report.providerAuthenticityVerified, false);
  assert.equal(report.release, 'DISABLED');
  assert.doesNotMatch(JSON.stringify(report), /sentinel|jobId|revision|attemptId|operationId|[a-f0-9]{8}-/);
  return report;
}

test('emitter and guard retain the original strict result for every mode', async () => {
  for (const [mode, signal, outcome] of [
    ['accepted', 'EXACT', 'GUARD_ACCEPTED'], ['refused', 'EXACT', 'GUARD_REFUSED'],
    ['postGuard', 'EXACT', 'POST_GUARD_FAILURE'], ['missing', 'UNCONFIRMED', unknown.outcome],
    ['timeout', 'NO_RESPONSE_AT_LIMIT', unknown.outcome],
  ]) {
    const { expected, envelope } = await fixture(mode);
    const report = check(expected, envelope, signal);
    assert.equal(report.result.outcome, outcome);
    assert.deepEqual(report.timing, { signal });
  }
});

test('one millisecond in either direction flags only the spacing, never a strict result', async () => {
  for (const [mode, category, httpStatus] of [
    ['accepted', 'ACCEPTED', 200], ['refused', 'TOKEN_REVOKED', 401], ['postGuard', 'ACCEPTED', 500],
  ]) {
    const { expected, envelope } = await fixture(mode);
    // Simulate a delayed outer timestamp, retaining both real emitted records.
    for (const [which, delta] of [[0, -1], [1, 1]]) {
      const changed = structuredClone(envelope);
      changed.events[which].at++;
      changed.request.completedAt++;
      const report = check(expected, changed, 'SPACING_DIFFERS_BY_ONE_MS');
      assert.deepEqual(report.timing, {
        signal: 'SPACING_DIFFERS_BY_ONE_MS', spacingMs: 6740 + delta, elapsedMs: 6740, category, httpStatus,
      });
    }
  }
});

test('incompatible durations and timestamps outside the request or scope never produce a category', async () => {
  const { expected, envelope } = await fixture('accepted');
  envelope.events[0].at++;
  const start = envelope.request.startedAt;
  for (const [change, signal = 'UNCONFIRMED'] of [
    [e => { e.events[0].at++; }, 'INCONSISTENT_DURATION'],
    [e => { e.events[1].record.elapsedMs = 1; }, 'INCONSISTENT_DURATION'],
    [e => { e.events[0].at--; e.events[1].record.elapsedMs++; }, 'INCONSISTENT_DURATION'],
    [e => { e.events[1].record.elapsedMs = 8000; }, 'INCONSISTENT_DURATION'],
    [e => { e.events[1].record.elapsedMs = -1; }],
    [e => { e.events[1].record.elapsedMs = '6740'; }],
    [e => { e.events[1].at += 0.5; }],
    [e => { e.events[0].at = start - 1; }],
    [e => { e.request.completedAt--; }],
    [e => { e.request.completedAt = e.cleanup.completedAt = start + 8000; }],
    [e => { e.request.completedAt = e.cleanup.completedAt = start + 8001; e.request.httpStatus = null; }],
    [e => { e.cleanup.completedAt = Date.parse(expected.expiresAt); }],
    [e => { e.cleanup.completedAt = start; }],
  ]) {
    const changed = structuredClone(envelope);
    change(changed);
    assert.deepEqual(check(expected, changed, signal).timing, { signal });
  }
  envelope.request.completedAt = envelope.cleanup.completedAt = start + 7999;
  check(expected, envelope, 'SPACING_DIFFERS_BY_ONE_MS');
  for (const update of [{ expiresAt: '2027-01-02T01:15:01Z' }, { notBefore: '2027-01-02T00:00:02Z' },
    { expiresAt: '2027-02-30T00:02:00Z' }, { notBefore: '2027-01-02T00:00:00.000Z' }]) {
    const scope = { ...expected, ...update };
    check(scope, { ...envelope, scope }, 'UNCONFIRMED');
  }
});

test('a skewed pair still needs correct identity, stages, HTTP result and independent cleanup', async () => {
  const { expected, envelope } = await fixture('refused');
  envelope.events[0].at++;
  for (const change of [
    e => { e.scope.jobId = e.request.jobId = e.events[0].record.attemptId; },
    e => { e.request.revision += 'x'; }, e => { e.request.operationId = expected.jobId; },
    e => { e.request.method = 'POST'; }, e => { e.request.jobId = expected.operationId; },
    e => { e.events[1].record.operationId = expected.jobId; },
    e => { e.events[1].record.attemptId = expected.operationId; },
    e => { e.events[0].revision += 'x'; }, e => { e.events[0].record.elapsedMs = 1; },
    e => { e.events.reverse(); }, e => { e.events.push(e.events[1]); },
    e => { e.events[1].record.category = 'ACCEPTED'; },
    e => { e.events[1].record.stage = 'CLAIMS'; }, e => { e.events[1].record.category = 'sentinel'; },
    e => { e.request.httpStatus = 200; }, e => { e.request.httpStatus = 403; },
    e => { e.request.httpStatus = null; }, e => { e.request.httpStatus = '401'; },
    e => { e.cleanup.rootAbsent = false; }, e => { e.cleanup.workerExited = 1; },
    e => { e.cleanup.operationId = expected.jobId; },
  ]) {
    const changed = structuredClone(envelope);
    change(changed);
    assert.deepEqual(check(expected, changed, 'UNCONFIRMED').timing, { signal: 'UNCONFIRMED' });
  }
  for (const select of [e => e, e => e.request, e => e.scope, e => e.cleanup,
    e => e.events[0], e => e.events[1], e => e.events[0].record, e => e.events[1].record]) {
    for (const key of [...Object.keys(select(envelope)), 'extra']) {
      const changed = structuredClone(envelope);
      if (key === 'extra') select(changed).extra = 'sentinel';
      else delete select(changed)[key];
      check(expected, changed, 'UNCONFIRMED');
    }
  }
});

test('pipe preserves unknown exit status and refuses replay, malformed input and extra arguments', async () => {
  const { expected, envelope } = await fixture('accepted');
  const command = fileURLToPath(new URL('./timing-review.mjs', import.meta.url));
  const run = (input, args = ['--correlate']) => spawnSync(process.execPath, [command, ...args],
    { input, env: {}, encoding: 'utf8', timeout: 5000 });
  const raw = pair(expected, envelope);
  const exact = run(raw);
  assert.equal(exact.status, 0);
  assert.deepEqual(JSON.parse(exact.stdout), reviewPair(raw));
  envelope.events[0].at++;
  const skew = run(pair(expected, envelope));
  assert.equal(skew.status, 2);
  assert.deepEqual(JSON.parse(skew.stdout), check(expected, envelope, 'SPACING_DIFFERS_BY_ONE_MS'));
  for (const [input, args] of [[raw + raw], [raw.replace('{', '{"version":1,')], [raw.slice(0, -1)],
    [raw.replace(expected.revision, 'sentinel')], ['sentinel'.repeat(1025)], ['sentinel'],
    [raw, []], [raw, ['--run']], [raw, ['--correlate', 'sentinel']]]) {
    const result = run(input, args);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stderr, /sentinel|jobId|Bearer/);
  }
});

// Load the committed emitter in memory. The default logger must never run.
function loadEmitter() {
  const require = createRequire(import.meta.url);
  const ts = require('typescript');
  const path = new URL('../../../src/auth/auth-diagnostic.ts', import.meta.url);
  const { outputText, diagnostics } = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 },
    reportDiagnostics: true,
  });
  assert.equal(diagnostics.length, 0);
  const exports = {};
  compileFunction(outputText, ['exports', 'require'])(exports, name => {
    if (name === '@nestjs/common') return { Logger: class { constructor() { assert.fail('unexpected logger'); } } };
    assert.ok(['node:crypto', 'node:util'].includes(name));
    return require(name);
  });
  return exports;
}

const emitter = loadEmitter();
function newScope() {
  const operationId = randomUUID();
  const current = Date.now();
  const utc = ms => new Date(ms).toISOString().slice(0, 19) + 'Z';
  return emitter.parseAuthDiagnosticScope(JSON.stringify({
    version: 1, operationId, jobId: randomUUID(),
    revision: 'signmons-calldesk-staging-sa1' + operationId.replaceAll('-', '').slice(0, 12),
    notBefore: utc(current - 1000), expiresAt: utc(current + 60_000),
  }));
}

function begin(scope, now, emit) {
  const { operationId, jobId, revision } = scope;
  const request = { method: 'GET', url: '/jobs/dispatch-board/' + jobId,
    headers: { 'x-request-id': operationId }, rawHeaders: ['x-request-id', operationId] };
  return emitter.beginAuthDiagnostic(scope, false, request, {
    now, emit, environment: () => ({ service: 'signmons-calldesk-staging', revision }),
  });
}

test('real emitter samples survive different logger delays in independent overlapping exercises', async () => {
  async function run(refused) {
    const scope = newScope();
    const strict = reviewer(scope);
    const capture = localCapture(scope);
    const samples = [], arrivals = [];
    const startedAt = Date.now();
    const diagnostic = begin(scope, () => {
      const at = capture.now();
      samples.push(at);
      return at;
    }, line => {
      // Synchronous logger latency after sampling. Neither clock is mocked.
      const slow = (arrivals.length === 0) === refused;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, slow ? 12 : 2);
      arrivals.push(Date.now());
      capture.emit(line);
    });
    await delay(5);
    diagnostic.at(refused ? 'SDK_VERIFY' : 'AUTH_CONTEXT');
    diagnostic.outcome(refused ? 'TOKEN_REVOKED' : 'ACCEPTED');
    diagnostic.finish();
    const { operationId, jobId, revision } = scope;
    const request = { operationId, jobId, revision, method: 'GET', startedAt,
      completedAt: Date.now(), httpStatus: refused ? 401 : 200 };
    const events = capture.take();
    assert.deepEqual(events.map(event => event.at), samples);
    assert.equal(samples.length, 2);
    assert.ok(arrivals.every((time, i) => time > samples[i]));
    assert.deepEqual(capture.take(), []);
    assert.ok(Object.isFrozen(events) && events.every(e => Object.isFrozen(e) && Object.isFrozen(e.record)));
    const cleanup = { operationId, workerExited: true, rootAbsent: true, completedAt: Date.now() };
    const envelope = { scope, request, events, cleanup };
    const result = strict(envelope);
    assert.equal(result.outcome, refused ? 'GUARD_REFUSED' : 'GUARD_ACCEPTED');
    assert.deepEqual(check(scope, envelope, 'EXACT').result, result);
    // Already captured evidence remains as received, even if just 1 ms off.
    const skewed = structuredClone(envelope);
    skewed.events[1].at++;
    const before = pair(scope, skewed);
    check(scope, skewed, 'SPACING_DIFFERS_BY_ONE_MS');
    assert.equal(pair(scope, skewed), before);
    return events[0].record.attemptId;
  }
  const ids = await Promise.all([run(true), run(false)]);
  assert.notEqual(ids[0], ids[1]);
});

test('missing, extra or malformed samples and markers permanently discard the local pair', () => {
  const scope = newScope();
  const unsafe = () => assert.fail('unexpected getter');
  for (const value of [{ ...scope, revision: 'wrong' }, { ...scope, detail: 'sentinel' },
    Object.defineProperty({ ...scope }, 'jobId', { get: unsafe }), new Proxy(scope, { ownKeys: unsafe })]) {
    assert.throws(() => localCapture(value), /^Error: SCOPE$/);
  }
  for (const change of [
    (c, line) => c.emit('sentinel'),
    (c, line) => c.emit(line + ' '),
    (c, line) => c.emit(line.replace('{', '{"extra":"sentinel",')),
    (c, line) => c.emit(line.replace('{', '{"version":1,')),
    (c, line) => c.emit(line.replace(scope.operationId, randomUUID())),
    (c, line) => c.emit(line.replace('ACCEPTED', 'sentinel')),
    (c, line) => c.emit(line.replace(/"elapsedMs":[0-9]+/, '"elapsedMs":8000')),
    (c, line) => c.emit(line + 'x'.repeat(512)),
    (c, line) => { c.emit(line); c.emit(line); },
    (c, line) => { c.now(); c.emit(line); },
    () => {},
  ]) {
    const capture = localCapture(scope);
    const diagnostic = begin(scope, capture.now, line => {
      if (line.includes('"END"')) change(capture, line);
      else capture.emit(line);
    });
    diagnostic.at('AUTH_CONTEXT');
    diagnostic.outcome('ACCEPTED');
    diagnostic.finish();
    assert.deepEqual(capture.take(), []);
    assert.deepEqual(capture.take(), []);
  }
  const empty = localCapture(scope);
  empty.emit('sentinel');
  assert.deepEqual(empty.take(), []);
});

test('one caller cannot promote or annotate another unconfirmed review', () => {
  const first = reviewPair(pair(newScope(), {}));
  assert.throws(() => { first.timing.signal = 'EXACT'; }, TypeError);
  assert.throws(() => { first.timing.detail = 'sentinel'; }, TypeError);
  const next = reviewPair(pair(newScope(), {}));
  assert.deepEqual(next.timing, { signal: 'UNCONFIRMED' });
  assert.deepEqual(next.result, unknown);
});
