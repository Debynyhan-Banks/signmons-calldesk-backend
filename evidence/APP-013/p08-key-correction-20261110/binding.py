"""Source-bound active candidate pins; adoption requires a reviewed receipt/source commit."""
import json,re,uuid,importlib.util
from pathlib import Path
HERE=Path(__file__).resolve().parent
STRIPE='signmons-staging-stripe-secret-key'
LEGACY='signmons-calldesk-staging-app013p07atomic1'
_release_spec=importlib.util.spec_from_file_location('sa1_release_contract', HERE.parent/'p08-sa1-release-local-20261129/contract.py')
_release=importlib.util.module_from_spec(_release_spec)
_release_spec.loader.exec_module(_release)
def corrected(cfg):return cfg['state'] in ('CORRECTED','DIAGNOSTIC')
def base():
 raw=_release.local_bytes(HERE/'candidate.json')
 value=_release.strict_json(raw)
 if value.get('state')=='DIAGNOSTIC':raise ValueError('BASE_BINDING_STATE')
 return validate(value),_release.digest(raw)
def match_native(plan,resources,payment=None,cfg=None):
 cfg=validate(cfg or current())
 if cfg['state']=='DIAGNOSTIC':_release.match_native(cfg['release'],plan,resources,payment)
def diagnostic_literal(cfg):
 cfg=validate(cfg)
 return _release.canonical(cfg['release']['scope']) if cfg['state']=='DIAGNOSTIC' else None
def validate(value):
 if isinstance(value,dict) and value.get('state')=='DIAGNOSTIC':
  if set(value)!={'state','candidate','stripeVersion','correctionOperationId','correctionReceiptSha256','release'}:raise ValueError('DIAGNOSTIC_BINDING_SHAPE')
  original,sha=base()
  release=_release.validate_release(value['release'],original,sha)
  if release['status']!='ADOPTED' or value!={**original,'state':'DIAGNOSTIC','candidate':release['revision'],'release':release}:raise ValueError('DIAGNOSTIC_PIN_DRIFT')
  return {**original,'state':'DIAGNOSTIC','candidate':release['revision'],'release':release}
 if not isinstance(value,dict) or set(value)!={'state','candidate','stripeVersion','correctionOperationId','correctionReceiptSha256'}:raise ValueError('CANDIDATE_BINDING_SHAPE')
 if value['state']=='LEGACY':
  if value!={'state':'LEGACY','candidate':LEGACY,'stripeVersion':'1','correctionOperationId':None,'correctionReceiptSha256':None}:raise ValueError('LEGACY_PIN_DRIFT')
 elif value['state']=='CORRECTED':
  op=value['correctionOperationId']
  if str(uuid.UUID(op))!=op or value['candidate']!='signmons-calldesk-staging-p07key'+op.replace('-','')[:12] or not re.fullmatch('[1-9][0-9]{0,8}',value['stripeVersion']) or int(value['stripeVersion'])<=1 or not re.fullmatch('[a-f0-9]{64}',value['correctionReceiptSha256'] or ''):raise ValueError('CORRECTED_PIN_DRIFT')
 else:raise ValueError('CANDIDATE_BINDING_STATE')
 return dict(value)
def current():
 original,sha=base();release=_release.current_release(original,sha)
 return original if release['status']=='DISABLED' else validate({**original,'state':'DIAGNOSTIC','candidate':release['revision'],'release':release})
def version(secret,cfg=None):return (cfg or current())['stripeVersion'] if secret==STRIPE else '1'
def resource_pins(restore,cfg=None):
 cfg=validate(cfg or current());secrets=tuple(s for s in restore.SECRETS if s!=STRIPE)
 if corrected(cfg):secrets+=(STRIPE,)
 return {'candidate':cfg['candidate'],'image':cfg['release']['image'] if cfg['state']=='DIAGNOSTIC' else restore.IMAGE,'normalRevision':restore.NORMAL,'identity':restore.IDENTITY,'secretVersions':{s:version(s,cfg) for s in secrets}}
def apply_restore(restore,cfg=None):
 """Configure a fresh loaded historical module in memory; never edit its pinned source."""
 cfg=validate(cfg or current())
 if hasattr(restore,'_candidate_config'):
  if restore._candidate_config!=cfg:raise ValueError('CANDIDATE_REBIND_REFUSED')
  return restore
 restore._candidate_config=cfg;restore.CANDIDATE=cfg['candidate']
 if cfg['state']=='DIAGNOSTIC':restore.IMAGE=cfg['release']['image']
 restore.SECRETS=tuple(s for s in restore.SECRETS if s!=STRIPE)+((STRIPE,) if corrected(cfg) else ())
 restore.POLICIES=tuple(dict.fromkeys((*restore.SECRETS,STRIPE)))
 original_operations=restore.operations
 def operations(p):
  rows=original_operations(p)
  if corrected(cfg):
   stripe=('version',STRIPE);rows=[stripe]+[row for row in rows if row!=stripe]
  return rows
 restore.operations=operations
 original=restore.command
 def command(p,kind,name,enable):
  if kind=='version' and name==STRIPE:
   restore.need(corrected(cfg),'FOREIGN_SECRET')
   return ['secrets','versions','enable' if enable else 'disable',cfg['stripeVersion'],'--secret='+STRIPE,'--project=signmons','--quiet']
  return original(p,kind,name,enable)
 restore.command=command
 prior=restore.NativeAdapter.readback
 def readback(self,kind,name,enabled,p,deadline):
  if kind=='version' and name==STRIPE:
   restore.need(corrected(cfg),'FOREIGN_SECRET')
   return self.cloud(['secrets','versions','describe',cfg['stripeVersion'],'--secret='+STRIPE,'--project=signmons','--format=json(state)'],deadline).get('state')==('ENABLED' if enabled else 'DISABLED')
  return prior(self,kind,name,enabled,p,deadline)
 restore.NativeAdapter.readback=readback
 return restore
