"""Read-only inputs for the detached SA1 review. No remote or provider adapters."""
import hashlib
import json
import os
from functools import lru_cache
from pathlib import Path
import stat
import subprocess

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
SOURCE = '572bb3bc1f813c4428f68cda0534e260ca8eb3ef'
TREE = '0d58aa64bd9387bd5ac577a80bae190cc9e32c05'
APP = 'evidence/APP-013/'
SA1 = APP + 'p08-sa1-release-local-20261129/'


def need(condition, code):
    if not condition:
        raise ValueError(code)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def dump(obj):
    return (json.dumps(obj, sort_keys=True, indent=2) + '\n').encode()


def git(*args, data=None):
    env = {'PATH': '/usr/bin:/bin', 'GIT_CONFIG_NOSYSTEM': '1',
           'GIT_CONFIG_GLOBAL': os.devnull, 'GIT_ALLOW_PROTOCOL': '',
           'GIT_NO_LAZY_FETCH': '1', 'GIT_TERMINAL_PROMPT': '0'}
    return subprocess.run(['/usr/bin/git', '--no-replace-objects', *args],
                          input=data, cwd=ROOT, env=env, check=True, capture_output=True,
                          timeout=30).stdout


@lru_cache(maxsize=1)
def source_tree():
    need(git('rev-parse', SOURCE + '^{tree}').decode().strip() == TREE, 'SOURCE_TREE')
    files = {}
    for row in git('ls-tree', '-rz', SOURCE).split(b'\0')[:-1]:
        meta, name = row.split(b'\t', 1)
        mode, kind, oid = meta.split()
        if kind == b'blob' and mode in (b'100644', b'100755'):
            files[name.decode()] = (mode, oid)
    return files


def local(path):
    """Refuse symlinks, traversal, special files and oversized inputs before reading."""
    target = ROOT / path
    need(target.is_relative_to(ROOT) and target.relative_to(ROOT).as_posix() == path
         and '..' not in target.parts and target.resolve(strict=True) == target, 'LOCAL_PATH')
    info = target.stat()
    need(stat.S_ISREG(info.st_mode) and info.st_size <= 8 * 1024 * 1024, 'LOCAL_TYPE')
    with target.open('rb') as stream:
        need(os.path.samestat(info, os.fstat(stream.fileno())), 'LOCAL_CHANGED')
        raw = stream.read(info.st_size + 1)
    need(len(raw) == info.st_size, 'LOCAL_SIZE')
    return raw, b'100755' if info.st_mode & stat.S_IXUSR else b'100644'


def read(path):
    """Check worktree bytes and executable bit against the fixed commit, never the index."""
    need(path in source_tree(), 'UNPINNED_INPUT')
    raw, mode = local(path)
    oid = hashlib.sha1(b'blob %d\0' % len(raw) + raw, usedforsecurity=False).hexdigest().encode()
    need(source_tree()[path] == (mode, oid), 'SOURCE_DRIFT')
    return raw
