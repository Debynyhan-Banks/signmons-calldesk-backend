"""Read and verify the detached disabled candidate. Never import its contents."""
import hashlib
import json
import os
from pathlib import Path
import stat
import sys

HERE = Path(__file__).absolute().parent
TREE = HERE/'tree'
POLL = HERE.parent/'p08-polling-review-20261226'
DIAGNOSTIC = HERE.parent/'p08-sa1-diagnostic-review-20261225'
RECORD = POLL/'poll_projection.json'
BINDING = HERE.parent/'p08-sa1-release-local-20261129/release-binding.json'
RECORD_SHA = '99e6d218edc1f763e7b146ff539b904a06a55060f16e24009acdc20344e375ae'
SOURCES = {
    POLL/'poll_projection.py': '62e45f15ced0ba7609356ad2637202923e27ae5b0b81feee0949729440abf6b5',
    DIAGNOSTIC/'application.py': '668a18cdcdaca2644d6e4d7fe39287b9dd67df2aa69ee5bb66c2d2d8e806f854',
    DIAGNOSTIC/'native.py': '1d13b2d5b26dc5b73f36c86552e16887e47ab015a43fb7352479fab8113b5954',
    DIAGNOSTIC/'review_lib.py': 'eb75c5ecef276650c5e65da0369250cd9d3b3de28ba61b6db6a4c49ce7bd5f47',
    DIAGNOSTIC/'verify.py': '87a3e213fe489088d4a28c9fceb4a24c10ede43e4952b9776160a47f29571236',
}


def need(condition, code):
    if not condition:
        raise ValueError(code)


def read(path, pin):
    info = path.lstat()
    need(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size <= 8*1024*1024
         and stat.S_IMODE(info.st_mode) in (0o600, 0o644) and path.resolve() == path, 'FILE')
    with open(path, 'rb', opener=lambda p, f: os.open(p, f | os.O_NOFOLLOW | os.O_NONBLOCK)) as stream:
        need(os.path.samestat(info, os.fstat(stream.fileno())), 'REPLACED')
        data = stream.read(info.st_size + 1)
        for after in (os.fstat(stream.fileno()), path.lstat()):
            need(os.path.samestat(info, after) and info.st_ctime_ns == after.st_ctime_ns, 'CHANGED')
    need(len(data) == info.st_size and hashlib.sha256(data).hexdigest() == pin, 'PIN')
    return data


def rebuild():
    for path, pin in SOURCES.items():
        read(path, pin)
        if path.stem in sys.modules:
            need(getattr(sys.modules[path.stem], '__file__', None) == str(path), 'MODULE')
    saved = sys.path[:]
    try:
        sys.path[:0] = [str(DIAGNOSTIC), str(POLL)]
        import poll_projection as poll
    finally:
        sys.path[:] = saved
    need(all(sys.modules[path.stem].__file__ == str(path) for path in SOURCES), 'IMPORT')
    files, record = poll.project(poll.verify.project())
    need(poll.dump(record) == read(RECORD, RECORD_SHA), 'REVIEW')
    return files, record['candidateSha256']


def inventory(root, pins):
    children = {}
    for name in pins:
        path = Path(name)
        for parent in path.parents:
            children.setdefault(root/parent, set()).add(path.name)
            path = parent
    for directory, names in sorted(children.items()):
        mode = directory.lstat().st_mode
        need(stat.S_ISDIR(mode) and stat.S_IMODE(mode) in (0o700, 0o755)
             and directory.resolve() == directory and set(os.listdir(directory)) == names, 'INVENTORY')


def load() -> dict[str, bytes]:
    """Return exactly the 14 validated backend-relative replacements."""
    try:
        expected, pins = rebuild()
        need(len(pins) == 14 and pins.keys() == expected.keys(), 'COUNT')
        inventory(TREE, pins)
        files = {name: read(TREE/name, pin) for name, pin in pins.items()}
        need(files == expected, 'PROJECTION')
        manifest = json.loads(files['evidence/APP-013/p08-sa1-release-local-20261129/source-manifest.json'])
        binding = read(BINDING, manifest['files']['release-binding.json'])
        need(json.loads(binding) == {'status': 'DISABLED', 'version': 1}, 'RELEASE')
        return files
    except OSError as exc:
        raise ValueError('CANDIDATE_PATH') from exc
