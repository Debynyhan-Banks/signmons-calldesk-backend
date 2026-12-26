"""Only the detached mirror can satisfy the reviewed source and path checks."""
import datetime
import hashlib
import io
import unittest
import json
import os
from pathlib import Path
import sys


def offline(event, args):
    if event == 'subprocess.Popen':
        binary, argv, cwd, env = args
        node = '/Users/debynyhanbanks/.nvm/versions/node/v24.12.0/bin/node'
        fixture = Path.cwd()/'evidence/APP-013/p08-native-entry-local-20261101/source/fixture_child.mjs'
        # Only the committed auth-only success harness. Normalize its two file URLs.
        exact = (len(argv) == 6 and argv[:3] == [node, '--input-type=module', '-e']
                 and argv[4:] == ['--', '--run'] and argv[3].count(fixture.parent.as_uri()) == 2
                 and hashlib.sha256(argv[3].replace(fixture.parent.as_uri(), 'FIXTURE').encode()).hexdigest()
                 == '1f94723b498de6d2d2e33673368b5db99b5e36f5b24d850701224b942ca81e05')
        ordinary = (len(argv) == 4 and argv[:2] == [node, str(fixture)]
                and argv[2] in ('--payment-preflight', '--run', '--readback', '--closeout')
                and argv[3] == 'normal')
        if (binary == node and (ordinary or exact) and cwd is None
                and env == {'PATH': '/usr/bin:/bin:/opt/homebrew/bin', 'LANG': 'C'}):
            return
    if event.startswith('socket.') or event in ('subprocess.Popen', 'os.exec', 'os.posix_spawn',
                                               'sqlite3.connect', 'os.system'):
        raise RuntimeError('OFFLINE')
    if event == 'open' and isinstance(args[0], (str, bytes)):
        name = os.fsdecode(args[0])
        if any(x in name for x in ('/.config/', '/.aws/', '/.netrc', 'credentials.db', 'access_tokens.db')):
            raise RuntimeError('PRIVATE')


def check():
    sys.addaudithook(offline)
    root = Path.cwd()
    assert root.name.startswith('signmons-auth-review-') and Path.home() == root
    app = root/'evidence/APP-013'
    sys.path[:0] = [str(app/f) for f in ('p08-native-entry-local-20261101/source',
                                         'p08-sa1-release-local-20261129',
                                         'p08-https-output-category-local-20261029/source',
                                         'p08-connected-packet-20261110')]
    # Preload the actual projected HTTPS module before packet resolves its pinned Mac path.
    import qualification_launch as qualification
    import packet
    import authority
    import contract
    from test_release import release_fixture
    assert packet.q is qualification and root in Path(qualification.__file__).parents
    assert contract.APPLICATION_SOURCE == '572bb3bc1f813c4428f68cda0534e260ca8eb3ef'
    assert contract.APPLICATION_ARCHIVE == '8bd131b753c55bb6d10b202ffa08a6d906ca987c9f4f468c60bd96bdab0b5518'
    contract.verify_local()
    authority.verify_sources()
    qualification.model.verify_local_manifest()
    qualification.model.verify_locked_sources()
    base, pin = qualification.candidate_binding.base()
    assert contract.current_release(base, pin) == contract.DISABLED
    # Separate future auth clock. Synthetic receipts never enter the checkout.
    origin = 1800000000
    value, original, digest, reader = release_fixture(start=origin, end=origin+3600)
    assert original == base and digest == pin
    release = contract.validate_release(value, base, pin, reader)
    scope = release['scope']
    resources = dict(candidate=release['revision'], image=release['image'])
    def stamp(offset):
        return datetime.datetime.fromtimestamp(origin+offset, datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    plan = dict(jobId=scope['jobId'], operationId=scope['operationId'],
                window=dict(start=stamp(480), cutoff=stamp(2460), workEnd=stamp(2820),
                            cleanupEnd=stamp(3480), purgeEnd=stamp(3600)))
    envelope = dict(version=2, purpose='NATIVE_AUTH_QUALIFICATION_ONLY', plan=plan,
                    payment=dict(workEnd=stamp(2760)))
    contract.match_native(release, plan, resources, envelope['payment'])
    def stage(start, cutoff, end, close):
        return dict(start=origin+start, cutoff=origin+cutoff, readEnd=origin+end,
                    closeoutEnd=origin+close, purgeEnd=origin+3600)
    def admission(now):
        return packet.composed_auth_timing(envelope, stage(0,60,120,420), stage(120,180,420,720),
                                           now=origin+now)
    sample = admission(480)
    assert sample['forwardSeconds'] == 1800 and sample['latestAdmission'] == origin+660
    assert admission(659) == sample and sample['openingVerified'] is False
    def refused(action, code):
        try:
            action()
        except Exception as error:
            assert str(error) == code
        else:
            raise AssertionError('EXPECTED_REFUSAL')
    refused(lambda: admission(660), 'PACKET_AUTH_ADMISSION')
    refused(lambda: contract.match_native(release, dict(plan,jobId=scope['operationId']),resources),
            'DIAGNOSTIC_SCOPE_PINS')
    refused(lambda: contract.validate_release(dict(value, revision='foreign'), base, pin, reader),
            'RELEASE_REVISION')
    refused(lambda: contract.validate_release(value, base, pin, lambda _: b'{}'), 'RECEIPT_DIGEST')
    import test_entry
    tests = unittest.defaultTestLoader.loadTestsFromNames([
        'AQ1AuthorityRecoveryTests',
        'JournalContractIntegrationTests.test_aq1_success_stops_after_authentication_and_closes_independently',
    ], test_entry)
    result = unittest.TextTestRunner(stream=io.StringIO()).run(tests)
    assert result.testsRun == 6 and result.wasSuccessful() and not result.skipped
    return dict(nativeTests=result.testsRun, authOnly=True, release='DISABLED', openingVerified=False, authSetup=sample['setupSeconds'],
                settle=sample['settleSeconds'], postSettle=sample['postSettleSeconds'],
                simulatedStartOffset=480, latestAdmissionExclusive=660, cleanupReserve=660, purgeReserve=120,
                manifestSha256=authority.digest((authority.HERE/'source-manifest.json').read_bytes()))


if __name__ == '__main__':
    if len(sys.argv) != 1 or not (__debug__ and sys.flags.isolated and sys.dont_write_bytecode):
        raise SystemExit(2)
    print(json.dumps(check(), sort_keys=True))
