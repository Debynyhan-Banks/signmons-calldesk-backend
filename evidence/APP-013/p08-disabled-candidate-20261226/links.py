"""Check repository links in the disabled overlay without loading a runner or SDK."""
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent.parent/'p08-sa1-diagnostic-review-20261225'))
import native
from review_lib import APP, SA1, SOURCE, git, need, read, sha

BASE = 'b127e25ae42586da33ac0c5600edb32e1e34499c'
PROJECTION = 'c9f9d375550d0b3d47bf1d86f697115735c179a3041fb542ac9cc3a18d317f08'
MANIFEST = SA1+'source-manifest.json'


def _check(changes):
    # Fix the whole overlay identity before interpreting any manifest path.
    need(type(changes) is dict and len(changes)==14, 'INVENTORY')
    overlay = changes.copy()
    need(all(type(k) is str and type(v) is bytes for k,v in overlay.items()), 'OVERLAY_TYPE')
    pins = {k:sha(v) for k,v in overlay.items()}
    need(sha(json.dumps(pins,sort_keys=True,separators=(',',':')).encode())==PROJECTION, 'PROJECTION')

    doc = json.loads(overlay[MANIFEST])
    links = [(prefix+name,value) for field,prefix in (('files',SA1),('reuse',APP))
             for name,value in doc[field].items()]
    release = len(links)
    # _edges enumerates repository references only, excluding SDK inventories.
    for path in native.MANIFESTS:
        for mapping,key,target in native._edges(path,json.loads(overlay[path])):
            links.append((target,mapping[key]))
    need(all(path.startswith(APP) and '..' not in Path(path).parts for path,_ in links), 'LINK_PATH')
    fixed = tuple(sorted({path for path,_ in links}-pins.keys()))
    need(len(fixed)==104 and git('ls-tree','-rz',SOURCE,'--',*fixed)==
         git('ls-tree','-rz',BASE,'--',*fixed), 'UNCHANGED_TREE')
    sources = {path:sha(read(path)) for path in fixed}
    hashes = sources | pins
    need(all(hashes[path]==expected for path,expected in links), 'SOURCE_LINK')
    projected = sum(path in pins for path,_ in links)
    need((len(native.MANIFESTS),release,len(links),projected)==(9,24,413,53), 'LINK_COUNT')
    return dict(manifests=1+len(native.MANIFESTS),sa1Links=release,nativeLinks=len(links)-release,
                totalLinks=len(links),candidateLinks=projected,unchangedLinks=len(links)-projected,
                unchangedFiles=len(fixed)),fixed


def verify(changes):
    """Return counts for the complete reviewed repository dependency graph."""
    return _check(changes)[0]


def unchanged(changes):
    """Return sorted backend-relative paths for the lead's commit check."""
    return _check(changes)[1]
