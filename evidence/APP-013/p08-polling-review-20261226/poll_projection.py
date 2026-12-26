"""Construct the review-only Build change. Never write to a release checkout."""
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent/'p08-sa1-diagnostic-review-20261225'))
import native
import verify
from review_lib import SA1, dump, need, read, sha

BUILD = SA1+'build.py'
MANIFEST = SA1+'source-manifest.json'
BEFORE = '9ac3c37351b521c8f7599397bfcdd23e619343f56a58437b9a39cd3b5228c497'
OLD = b"""                self.wait(max(0, target - self.monotonic()))
"""
NEW = b"""                delay = target - self.monotonic()
                if delay > 0:
                    self.wait(delay)
                # A slow response or scheduler delay can span several slots.
                # Keep the newest due observation, including the final one.
                self.gate()
                if ordinal < t.BUILD_POLLS - 1:
                    following = started + (ordinal + 1) * t.BUILD_POLL_SPAN / (t.BUILD_POLLS - 1)
                    if self.monotonic() >= following:
                        continue
"""


def digest_map(pins):
    return sha(json.dumps(pins,sort_keys=True,separators=(',',':')).encode())


def project(prior):
    need(digest_map({k:sha(v) for k,v in prior.items()}) == verify.CLOSURE,'BASE')
    original = read(BUILD)
    need(sha(original)==BEFORE and original.count(OLD)==1,'POLL_SOURCE')
    updated = {BUILD:original.replace(OLD,NEW)}
    manifest = json.loads(prior[MANIFEST])
    need(manifest['files']['build.py']==BEFORE,'POLL_PIN')
    manifest['files']['build.py'] = sha(updated[BUILD])
    updated[MANIFEST] = dump(manifest)
    edges = {MANIFEST:1}
    for path, count in zip(native.MANIFESTS,(1,2,1,4,5,5,5,7,2),strict=True):
        document = json.loads(prior[path])
        changed = 0
        for mapping,key,target in native._edges(path,document):
            if target in updated:
                old = original if target==BUILD else prior[target]
                need(mapping[key]==sha(old),'PRIOR_LINK')
                mapping[key] = sha(updated[target])
                changed += 1
        need(changed==count,'CLOSURE')
        edges[path] = changed
        updated[path] = dump(document)
    result = prior | updated
    for path in native.MANIFESTS:
        for mapping,key,target in native._edges(path,json.loads(result[path])):
            if target in result:
                need(mapping[key]==sha(result[target]),'PROJECTED_LINK')
    pins = {name:sha(raw) for name,raw in result.items()}
    need(len(pins)==14 and sum(edges.values())==33,'REVIEW')
    return result,dict(priorProjection=verify.CLOSURE,projectionSha256=digest_map(pins),
                       originalBuild=BEFORE,candidateSha256=pins,changedLinks=edges,
                       source=verify.SOURCE,release='DISABLED',externalActionAuthorized=False)


def stage(root):
    # The caller owns a private temporary mirror populated by mirror.populate.
    need(root==root.resolve() and root.name.startswith('signmons-poll-proof-')
         and not (root/'.git').exists() and (root/SA1).resolve()==root/SA1,'PRIVATE_ROOT')
    prior = {}
    review = json.loads(read_review())
    for name,pin in review['candidateSha256'].items():
        path = root/name
        need(path.resolve()==path and sha(path.read_bytes())==pin,'MIRROR_SOURCE')
        prior[name] = path.read_bytes()
    updated, record = project(prior)
    need((HERE/'poll_projection.json').read_bytes()==dump(record),'REVIEW_DRIFT')
    for name in [BUILD,MANIFEST,*native.MANIFESTS]:
        path = root/name
        need(path.resolve()==path and path.stat().st_nlink==1 and
             path.read_bytes()==(read(BUILD) if name==BUILD else prior[name]),'MIRROR_DRIFT')
        path.write_bytes(updated[name])
    return record


def read_review():
    raw,mode = verify.local(verify.PREFIX+'review.json')
    need(sha(raw)=='d2a0a887d7e0dddb7f811bd6cd1ed7f83eecb391c782d58d7922640125de5f86'
         and mode==b'100644','PRIOR_REVIEW')
    return raw


if __name__=='__main__':
    need(sys.argv[1:] in (['--check'],['--review']),'OFFLINE_ONLY')
    changes = verify.project()
    need(verify.records(changes)['review.json']==read_review(),'PRIOR')
    raw = dump(project(changes)[1])
    if sys.argv[1]=='--check':
        need((HERE/'poll_projection.json').read_bytes()==raw,'REVIEW_DRIFT')
        print('Polling projection verified. Release disabled.')
    else:
        sys.stdout.buffer.write(raw)
