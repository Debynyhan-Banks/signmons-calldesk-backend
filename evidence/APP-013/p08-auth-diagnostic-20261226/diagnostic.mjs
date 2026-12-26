// Offline-only integration. No account, endpoint or bearer argument.
import { isDeepStrictEqual } from 'node:util';
import { correlate } from './correlate.mjs';
import { exercise } from './exercise.mjs';

const modes = Object.freeze({
  accepted: 'GUARD_ACCEPTED', refused: 'GUARD_REFUSED',
  timeout: 'AUTH_OUTCOME_UNKNOWN', missing: 'AUTH_OUTCOME_UNKNOWN',
  postGuard: 'POST_GUARD_FAILURE',
});

export function reviewer(scope) {
  // The scope is supplied before the request, independently of returned events.
  // Consume this capability even when the evidence is unusable.
  if (!scope || typeof scope.operationId !== 'string' ||
      scope.revision !== 'signmons-calldesk-staging-sa1' + scope.operationId.replaceAll('-', '').slice(0, 12)) {
    throw new Error('REVISION');
  }
  const expected = Object.freeze({ ...scope });
  let consumed = false;
  return envelope => {
    if (consumed) throw new Error('ALREADY_REVIEWED');
    consumed = true;
    if (!isDeepStrictEqual(expected, envelope?.scope)) return { outcome: 'AUTH_OUTCOME_UNKNOWN' };
    return correlate(envelope);
  };
}

export async function rehearse() {
  const results = {};
  const consumed = new Set();
  for (const [name, expected] of Object.entries(modes)) {
    let close;
    const evidence = await exercise(name, scope => {
      if (close || consumed.has(scope.operationId)) throw new Error('REPLAY');
      consumed.add(scope.operationId);
      close = reviewer(scope);
    });
    const report = close(evidence);
    if (report.outcome !== expected || evidence.cleanup.rootAbsent !== true ||
        evidence.cleanup.workerExited !== true) throw new Error('UNCONFIRMED');
    results[name] = report;
  }
  return {
    mode: 'SYNTHETIC_ONLY', authentication: 'AUTH_OUTCOME_UNKNOWN',
    workerRootsPurged: consumed.size, providerCalls: 0, release: 'DISABLED',
    externalActionAuthorized: false, results,
  };
}

// Two compact JSON lines over a pipe, expected scope first. No file paths,
// logs or persistent replay store. This only classifies internal consistency.
async function reviewPipe() {
  if (process.stdin.isTTY) throw new Error('PIPE_REQUIRED');
  let raw = '';
  for await (const chunk of process.stdin) {
    if (raw.length + chunk.length > 8192) throw new Error('LIMIT');
    raw += chunk.toString('latin1');
  }
  const lines = raw.split('\n');
  if (lines.length !== 3 || lines[2] !== '') throw new Error('PAIR');
  function decode(line) {
    const value = JSON.parse(line);
    if (JSON.stringify(value) !== line) throw new Error('NONCANONICAL');
    return value;
  }
  const close = reviewer(decode(lines[0]));
  const result = close(decode(lines[1]));
  if (result.outcome === 'AUTH_OUTCOME_UNKNOWN') process.exitCode = 2;
  return {
    mode: 'EVIDENCE_REVIEW_ONLY', providerAuthenticityVerified: false, result,
    authentication: 'AUTH_OUTCOME_UNKNOWN', externalActionAuthorized: false, release: 'DISABLED',
  };
}

if (import.meta.main) {
  try {
    if (process.argv.length !== 3 || !['--rehearse', '--correlate'].includes(process.argv[2])) throw new Error('UNBOUND');
    console.log(JSON.stringify(process.argv[2] === '--rehearse' ? await rehearse() : await reviewPipe()));
  } catch {
    console.error('Offline diagnostic stopped without confirmation.');
    process.exitCode = 2;
  }
}
