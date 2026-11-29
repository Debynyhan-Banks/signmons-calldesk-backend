"""Reconstruct the reviewed archive using committed blobs, never a directory upload."""
import gzip
import io
from pathlib import Path
import subprocess
import tarfile
from contract import HERE, BACKEND, digest, local_bytes, need, strict_json

SOURCE = 'a33d0bedcc3b1386f5c0cbed438daa6bccadc716'
SHA256 = 'b98b4f0f77d44e4f258b29dd140a6111627e4767bc1c9b2fdd624bf1cb58a6bf'
SIZE = 610516


def reconstruct(repo=BACKEND, manifest=None):
    m = manifest if manifest is not None else strict_json(local_bytes(HERE / 'build-inputs.json'))
    need(set(m) == {'sourceCommit', 'selection', 'files', 'archiveSha256', 'archiveBytes', 'fileCount'} and
         m['sourceCommit'] == SOURCE and m['archiveSha256'] == SHA256 and
         m['archiveBytes'] == SIZE and m['fileCount'] == len(m['files']) == 416, 'ARCHIVE_MANIFEST')
    selected = m['selection']
    need(isinstance(selected, list) and len(selected) == len(set(selected)), 'ARCHIVE_SELECTION')
    archive = io.BytesIO()
    with tarfile.open(fileobj=archive, mode='w', format=tarfile.USTAR_FORMAT) as tar:
        for name, pin in sorted(m['files'].items()):
            path = Path(name)
            need(not path.is_absolute() and '..' not in path.parts and str(path) == name and
                 any(name == item or name.startswith(item + '/') for item in selected), 'ARCHIVE_PATH')
            need(set(pin) == {'gitBlob', 'mode', 'sha256', 'bytes'} and pin['mode'] in (0o644, 0o755), 'ARCHIVE_MODE')
            tree = subprocess.run(['/usr/bin/git', 'ls-tree', SOURCE, '--', name], cwd=repo,
                                  capture_output=True, timeout=5, check=True).stdout.decode()
            need(tree == f'{pin["mode"] | 0o100000:06o} blob {pin["gitBlob"]}\t{name}\n', 'ARCHIVE_TREE')
            raw = subprocess.run(['/usr/bin/git', 'cat-file', 'blob', pin['gitBlob']], cwd=repo,
                                 capture_output=True, timeout=5, check=True).stdout
            need(len(raw) == pin['bytes'] and digest(raw) == pin['sha256'], 'ARCHIVE_BLOB')
            info = tarfile.TarInfo(name); info.size = len(raw); info.mode = pin['mode']
            info.mtime = info.uid = info.gid = 0; info.uname = info.gname = ''
            tar.addfile(info, io.BytesIO(raw))
    out = io.BytesIO()
    with gzip.GzipFile(fileobj=out, mode='wb', filename='', mtime=0) as gz:
        gz.write(archive.getvalue())
    raw = out.getvalue()
    need(len(raw) == SIZE and digest(raw) == SHA256, 'ARCHIVE_DIGEST')
    return raw
