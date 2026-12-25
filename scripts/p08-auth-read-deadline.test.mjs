import assert from 'node:assert/strict';
import test from 'node:test';
import { getEventListeners } from 'node:events';
import {
  authRequestDeadline,
  createPorts,
  responseDeadline,
} from '../evidence/APP-013/p08-native-entry-local-20261101/source/transports.mjs';

// Exercise the production deadline and scope checks without opening a native
// capability, invoking an SDK or touching the archived launch fixtures.
function fixture(t) {
  const start = Date.UTC(2026, 11, 25);
  const at = ms => new Date(start + ms).toISOString();
  let wall = 0;
  let mono = 0;
  t.mock.method(Date, 'now', () => start + wall);
  t.mock.method(performance, 'now', () => mono);
  const timeout = t.mock.method(AbortSignal, 'timeout');
  const plan = {
    operationId: '00000000-0000-4000-8000-000000000001',
    jobId: '00000000-0000-4000-8000-000000000002',
    window: { start: at(0), workEnd: at(90_000), cleanupEnd: at(120_000) },
  };
  const cap = { mode: '--run', e: { runtimeOrigin: 'https://staging.invalid', plan } };
  const url = cap.e.runtimeOrigin + '/jobs/dispatch-board/' + plan.jobId;
  const cancel = new AbortController();
  const options = {
    method: 'GET',
    headers: { 'x-request-id': plan.operationId },
    signal: cancel.signal,
  };
  return {
    at, cap, plan, url, options, cancel,
    bound: (target = url, opts = options, guard = () => {}) =>
      authRequestDeadline(cap, target, opts, guard),
    advance(ms, monotonic = ms) { wall += ms; mono += monotonic; },
    timeouts: () => timeout.mock.calls.map(call => call.arguments[0]),
  };
}

test('one matching request can complete after 6.74 s without changing its HTTP outcome', async t => {
  for (const status of [200, 401]) {
    await t.test(String(status), async t => {
      const f = fixture(t);
      const bound = f.bound();
      let calls = 0;
      const response = await bound.wait(() => {
        calls++;
        f.advance(6741);
        return { status, ok: status === 200 };
      });
      assert.deepEqual(response, { status, ok: status === 200 });
      await bound.wait(() => f.advance(300));
      await bound.dispose(() => f.advance(25), false);
      assert.equal(calls, 1);
      assert.deepEqual(f.timeouts(), [8000]);
      assert.equal(getEventListeners(bound.signal, 'abort').length, 0);
    });
  }
});

for (const phase of ['request', 'body', 'dispose']) {
  test('the hard eight-second limit includes ' + phase + ' and never resets', async t => {
    const f = fixture(t);
    const bound = f.bound();
    const step = async () => {
      await bound.wait(() => f.advance(phase === 'request' ? 8000 : 7200));
      await bound.wait(() => f.advance(phase === 'body' ? 800 : 400));
      await bound.dispose(() => f.advance(400), false);
    };
    await assert.rejects(step, error => bound.isTimeout(error) && error.code === 'NATIVE_IO_TIMEOUT');
    assert.deepEqual(f.timeouts(), [8000]);
    assert.equal(getEventListeners(bound.signal, 'abort').length, 0);
  });
}

test('a shorter caller deadline cancels a stalled request and leaves cleanup possible', async t => {
  const f = fixture(t);
  const bound = f.bound();
  let calls = 0;
  const pending = bound.wait(() => {
    calls++;
    return new Promise(() => {});
  });
  await Promise.resolve();
  const reason = new DOMException('caller deadline', 'TimeoutError');
  f.cancel.abort(reason);
  await assert.rejects(pending, error => error === reason);
  assert.equal(bound.signal.reason, reason);
  assert.equal(calls, 1);
  await bound.dispose(() => f.advance(999), true);
  assert.equal(getEventListeners(bound.signal, 'abort').length, 0);
});

test('an already aborted request does no work and cannot cancel another job read', async t => {
  const f = fixture(t);
  f.cancel.abort();
  const refused = f.bound();
  const other = f.bound(f.url, { ...f.options, signal: new AbortController().signal });
  let called = false;
  await assert.rejects(refused.wait(() => { called = true; }), { name: 'AbortError' });
  assert.equal(called, false);
  assert.equal(await other.wait(() => 42), 42);
});

for (const limit of ['work', 'payment', 'cleanup']) {
  test('an earlier ' + limit + ' deadline wins and no expired request starts', async t => {
    const f = fixture(t);
    if (limit === 'payment') f.cap.e.payment = { workEnd: f.at(2400) };
    else f.plan.window[limit + 'End'] = f.at(2400);
    const bound = f.bound();
    assert.deepEqual(f.timeouts(), [2400]);
    await assert.rejects(bound.wait(() => f.advance(2400, 50)), { code: 'NATIVE_IO_TIMEOUT' });
    assert.throws(() => f.bound(), { code: 'OUTER_DEADLINE' });
    if (limit === 'cleanup') {
      await assert.rejects(bound.dispose(() => assert.fail(), true), { code: 'NATIVE_IO_TIMEOUT' });
    } else {
      await bound.dispose(() => f.advance(100), true);
    }
  });
}

test('failure disposal retains its one-second maximum', async t => {
  const f = fixture(t);
  const bound = f.bound();
  await assert.rejects(bound.dispose(() => f.advance(1000), true), { code: 'NATIVE_IO_TIMEOUT' });
});

test('request scope excludes wrong job, operation, method and closeout', t => {
  const f = fixture(t);
  const refused = { code: 'AUTH_HOST_SCOPE' };
  assert.throws(() => f.bound(f.url + '-other'), refused);
  assert.throws(() => f.bound(f.url + '?extra=1'), refused);
  assert.throws(() => f.bound('https://other.invalid'), refused);
  assert.throws(() => f.bound(f.url, { ...f.options, headers: { 'x-request-id': 'other' } }), refused);
  assert.throws(() => f.bound(f.url, { ...f.options, method: 'POST' }), refused);
  f.cap.mode = '--closeout';
  assert.throws(() => f.bound(), refused);
  assert.deepEqual(f.timeouts(), []);
  assert.throws(() => createPorts(f.cap, {}), { code: 'OUTER_CAPABILITY_REQUIRED' });
});

test('Firebase, signing, key calls and downstream payment transport stay at five seconds', async t => {
  const f = fixture(t);
  f.cap.mode = '--closeout';
  for (const host of ['identitytoolkit', 'iamcredentials', 'apikeys']) {
    const bound = f.bound('https://' + host + '.googleapis.com/v1/example', { method: 'POST' });
    await assert.rejects(bound.wait(() => f.advance(5000)), { code: 'NATIVE_IO_TIMEOUT' });
  }
  const payment = responseDeadline(Date.parse(f.at(30_000)), () => {}, 'PAYMENT_IO_TIMEOUT');
  await assert.rejects(payment.wait(() => f.advance(5000)), { code: 'PAYMENT_IO_TIMEOUT' });
  assert.deepEqual(f.timeouts(), [5000, 5000, 5000]);
});

test('rollback and guard refusal still interrupt the read', async t => {
  const f = fixture(t);
  const bound = f.bound();
  await assert.rejects(bound.wait(() => f.advance(-1, 1)), { code: 'CLOCK_ROLLBACK' });
  const guard = f.bound(f.url, f.options, () => { throw new Error('guard refused'); });
  await assert.rejects(guard.wait(() => assert.fail()), /guard refused/);
});
