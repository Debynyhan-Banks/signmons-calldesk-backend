// Offline proof only. Isolate the virtual clock and the synthetic request in
// a read-only child. Neither an HTTP client nor Firebase is constructed.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdtempSync, readFileSync, rmdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { compileFunction } from 'node:vm';

const modes = new Set(['accepted', 'refused', 'timeout', 'missing', 'postGuard']);
const root = fileURLToPath(new URL('../../../', import.meta.url));
const transport = 'evidence/APP-013/p08-native-entry-local-20261101/source/';
const context = 'src/common/context/request-context.ts';
const emitter = 'src/auth/auth-diagnostic.ts';
const guard = 'src/auth/request-auth.guard.ts';
const worker = fileURLToPath(import.meta.url);
const readable = [
  worker, context, emitter, guard, 'node_modules', 'package.json',
  transport + 'transports.mjs', transport + 'authority_bridge.mjs',
].map(name => '--allow-fs-read=' + (name === worker ? name : join(root, name)));

export async function exercise(mode, onScope = () => {}) {
  if (!modes.has(mode) || typeof onScope !== 'function' || arguments.length > 2) {
    throw new Error('EXERCISE_INPUT');
  }
  const operationId = randomUUID();
  const scope = Object.freeze({
    version: 1, operationId, jobId: randomUUID(),
    revision: 'signmons-calldesk-staging-sa1' + operationId.replaceAll('-', '').slice(0, 12),
    notBefore: '2027-01-02T00:00:00Z', expiresAt: '2027-01-02T00:02:00Z',
  });
  await onScope(scope);
  const cwd = mkdtempSync(join(tmpdir(), 'signmons-auth-proof-'));
  let result;
  try {
    // execFile resolves after the child exits and its output streams close.
    const { stdout, stderr } = await promisify(execFile)(process.execPath,
      ['--permission', ...readable, worker, mode, JSON.stringify(scope)],
      { cwd, env: {}, timeout: 15000, killSignal: 'SIGKILL', maxBuffer: 4096 });
    assert.equal(stderr, '');
    result = JSON.parse(stdout);
  } catch {
    throw new Error('EXERCISE_UNCONFIRMED');
  } finally {
    rmdirSync(cwd); // No recursive deletion. Any unexpected file stops the proof.
  }
  assert.equal(lstatSync(cwd, { throwIfNoEntry: false }), undefined);
  const cleanup = {
    operationId, completedAt: result.request.completedAt + 1, workerExited: true, rootAbsent: true,
  };
  return { scope, request: result.request, events: result.events, cleanup };
}

function compile(path, modules) {
  const ts = createRequire(import.meta.url)('typescript');
  const options = {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021,
    experimentalDecorators: true, emitDecoratorMetadata: true, esModuleInterop: true,
  };
  const { outputText, diagnostics } = ts.transpileModule(readFileSync(join(root, path), 'utf8'),
    { fileName: path, compilerOptions: options, reportDiagnostics: true });
  assert.equal(diagnostics.length, 0);
  const exports = {};
  compileFunction(outputText, ['exports', 'require'])(exports, name => {
    assert.ok(Object.hasOwn(modules, name));
    return modules[name];
  });
  return exports;
}

async function simulate(mode, input) {
  assert.ok(modes.has(mode) && process.permission);
  for (const permission of ['fs.write', 'child', 'worker', 'addons']) {
    assert.equal(process.permission.has(permission), false);
  }
  const require = createRequire(import.meta.url);
  const block = () => { throw new Error('OFFLINE_ONLY'); };
  globalThis.fetch = block;
  require('node:net').Socket.prototype.connect = block;
  require('node:dgram').createSocket = block;
  const { authRequestDeadline } = await import(new URL('../p08-native-entry-local-20261101/source/transports.mjs', import.meta.url));
  const nest = require('@nestjs/common');
  const diagnostic = compile(emitter, {
    '@nestjs/common': nest, 'node:crypto': require('node:crypto'), 'node:util': require('node:util'),
  });
  const scope = diagnostic.parseAuthDiagnosticScope(input);
  const { revision, jobId, operationId } = scope;
  const { requestContextMiddleware, getRequestContext, setAuthContext } =
    compile(context, { async_hooks: require('node:async_hooks') });
  const startedAt = Date.parse(scope.notBefore) + 1000;
  let elapsed = 0;
  const events = [];
  const dependencies = {
    now: () => startedAt + elapsed,
    environment: () => ({ service: 'signmons-calldesk-staging', revision }),
    emit(line) {
      const prefix = 'P08_AUTH_DIAGNOSTIC ';
      assert.ok(line.startsWith(prefix));
      const record = JSON.parse(line.slice(prefix.length));
      if (mode !== 'missing' || record.event !== 'END') {
        events.push({ revision, at: startedAt + elapsed, record });
      }
    },
  };
  const { RequestAuthGuard } = compile(guard, {
    '@nestjs/common': nest,
    '../config/app.config': { KEY: 'fixture' },
    '../common/context/request-context': { setAuthContext },
    './firebase-admin.service': { FirebaseAdminService: class {} },
    './auth-diagnostic': {
      beginAuthDiagnostic: (...args) => diagnostic.beginAuthDiagnostic(...args, dependencies),
    },
  });
  const config = {
    devAuthEnabled: false, environment: 'staging', authDiagnosticScope: scope,
    identityIssuer: 'synthetic-issuer', identityAudience: 'synthetic-audience',
  };
  let calls = 0;
  const verifier = {
    async verifyIdToken(value, revoked) {
      assert.equal(value, 'fixture');
      assert.equal(revoked, true);
      calls++;
      elapsed = 6740;
      if (mode === 'refused') throw { code: 'auth/id-token-revoked' };
      return { iss: config.identityIssuer, aud: config.identityAudience,
        tenantId: 'synthetic-tenant', sub: 'synthetic-user', role: 'operator' };
    },
  };
  const instance = new RequestAuthGuard(config, { getAuth: () => verifier });
  const method = 'GET';
  const headers = { 'x-request-id': operationId, authorization: 'Bearer fixture' };
  const url = '/jobs/dispatch-board/' + jobId;
  const req = { method, url, headers, rawHeaders: Object.entries(headers).flat(), header: name => headers[name] };
  const ctx = { switchToHttp: () => ({ getRequest: () => req }) };
  const plan = { operationId, jobId, window: {
    workEnd: '2027-01-02T00:01:30Z', cleanupEnd: scope.expiresAt,
  } };
  // Only the native deadline is used. No createPorts, child authorization or fetch.
  const origin = 'https://staging.invalid';
  const cap = { mode: '--run', e: { runtimeOrigin: origin, plan } };
  Date.now = dependencies.now;
  performance.now = () => elapsed;
  const bound = authRequestDeadline(cap, origin + url, { method, headers }, () => {});
  let httpStatus;
  try {
    httpStatus = await bound.wait(async () => {
      let activation;
      requestContextMiddleware(req, null, () => {
        activation = instance.canActivate(ctx).then(accepted => {
          assert.equal(accepted, true);
          assert.equal(getRequestContext().tenantId, 'synthetic-tenant');
          if (mode === 'timeout') elapsed = 8000;
          return mode === 'postGuard' ? 500 : 200;
        });
      });
      return activation.catch(error => {
        if (!(error instanceof nest.UnauthorizedException)) throw error;
        return error.getStatus();
      });
    });
  } catch (error) {
    if (!bound.isTimeout(error)) throw error;
    httpStatus = null;
  }
  assert.equal(calls, 1);
  assert.equal(getRequestContext(), undefined);
  const request = { operationId, jobId, revision, method, startedAt, completedAt: Date.now(), httpStatus };
  return { request, events };
}

if (import.meta.main) {
  try {
    assert.equal(process.argv.length, 4);
    process.stdout.write(JSON.stringify(await simulate(process.argv[2], process.argv[3])));
  } catch {
    process.exitCode = 1;
  }
}
