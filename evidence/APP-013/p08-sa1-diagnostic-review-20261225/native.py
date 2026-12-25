"""Project dependent manifests in memory. No SDK, launcher or operator imports."""
import json
from functools import cache

from review_lib import APP, SA1, dump, need, read, sha

HTTPS = APP + 'p08-https-output-category-local-20261029/source/'
NATIVE = APP + 'p08-native-entry-local-20261101/source/'
CONNECTED = APP + 'p08-connected-packet-20261110/'
TRANSPORT = NATIVE + 'transports.mjs'
OLD = 'ef113fa8349568a5f0aefdaa53a2b13c53b3af881f90572092e206a1440b2780'
NEW = '0c310ec4c47427faf7a2709fa1748e49955aaae83ae1d3e89bbe2b35ad73dfcd'
RUNTIME = NATIVE + 'source-manifest.json'
TESTS = NATIVE + 'test-manifest.json'
IQ = CONNECTED + 'iq1-source-manifest.json'
SQ = CONNECTED + 'sq1-source-manifest.json'
VM = CONNECTED + 'vm2-source-manifest.json'

# Dependency order and reviewed counts, including the new application's SA1 inputs.
MANIFESTS = {
    HTTPS + 'source-manifest.json': 2,
    RUNTIME: 4,
    TESTS: 1,
    IQ: 7,
    APP + 'p08-key-correction-20261110/source-manifest.json': 8,
    SQ: 8,
    CONNECTED + 'account-containment-source-manifest.json': 8,
    CONNECTED + 'account-containment-read-source-manifest.json': 10,
    VM: 2,
}
HTTPS_LOCKS = {
    'roles': 'p08-exact-role-provisioning-local-20261028/source/role_provisioner.py',
    'restoration': 'p08-restoration-local-20261028/source/restore.py',
    'operator': 'p08-operator-diagnostic-local-20261022/controller.py',
    'firebase': 'p08-authentication-local-20261026/source/auth-adapters.mjs',
    'access': 'p08-access-resolution-local-20261028/source/access_readiness.py',
}


def _edges(path, doc):
    """Yield only repository references. Never open SDK paths from a manifest."""
    base = path.rsplit('/', 1)[0] + '/' if path.startswith((HTTPS, NATIVE)) else ''
    for name in doc['files']:
        yield doc['files'], name, base + name
    if path.startswith(HTTPS):
        need(set(doc['lockedSources']) == set(HTTPS_LOCKS), 'HTTPS_LOCKS')
        for alias, name in HTTPS_LOCKS.items():
            yield doc['lockedSources'], alias, APP + name
        yield doc, 'ownershipSha256', APP + 'p08-oct26-0915-live-result/journal.json'
        for name in doc['producerDependencies']:
            yield doc['producerDependencies'], name, APP + name
    elif path == RUNTIME:
        for name in doc['lockedSources']:
            yield doc['lockedSources'], name, APP + name
    elif path == TESTS:
        yield doc, 'runtimeManifestSha256', RUNTIME
    elif path == VM:
        yield doc['dependencies'], 'iq1ManifestSha256', IQ
        yield doc['dependencies'], 'sq1ManifestSha256', SQ


def project(release):
    """Bind the verified application projection to the reviewed transport change."""
    source = cache(read)  # A fresh snapshot per verification, never cached across runs.
    files = {'artifact.py', 'contract.py', 'build-inputs.json'}
    manifest = SA1 + 'source-manifest.json'
    need(set(release) == {SA1 + f for f in files} | {manifest}, 'RELEASE_SET')
    expected = json.loads(source(manifest))
    for name in files:
        expected['files'][name] = sha(release[SA1 + name])
    need(release[manifest] == dump(expected), 'RELEASE_LINKS')
    need(sha(source(TRANSPORT)) == NEW, 'TRANSPORT_DRIFT')

    revised = {name: sha(raw) for name, raw in release.items()}
    revised[TRANSPORT] = NEW
    proposed = {}
    sdk = {}
    for path, count in MANIFESTS.items():
        original = source(path)
        doc = json.loads(original)
        need(dump(doc) == original, 'MANIFEST_ENCODING')
        if path.startswith(HTTPS) or path in (IQ, SQ):
            pins = doc['sdkReview']['files'] if path.startswith(HTTPS) else doc['sdkFiles']
            size = {IQ: 59, SQ: 61}.get(path, 43)
            need(len(pins) == size and sdk.items() <= pins.items(), 'SDK_DECLARATIONS')
            sdk = pins
        changed = 0
        for mapping, key, target in _edges(path, doc):
            previous = OLD if target == TRANSPORT else sha(source(target))
            need(mapping[key] == previous, 'HISTORICAL_PIN')
            if target in revised:
                need(revised[target] != previous, 'UNCHANGED_INPUT')
                mapping[key] = revised[target]
                changed += 1
        need(changed == count, 'DEPENDENCY_CLOSURE')
        proposed[path] = dump(doc)
        revised[path] = sha(proposed[path])
    return proposed
