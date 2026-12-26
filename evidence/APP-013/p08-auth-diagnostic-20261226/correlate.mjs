import { types } from 'node:util';

const unknown = Object.freeze({ outcome: 'AUTH_OUTCOME_UNKNOWN' });
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const staging = /^signmons-calldesk-staging-[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const sdkFailures = new Set([
  'TOKEN_INVALID', 'TOKEN_EXPIRED', 'TOKEN_REVOKED', 'USER_DISABLED',
  'SDK_PERMISSION_DENIED', 'SDK_CREDENTIAL_INVALID', 'SDK_NETWORK_ERROR',
  'SDK_NETWORK_TIMEOUT',
]);

// Only inspect decoded, fixed-shape data. Never call getters or coerce input.
function fields(value, keys, array = false) {
  if (value === null || typeof value !== 'object' || types.isProxy(value)) return false;
  if (array ? !Array.isArray(value) : Object.getPrototypeOf(value) !== Object.prototype) return false;
  if (Reflect.ownKeys(value).length !== keys.length + Number(array)) return false;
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

function validEvent(event, scope) {
  if (!fields(event, ['revision', 'at', 'record']) || event.revision !== scope.revision) return false;
  const record = event.record;
  return fields(record, ['version', 'event', 'operationId', 'attemptId', 'stage', 'category', 'elapsedMs'])
    && record.version === 1 && record.operationId === scope.operationId;
}

// Mirror RequestAuthGuard's actual stage transitions and HTTP exceptions.
function refused(stage, category, httpStatus) {
  if (httpStatus === 403) return stage === 'ENTRY' && category === 'DEV_HEADERS_REJECTED';
  if (httpStatus !== 401) return false;
  switch (stage) {
    case 'ENTRY': return category === 'MISSING_BEARER';
    case 'SDK_ACCESS':
    case 'SDK_VERIFY': return sdkFailures.has(category);
    case 'ISSUER_AUDIENCE': return category === 'ISSUER_MISMATCH' || category === 'AUDIENCE_MISMATCH';
    case 'CLAIMS': return category === 'MISSING_TENANT_IDENTITY' || category === 'MISSING_ROLE';
    default: return false;
  }
}

// The caller supplies one independently scoped attempt and owns replay control.
// Correlation cannot authorize a request or establish payment or booking state.
export function correlate(envelope) {
  if (!fields(envelope, ['scope', 'request', 'events', 'cleanup'])) return unknown;
  const { scope, request, events, cleanup } = envelope;
  if (!fields(scope, ['version', 'operationId', 'jobId', 'revision', 'notBefore', 'expiresAt'])
      || !fields(request, ['operationId', 'jobId', 'revision', 'method', 'startedAt', 'completedAt', 'httpStatus'])
      || !fields(cleanup, ['operationId', 'completedAt', 'workerExited', 'rootAbsent'])
      || !fields(events, ['0', '1'], true) || events.length !== 2) return unknown;

  if (scope.version !== 1 || typeof scope.revision !== 'string' || scope.revision.length > 63
      || !staging.test(scope.revision) || request.revision !== scope.revision
      || request.method !== 'GET' || request.jobId !== scope.jobId
      || request.operationId !== scope.operationId || cleanup.operationId !== scope.operationId
      || cleanup.workerExited !== true || cleanup.rootAbsent !== true) return unknown;

  const begin = events[0], end = events[1];
  if (!validEvent(begin, scope) || !validEvent(end, scope)) return unknown;
  const start = begin.record, finish = end.record;
  const ids = [scope.operationId, scope.jobId, start.attemptId];
  if (!ids.every(id => typeof id === 'string' && uuid.test(id)) || new Set(ids).size !== ids.length
      || finish.attemptId !== start.attemptId || start.event !== 'BEGIN' || finish.event !== 'END'
      || start.stage !== 'ENTRY' || start.category !== 'PENDING' || start.elapsedMs !== 0) return unknown;

  const from = utc(scope.notBefore), until = utc(scope.expiresAt);
  const { startedAt, completedAt, httpStatus } = request;
  const { category, stage, elapsedMs } = finish;
  if (![from, startedAt, begin.at, end.at, completedAt, cleanup.completedAt, until].every(Number.isSafeInteger)
      || until - from > 75 * 60_000 || from > startedAt || startedAt > begin.at || begin.at > end.at
      || end.at > completedAt || completedAt > cleanup.completedAt || cleanup.completedAt >= until
      || completedAt - startedAt >= 8_000 || elapsedMs !== end.at - begin.at) return unknown;

  if (stage === 'AUTH_CONTEXT' && category === 'ACCEPTED' && (httpStatus === 200 || httpStatus === 500)) {
    const outcome = httpStatus === 200 ? 'GUARD_ACCEPTED' : 'POST_GUARD_FAILURE';
    return { outcome, category, elapsedMs, httpStatus };
  }
  if (refused(stage, category, httpStatus)) return { outcome: 'GUARD_REFUSED', category, elapsedMs, httpStatus };
  return unknown;
}
