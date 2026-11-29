"""Strict SA1 adapter for the retained deployment renderer, never the correction transaction."""
import importlib.util
import sys
from contract import APP, canonical, digest, need, validate_release, validate_scope


class Deployment:
    def __init__(self, release, base, base_sha, return_url, cloud, health, receipt_reader=None):
        self.release = validate_release(release, base, base_sha, receipt_reader, for_deployment=True)
        need(self.release['status'] == 'PREPARED', 'DEPLOY_RELEASE_DISABLED')
        path = APP / 'p08-key-correction-20261110/correction.py'; old = list(sys.path)
        try:
            sys.path.insert(0, str(path.parent))
            spec = importlib.util.spec_from_file_location('sa1_deployment_reuse', path)
            reuse = importlib.util.module_from_spec(spec); spec.loader.exec_module(reuse)
        finally:
            sys.path[:] = old
        self.once = False
        self.delegate = reuse.Deployment(base['stripeVersion'], base['candidate'], return_url,
                                         self._cloud, health)
        self.cloud = cloud; m = self.delegate.m
        m.IMAGE = self.release['image']; m.REVISION = self.release['revision']
        m.SUFFIX = m.REVISION.removeprefix(m.SERVICE + '-')
        m.PLAIN_ENV['SIGNMONS_AUTH_DIAGNOSTIC_SCOPE'] = canonical(self.release['scope'])
        from urllib.parse import urlsplit
        u = urlsplit(return_url)
        need(u.scheme == 'https' and u.hostname and not u.username and not u.password and
             not u.query and not u.fragment, 'DEPLOY_RETURN_URL')
        need(all(type(v) is str and '~' not in v for v in m.PLAIN_ENV.values()), 'DEPLOY_ENV_DELIMITER')

    def _cloud(self, args, kwargs):
        args = list(args); m = self.delegate.m
        if args[:2] == ['run', 'deploy']:
            original = '--set-env-vars=' + ','.join(f'{k}={v}' for k, v in sorted(m.PLAIN_ENV.items()))
            need(args.count(original) == 1 and sum(x.startswith('--set-env-vars=') for x in args) == 1,
                 'DEPLOY_ENV_VECTOR')
            args[args.index(original)] = '--set-env-vars=^~^' + '~'.join(f'{k}={v}' for k, v in sorted(m.PLAIN_ENV.items()))
        value = self.cloud(args, kwargs)
        if args[:3] == ['run', 'revisions', 'describe']:
            need(type(value) is dict, 'DEPLOY_REVISION_OUTPUT')
            containers = value.get('spec', {}).get('containers')
            need(type(containers) is list and len(containers) == 1 and type(containers[0]) is dict, 'DEPLOY_CONTAINERS')
            need(containers[0].get('image') == self.release['image'], 'DEPLOY_IMAGE')
            rows = containers[0].get('env')
            need(type(rows) is list and len(rows) == 20 and all(type(x) is dict and
                 type(x.get('name')) is str for x in rows), 'DEPLOY_ENV_SHAPE')
            need(len({x['name'] for x in rows}) == len(rows), 'DEPLOY_ENV_DUPLICATE')
            for row in rows:
                name = row['name']
                if name in m.PLAIN_ENV:
                    need(row == {'name': name, 'value': m.PLAIN_ENV[name]}, 'DEPLOY_ENV_LITERAL')
                else:
                    need(set(row) == {'name', 'valueFrom'} and type(row['valueFrom']) is dict and
                         set(row['valueFrom']) == {'secretKeyRef'} and
                         type(row['valueFrom']['secretKeyRef']) is dict and
                         set(row['valueFrom']['secretKeyRef']) == {'name', 'key'}, 'DEPLOY_ENV_SECRET')
        return value

    def deploy(self):
        need(not self.once, 'DEPLOY_ATTEMPT_CONSUMED'); self.once = True
        return self.delegate.deploy()

    def readback(self):
        return self.delegate.readback()


def render_inventory(release, base, return_url):
    """Render the existing command without executing it or pretending to adopt a release."""
    path=APP/'p08-key-correction-20261110/correction.py'
    import transport
    reuse=transport.load('p08-key-correction-20261110/correction.py','sa1_inventory_renderer')
    captured=[]
    delegate=reuse.Deployment(base['stripeVersion'],base['candidate'],return_url,
                              lambda args,kw:captured.append((args,kw)),lambda *a:None)
    m=delegate.m;m.IMAGE=release['image'];m.REVISION=release['revision'];m.SUFFIX=m.REVISION.removeprefix(m.SERVICE+'-')
    m.PLAIN_ENV['SIGNMONS_AUTH_DIAGNOSTIC_SCOPE']=canonical(validate_scope(release['scope']))
    need(all(type(v) is str and '~' not in v for v in m.PLAIN_ENV.values()),'DEPLOY_ENV_DELIMITER')
    delegate.deploy();need(len(captured)==1,'DEPLOY_RENDER_COUNT')
    args,kwargs=captured[0];args=list(args)
    original='--set-env-vars='+','.join(f'{k}={v}' for k,v in sorted(m.PLAIN_ENV.items()))
    need(args.count(original)==1,'DEPLOY_ENV_VECTOR')
    args[args.index(original)]='--set-env-vars=^~^'+'~'.join(f'{k}={v}' for k,v in sorted(m.PLAIN_ENV.items()))
    environment=[{'name':k,'value':v} for k,v in m.PLAIN_ENV.items()]
    environment += [{'name':k,'valueFrom':{'secretKeyRef':{'name':n,'key':v}}} for k,(n,v) in delegate.secret_map.items()]
    return args,kwargs,sorted(environment,key=lambda row:row['name']),m.ORIGIN
