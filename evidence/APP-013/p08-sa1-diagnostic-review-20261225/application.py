"""Reproduce the SA1 archive and review the proposed bindings entirely in memory."""
import gzip
import io
import json
import tarfile

from review_lib import APP, SA1, SOURCE, dump, git, need, read, sha


ORIGINAL = 'a33d0bedcc3b1386f5c0cbed438daa6bccadc716'
MANIFEST = '16335cf4c964facb6e6e3144134d55ed15ae5723e75d69046f4f16de364b8d7b'
INVENTORY = 'b19fe2a6edcacacf226f39a10ed71e8d48366eb1c8dbc1bff53cb04145f39a84'
ARCHIVE = '8bd131b753c55bb6d10b202ffa08a6d906ca987c9f4f468c60bd96bdab0b5518'
ADDED = 'src/payments/checkout-attempt.ts'


def _tree(revision, selection, expected):
    rows = git('ls-tree', '-r', '-z', revision, '--', *selection).split(b'\0')
    need(rows.pop() == b'', 'TREE_TRUNCATED')
    tree = {}
    for row in rows:
        fields, name = row.decode('ascii').split('\t')
        mode, kind, oid = fields.split()
        need(mode == '100644' and kind == 'blob', 'TREE_MODE')
        need(name in expected and name not in tree, 'TREE_PATH')
        tree[name] = oid
    need(tree.keys() == expected, 'TREE_SELECTION')
    return dict(sorted(tree.items()))


def _inventory(revision, baseline):
    expected = set(baseline['files'])
    if revision == SOURCE:
        expected.add(ADDED)
    tree = _tree(revision, baseline['selection'], expected)
    query = ''.join(oid + '\n' for oid in tree.values()).encode('ascii')
    blobs = io.BytesIO(git('cat-file', '--batch', data=query))
    body = io.BytesIO()
    pins = {}
    with tarfile.open(fileobj=body, mode='w', format=tarfile.USTAR_FORMAT) as archive:
        for name, oid in tree.items():
            actual, kind, size = blobs.readline().decode('ascii').split()
            need(actual == oid and kind == 'blob', 'BLOB_ID')
            data = blobs.read(int(size))
            need(len(data) == int(size) and blobs.read(1) == b'\n', 'BLOB_LENGTH')
            if revision == SOURCE:
                need(data == read(name), 'APPLICATION_DRIFT')
            if name == 'Dockerfile':
                for stage in (b'build', b'runtime'):
                    need(data.count(b'FROM node:22-bookworm-slim AS ' + stage + b'\n') == 1,
                         'DOCKER_STAGE')
            info = tarfile.TarInfo(name)
            info.mode, info.size = 0o644, len(data)
            info.uid = info.gid = info.mtime = 0
            info.uname = info.gname = ''
            archive.addfile(info, io.BytesIO(data))
            pins[name] = dict(gitBlob=oid, mode=info.mode, sha256=sha(data), bytes=len(data))
    need(not blobs.read(1), 'EXTRA_BLOB')
    packed = io.BytesIO()
    with gzip.GzipFile(filename='', fileobj=packed, mode='wb', mtime=0, compresslevel=9) as gz:
        gz.write(body.getvalue())
    raw = packed.getvalue()
    need(len(raw) <= 1048576, 'ARCHIVE_SIZE')
    return dict(sourceCommit=revision, selection=baseline['selection'], files=pins,
                fileCount=len(pins), archiveSha256=sha(raw), archiveBytes=len(raw))


def _replace(raw, changes):
    for old, new in changes:
        need(raw.count(old.encode()) == 1, 'LITERAL_COUNT')
        raw = raw.replace(old.encode(), new.encode())
    return raw


def project() -> dict[str, bytes]:
    """Return four detached candidate files. No imports from the live release tools."""
    raw = read(SA1 + 'source-manifest.json')
    need(sha(raw) == MANIFEST, 'RELEASE_MANIFEST')
    manifest = json.loads(raw)
    current = {}
    for prefix, group in ((SA1, 'files'), (APP, 'reuse')):
        for name, pin in manifest[group].items():
            current[prefix + name] = read(prefix + name)
            need(sha(current[prefix + name]) == pin, 'RELEASE_DEPENDENCY')
    need(json.loads(current[SA1 + 'release-binding.json']) == {'status': 'DISABLED', 'version': 1},
         'RELEASE_ENABLED')
    original = current[SA1 + 'build-inputs.json']
    baseline = json.loads(original)
    need(dump(_inventory(ORIGINAL, baseline)) == original, 'BASE_ARCHIVE')
    proposed = _inventory(SOURCE, baseline)
    changed = [p for p, pin in proposed['files'].items() if baseline['files'].get(p) != pin]
    need(ADDED in changed and len(changed) == 10 and proposed['fileCount'] == 417
         and proposed['archiveBytes'] == 616203 and proposed['archiveSha256'] == ARCHIVE,
         'CANDIDATE_ARCHIVE')
    inventory = dump(proposed)
    # This independent digest fixes all 417 pins, their selection, and the exact ten changes.
    need(sha(inventory) == INVENTORY, 'CANDIDATE_INVENTORY')
    common = [(ORIGINAL, SOURCE), (baseline['archiveSha256'], ARCHIVE)]
    artifact = common + [('SIZE = 610516', 'SIZE = 616203'),
                         ("len(m['files']) == 416", "len(m['files']) == 417"),
                         ('count==416', 'count==417')]
    files = {
        'build-inputs.json': inventory,
        'artifact.py': _replace(current[SA1 + 'artifact.py'], artifact),
        'contract.py': _replace(current[SA1 + 'contract.py'], common),
    }
    manifest['files'].update({name: sha(data) for name, data in files.items()})
    files['source-manifest.json'] = dump(manifest)
    return {SA1 + name: data for name, data in files.items()}
