// Offline only. Same two compact JSON lines as diagnostic.mjs --correlate.
// The strict reviewer always receives the original evidence. No adjusted pair
// is constructed. A difference can flag a review need, never its cause.
import { isDeepStrictEqual, types } from 'node:util';
import { reviewer } from './diagnostic.mjs';

const unknown = 'AUTH_OUTCOME_UNKNOWN';
const unconfirmed = Object.freeze({ signal: 'UNCONFIRMED' });
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const failures = new Set([
  'TOKEN_INVALID', 'TOKEN_EXPIRED', 'TOKEN_REVOKED', 'USER_DISABLED',
  'SDK_PERMISSION_DENIED', 'SDK_CREDENTIAL_INVALID', 'SDK_NETWORK_ERROR',
  'SDK_NETWORK_TIMEOUT',
]);

// Require plain data even when the offline fixture supplies its scope directly.
function fields(value, keys) {
  if (!value || typeof value !== 'object' || types.isProxy(value)
      || Object.getPrototypeOf(value) !== Object.prototype || Reflect.ownKeys(value).length !== keys.length) return false;
  return keys.every(key => {
    const property = Object.getOwnPropertyDescriptor(value, key);
    return property?.enumerable && Object.hasOwn(property, 'value');
  });
}

function utc(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value.replace('Z', '.000Z') ? ms : NaN;
}

function expectedStatuses({ stage, category }) {
  if (stage === 'AUTH_CONTEXT' && category === 'ACCEPTED') return [200, 500];
  if (stage === 'ENTRY' && category === 'DEV_HEADERS_REJECTED') return [403];
  if ((stage === 'ENTRY' && category === 'MISSING_BEARER')
      || (['SDK_ACCESS', 'SDK_VERIFY'].includes(stage) && failures.has(category))
      || (stage === 'ISSUER_AUDIENCE' && ['ISSUER_MISMATCH', 'AUDIENCE_MISMATCH'].includes(category))
      || (stage === 'CLAIMS' && ['MISSING_TENANT_IDENTITY', 'MISSING_ROLE'].includes(category))) return [401];
  return [];
}

const scopeKeys = ['version', 'operationId', 'jobId', 'revision', 'notBefore', 'expiresAt'];
const recordKeys = ['version', 'event', 'operationId', 'attemptId', 'stage', 'category', 'elapsedMs'];
const prefix = 'P08_AUTH_DIAGNOSTIC ';

// For a NEW offline exercise only. Pass now and emit to beginAuthDiagnostic
// together with the exercise's synthetic environment. Each call to now samples
// the clock once. Its matching synchronous emit consumes exactly that sample.
// No arrival timestamp, log reader, reconstructed END or replay of old input.
export function localCapture(scope) {
  if (!fields(scope, scopeKeys)) throw new Error('SCOPE');
  const { operationId, jobId, revision } = scope;
  const from = utc(scope.notBefore), until = utc(scope.expiresAt);
  if (scope.version !== 1 || ![operationId, jobId].every(id => typeof id === 'string' && uuid.test(id))
      || operationId === jobId || revision !== 'signmons-calldesk-staging-sa1' + operationId.replaceAll('-', '').slice(0, 12)
      || !Number.isFinite(from) || !Number.isFinite(until) || until <= from || until - from > 75 * 60_000) {
    throw new Error('SCOPE');
  }

  const events = [];
  let sample, stopped = false;
  function stop() {
    stopped = true;
    sample = undefined;
    events.length = 0;
  }
  function now() {
    const at = Date.now();
    if (stopped || sample !== undefined || events.length >= 2 || !Number.isSafeInteger(at)
        || at < from || at >= until) stop();
    else sample = at;
    return at;
  }
  function emit(line) {
    const at = sample;
    sample = undefined;
    if (stopped || at === undefined || typeof line !== 'string' || line.length > 512
        || Buffer.byteLength(line) > 512 || !line.startsWith(prefix)) return stop();
    try {
      const record = decode(line.slice(prefix.length));
      if (!fields(record, recordKeys) || record.version !== 1 || record.operationId !== operationId
          || typeof record.attemptId !== 'string' || !uuid.test(record.attemptId)
          || [operationId, jobId].includes(record.attemptId)) return stop();
      const begin = events[0];
      if (!begin) {
        if (record.event !== 'BEGIN' || record.stage !== 'ENTRY'
            || record.category !== 'PENDING' || record.elapsedMs !== 0) return stop();
      } else if (record.event !== 'END' || record.attemptId !== begin.record.attemptId
          || !expectedStatuses(record).length || at < begin.at || at - begin.at >= 8000
          || record.elapsedMs !== at - begin.at) return stop();
      events.push(Object.freeze({ revision, at, record: Object.freeze(record) }));
    } catch {
      stop();
    }
  }
  function take() {
    const pair = events.length === 2 && !stopped ? events.slice() : [];
    stop();
    return Object.freeze(pair);
  }
  return Object.freeze({ now, emit, take });
}

function inspect(expected, envelope) {
  if (!fields(envelope, ['scope', 'request', 'events', 'cleanup'])) return unconfirmed;
  const { scope, request, events, cleanup } = envelope;
  if (!isDeepStrictEqual(expected, scope)
      || !fields(scope, scopeKeys)
      || !fields(request, ['operationId', 'jobId', 'revision', 'method', 'startedAt', 'completedAt', 'httpStatus'])
      || !fields(cleanup, ['operationId', 'completedAt', 'workerExited', 'rootAbsent'])
      || !Array.isArray(events) || events.length !== 2) return unconfirmed;

  // reviewer(expected) already enforced the operation-derived staging revision.
  const { operationId, jobId, revision } = scope;
  if (scope.version !== 1 || request.revision !== revision || request.jobId !== jobId
      || request.operationId !== operationId || request.method !== 'GET'
      || cleanup.operationId !== operationId || cleanup.workerExited !== true || cleanup.rootAbsent !== true
      || !events.every(event => fields(event, ['revision', 'at', 'record']) && event.revision === revision
        && fields(event.record, recordKeys)
        && event.record.version === 1 && event.record.operationId === operationId)) return unconfirmed;

  const [begin, end] = events;
  const start = begin.record, finish = end.record;
  const ids = [operationId, jobId, start.attemptId];
  if (!ids.every(id => typeof id === 'string' && uuid.test(id)) || new Set(ids).size !== 3
      || start.attemptId !== finish.attemptId || start.event !== 'BEGIN' || finish.event !== 'END'
      || start.stage !== 'ENTRY' || start.category !== 'PENDING' || start.elapsedMs !== 0) return unconfirmed;

  const { startedAt, completedAt, httpStatus } = request;
  const { elapsedMs, category } = finish;
  const from = utc(scope.notBefore), until = utc(scope.expiresAt);
  const timeline = [from, startedAt, begin.at, end.at, completedAt, cleanup.completedAt, until];
  if (!timeline.every(Number.isSafeInteger) || until - from > 75 * 60_000
      || timeline.some((time, i) => i > 0 && time < timeline[i - 1])
      || cleanup.completedAt >= until || !Number.isSafeInteger(elapsedMs) || elapsedMs < 0) return unconfirmed;

  const requestMs = completedAt - startedAt;
  const spacingMs = end.at - begin.at;
  const statuses = expectedStatuses(finish);
  if (!statuses.length) return unconfirmed;
  if (httpStatus === null && requestMs === 8000 && elapsedMs === spacingMs && elapsedMs < 8000) {
    return { signal: 'NO_RESPONSE_AT_LIMIT' };
  }
  if (requestMs >= 8000 || !statuses.includes(httpStatus)) return unconfirmed;
  if (elapsedMs > requestMs || Math.abs(spacingMs - elapsedMs) > 1) {
    return { signal: 'INCONSISTENT_DURATION' };
  }
  if (Math.abs(spacingMs - elapsedMs) !== 1) return unconfirmed;
  return { signal: 'SPACING_DIFFERS_BY_ONE_MS', spacingMs, elapsedMs, category, httpStatus };
}

function decode(line) {
  const value = JSON.parse(line);
  if (JSON.stringify(value) !== line) throw new Error('NONCANONICAL');
  return value;
}

// One stdin pair per invocation. The caller supplies the pre-dispatch scope
// and owns provenance and replay protection across processes.
export function reviewPair(raw) {
  if (typeof raw !== 'string' || raw.length > 8192 || /[^\x20-\x7e\n]/.test(raw)) throw new Error('INPUT');
  const lines = raw.split('\n');
  if (lines.length !== 3 || lines[2] !== '') throw new Error('PAIR');
  const expected = decode(lines[0]);
  const close = reviewer(expected);
  const envelope = decode(lines[1]);
  const result = close(envelope);
  return {
    mode: 'EVIDENCE_REVIEW_ONLY', providerAuthenticityVerified: false, result,
    timing: result.outcome === unknown ? inspect(expected, envelope) : { signal: 'EXACT' },
    authentication: unknown, externalActionAuthorized: false, release: 'DISABLED',
  };
}

if (import.meta.main) {
  try {
    if (process.argv.length !== 3 || process.argv[2] !== '--correlate' || process.stdin.isTTY) {
      throw new Error('PIPE_REQUIRED');
    }
    let raw = '';
    for await (const chunk of process.stdin) {
      if (raw.length + chunk.length > 8192) throw new Error('LIMIT');
      raw += chunk.toString('latin1');
    }
    const report = reviewPair(raw);
    if (report.result.outcome === unknown) process.exitCode = 2;
    process.stdout.write(JSON.stringify(report) + '\n');
  } catch {
    process.stderr.write('Offline timing review stopped without confirmation.\n');
    process.exitCode = 2;
  }
}
