import {createHash} from 'node:crypto';
import {readFileSync, lstatSync, realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve, dirname} from 'node:path';
import {plan as bridgePlan} from '../../p08-authentication-local-20261026/source/reuse/operator-bridge.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');
const LOCKS = Object.freeze({
  authAdapters: ['p08-authentication-local-20261026/source/auth-adapters.mjs', 'ee4906f969ae40e40b4c4a066829afc63257c62a8e9e60fcdbc1ea376b91855a'],
  authAuthority: ['p08-authentication-local-20261026/source/auth-authority.mjs', '51c5250ace4ff095a7cc2e5b6f4e099a863389fa095c2bfe26151c832480d965'],
  authController: ['p08-authentication-local-20261026/source/auth-controller.mjs', '57ab0853630112145e81e10143b05099b2a446f7f450d0eff4598540528ef0c4'],
  operatorBridge: ['p08-authentication-local-20261026/source/reuse/operator-bridge.mjs', 'ab76b595592ea1e5a3c73ebe7ce0320faf2e388db40d4354216d9892a8120e71'],
  coordinator: ['p08-live-binder-local-20261029/source/coordinator.py', '829b0ea7d693862c78a4febd774229ba7c101fba059462476101059bdd86b8ab'],
  readbacks: ['p08-native-closeout-local-20261031/source/adapter.py', 'edf593e30a6fe6c147a6a7063a9512da1b9c6300d6cd22d6ab0ccf80070ce4c1'],
});
const caps = new WeakMap();
const uuid = v => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const hex = v => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
export const hash = v => createHash('sha256').update(typeof v === 'string' || Buffer.isBuffer(v) ? v : JSON.stringify(v)).digest('hex');
const canonical = v => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])])) : v;
export const planHash = v => hash(JSON.stringify(canonical(v)));
export const need = (v, code) => { if (!v) throw Object.assign(Error(code), {code}); };

export function verifySources() {
  for (const [relative, expected] of Object.values(LOCKS)) {
    const path = resolve(ROOT, relative);
    const mode = lstatSync(path);
    need(mode.isFile() && !mode.isSymbolicLink() && hash(readFileSync(path)) === expected, 'SOURCE_DRIFT');
  }
  const original = readFileSync(resolve(ROOT, LOCKS.authAdapters[0]), 'utf8');
  const prefix = original.split('// Socket-only actual SQL proof entry; never accepts a network database target.')[0];
  need(prefix !== original, 'SOURCE_CONTRACT');
  const extracted = prefix
    .replace("from './auth-authority.mjs'", "from './authority.mjs'")
    .replace("from './reuse/operator-bridge.mjs'", "from '../../p08-authentication-local-20261026/source/reuse/operator-bridge.mjs'")
    .replace('fetcher=fetch,now=Date.now', 'fetcher,now=Date.now')
    .replace('const {p}=gate(cap,true),s=p.target;let idToken=', "const {p}=gate(cap,true),s=p.target;need(typeof fetcher==='function','INJECTED_TRANSPORT_REQUIRED');let idToken=");
  // AD2: exact diagnostic-only extraction; historical source and full equality remain guarded.
  const diagnosticBase = extracted
    .replace(" async function call(url", " let failureCategory='UNKNOWN',httpStatus=null;\n async function call(url")
    .replace("{gate(cap,cleanup);need(!closed,'CLIENT_CLOSED');const end", "{failureCategory='UNKNOWN';httpStatus=null;gate(cap,cleanup);need(!closed,'CLIENT_CLOSED');const end")
    .replace("const r=await fetcher(url", "failureCategory='TRANSPORT';const r=await fetcher(url")
    .replace("need(r.ok,'PROVIDER_REQUEST_REFUSED');const text=await r.text();", "if(!r.ok){failureCategory='HTTP';httpStatus=Number.isInteger(r.status)&&r.status>=100&&r.status<=599?r.status:null;}need(r.ok,'PROVIDER_REQUEST_REFUSED');const text=await r.text();failureCategory='RESPONSE_VALIDATION';")
    .replace("let stage='SIGN';try{gate(cap)", "let stage='SIGN';failureCategory='UNKNOWN';httpStatus=null;try{gate(cap)")
    .replace("stage='EXCHANGE';const key", "stage='KEY_READ';const key")
    .replace("const v=await call('https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken", "stage='EXCHANGE';const v=await call('https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken")
    .replace("authStage:stage})", "authStage:stage,failureCategory,httpStatus})")
    .replace("gate(cap,cleanup);need(!closed,'CLIENT_CLOSED');return v", "failureCategory='UNKNOWN';gate(cap,cleanup);need(!closed,'CLIENT_CLOSED');failureCategory='RESPONSE_VALIDATION';return v");
  // RV1: literal predicate codes only; historical locks and exact equality stay intact.
  const instrumented = diagnosticBase
    .replace("let failureCategory='UNKNOWN',httpStatus=null;", "let failureCategory='UNKNOWN',httpStatus=null,responseValidationCode=null;")
    .replaceAll("failureCategory='UNKNOWN';httpStatus=null;", "failureCategory='UNKNOWN';httpStatus=null;responseValidationCode=null;")
    .replace("need(Buffer.byteLength(text)<=65536,'PROVIDER_BODY_LIMIT');const v=JSON.parse(text);need(!v.error,'PROVIDER_REQUEST_REFUSED');", "responseValidationCode='BODY_BOUND';need(Buffer.byteLength(text)<=65536,'PROVIDER_BODY_LIMIT');responseValidationCode='JSON_PARSE';const v=JSON.parse(text);responseValidationCode='RESPONSE_SHAPE';const providerError=v.error;responseValidationCode='PROVIDER_ERROR';need(!providerError,'PROVIDER_REQUEST_REFUSED');")
    .replace("failureCategory='UNKNOWN';gate(cap,cleanup);need(!closed,'CLIENT_CLOSED');failureCategory='RESPONSE_VALIDATION';return v", "failureCategory='UNKNOWN';responseValidationCode=null;gate(cap,cleanup);need(!closed,'CLIENT_CLOSED');failureCategory='RESPONSE_VALIDATION';return v")
    .replace("need(typeof signed.signedBlob==='string','SIGN_RESPONSE');", "responseValidationCode='SIGN_RESPONSE_SHAPE';need(typeof signed.signedBlob==='string','SIGN_RESPONSE');responseValidationCode=null;")
    .replace("apiKey=key.keyString;need(typeof apiKey==='string'&&hash(apiKey)===p.exchange.keySha256,'EXCHANGE_CONFIG_DRIFT');", "responseValidationCode='KEY_RESPONSE_MISMATCH';apiKey=key.keyString;need(typeof apiKey==='string'&&hash(apiKey)===p.exchange.keySha256,'EXCHANGE_CONFIG_DRIFT');responseValidationCode=null;")
    .replace("need(v.localId===s.id&&typeof v.idToken==='string','EXCHANGE_IDENTITY_DRIFT');", "responseValidationCode='EXCHANGE_RESPONSE_MISMATCH';need(v.localId===s.id&&typeof v.idToken==='string','EXCHANGE_IDENTITY_DRIFT');responseValidationCode=null;")
    .replace("authStage:stage,failureCategory,httpStatus})", "authStage:stage,failureCategory,httpStatus,...(failureCategory==='RESPONSE_VALIDATION'&&responseValidationCode?{responseValidationCode}:{})})");
  // EC1: the documented exchange response omits localId; retain optional consistency.
  const contractAligned = instrumented.replace(
    "need(v.localId===s.id&&typeof v.idToken==='string','EXCHANGE_IDENTITY_DRIFT')",
    "need((v.localId===undefined||v.localId===s.id)&&typeof v.idToken==='string'&&v.idToken.length>0,'EXCHANGE_IDENTITY_DRIFT')");
  // AP2: exact approved authentication projection, not a relaxed source guard.
  const diagnosed = contractAligned.replace(" async authenticate(token){gate(cap);need(token===idToken&&token.length>0,'EXACT_TOKEN_REQUIRED');qualifyTestIdentity(await fb.get(),s);\n // Decode only to reject mismatches. Authentication is exclusively the registered runtime guard's response.\n const claims=JSON.parse(Buffer.from(token.split('.')[1]??'','base64url').toString());need(claims.sub===s.id&&claims.tenantId===s.tenantId&&claims.role==='admin'&&claims.testOnly===true&&claims.iss==='https://securetoken.google.com/signmons'&&claims.aud==='signmons','TOKEN_CLAIMS_DRIFT');need(claims.exp*1000>now()&&claims.iat*1000<=now()+1000,'TOKEN_TIME');\n const transport=async(url,opts)=>{need(url===p.runtime.origin+'/jobs/dispatch-board/'+p.jobId&&opts.method==='GET','AUTH_READ_ONLY');return fetcher(url,opts)};const reader=createAuthenticatedJobReader(transport,token,{actorId:s.id,tenantId:s.tenantId,jobId:p.jobId,origin:p.runtime.origin},Date.parse(p.window.workEnd));try{return await reader.read()}finally{reader.clear()}}", " async authenticate(token){\n let stage='AUTH_ENTRY',category='GUARD',status=null,validation=null;\n const mark=(next,kind='UNKNOWN',code=null)=>{stage=next;category=kind;status=null;validation=code;};\n const observeTransport=error=>{\n  const diagnose=dataValue(fetcher,'failureDiagnostic');\n  let detail;try{if(typeof diagnose==='function')detail=diagnose(error);}catch{}\n  if(detail && ['TIMEOUT','TRANSPORT','RESPONSE_VALIDATION','GUARD'].includes(detail.category)){\n   category=detail.category;\n   validation=category==='RESPONSE_VALIDATION' && ['BODY_BOUND','TEXT_DECODE','RESPONSE_SHAPE'].includes(detail.validation)\n     ? detail.validation : null;\n  }\n };\n try{\n  gate(cap);need(token===idToken&&token.length>0,'EXACT_TOKEN_REQUIRED');\n  mark('AUTH_IDENTITY_READ');\n  let identity;\n  try{identity=await fb.get();}catch(error){\n   category=failureCategory;status=category==='HTTP'?httpStatus:null;\n   validation=category==='RESPONSE_VALIDATION'?responseValidationCode:null;\n   observeTransport(error);\n   const code=dataValue(error,'code');\n   if(code==='FIREBASE_UID_DRIFT'||code==='EXACT_FIREBASE_REQUIRED'){\n    category='RESPONSE_VALIDATION';validation='IDENTITY_MISMATCH';\n   }else if(category==='RESPONSE_VALIDATION' && validation===null){\n    validation=error instanceof SyntaxError?'JSON_PARSE':'RESPONSE_SHAPE';\n   }\n   throw error;\n  }\n  mark('AUTH_IDENTITY_CHECK','RESPONSE_VALIDATION','IDENTITY_MISMATCH');\n  try{qualifyTestIdentity(identity,s);}catch(error){\n   if(dataValue(error,'code')==='EXACT_TEST_CLAIMS')validation='CLAIMS_MISMATCH';\n   throw error;\n  }\n  mark('AUTH_TOKEN_DECODE','RESPONSE_VALIDATION','JSON_PARSE');\n  const claims=JSON.parse(Buffer.from(token.split('.')[1]??'','base64url').toString());\n  mark('AUTH_TOKEN_CHECK','RESPONSE_VALIDATION','RESPONSE_SHAPE');\n  // The predicates are unchanged; local decoding never grants authentication.\n  try{need(claims.sub===s.id&&claims.tenantId===s.tenantId&&claims.role==='admin'&&claims.testOnly===true&&claims.iss==='https://securetoken.google.com/signmons'&&claims.aud==='signmons','TOKEN_CLAIMS_DRIFT');}\n  catch(error){if(dataValue(error,'code')==='TOKEN_CLAIMS_DRIFT')validation='CLAIMS_MISMATCH';throw error;}\n  validation='TOKEN_TIME';need(claims.exp*1000>now()&&claims.iat*1000<=now()+1000,'TOKEN_TIME');\n  mark('AUTH_RUNTIME_READ','GUARD');\n  const transport=async(url,opts)=>{\n   need(url===p.runtime.origin+'/jobs/dispatch-board/'+p.jobId&&opts.method==='GET','AUTH_READ_ONLY');\n   category='TRANSPORT';\n   let response;try{response=await fetcher(url,opts);}catch(error){observeTransport(error);throw error;}\n   if(!response.ok){category='HTTP';status=Number.isInteger(response.status)&&response.status>=100&&response.status<=599?response.status:null;}\n   else{category='RESPONSE_VALIDATION';validation='JSON_PARSE';}\n   return response;\n  };\n  const reader=createAuthenticatedJobReader(transport,token,{actorId:s.id,tenantId:s.tenantId,jobId:p.jobId,origin:p.runtime.origin},Date.parse(p.window.workEnd));\n  try{return await reader.read();}catch(error){\n   if(dataValue(error,'code')==='EXACT_JOB_READBACK'){category='RESPONSE_VALIDATION';validation='JOB_MISMATCH';}\n   if(dataValue(error,'code')==='UPSTREAM_BODY_LIMIT'){category='RESPONSE_VALIDATION';validation='BODY_BOUND';}\n   throw error;\n  }finally{reader.clear();}\n }catch(error){\n  const code=dataValue(error,'code');\n  const preserved=['INTERRUPTED','OPERATION_DEADLINE','CLOCK_ROLLBACK','EXACT_TOKEN_REQUIRED',\n   'TOKEN_CLAIMS_DRIFT','TOKEN_TIME','AUTH_RUNTIME_REFUSED','EXACT_JOB_READBACK'];\n  const failure=Object.assign(Error('AUTHENTICATION_REFUSED'),{code:preserved.includes(code)?code:'AUTHENTICATION_REFUSED'});\n  authenticationFailures.set(failure,Object.freeze({authStage:stage,\n   failureCategory:['TIMEOUT','TRANSPORT','HTTP','RESPONSE_VALIDATION','GUARD','UNKNOWN'].includes(category)?category:'UNKNOWN',\n   httpStatus:category==='HTTP'?status:null,\n   ...(category==='RESPONSE_VALIDATION'&&validation?{responseValidationCode:validation}:{})}));\n  throw failure;\n }\n}").replace('export function adapters(', "// Only errors produced by this client may carry authentication diagnostics.\nconst authenticationFailures = new WeakMap();\nconst dataValue = (value, key) => {\n try { return value && Object.getOwnPropertyDescriptor(value, key)?.value; } catch { return undefined; }\n};\nexport function authenticationDiagnostic(error) {\n const value = error && (typeof error === 'object' || typeof error === 'function')\n   ? authenticationFailures.get(error) : undefined;\n return value ? {...value} : null;\n}\n" + 'export function adapters(');
  need(diagnosed !== contractAligned, 'SOURCE_CONTRACT');
  // TP1: exact finite transport-phase projection; legacy extraction stays pinned.
  const phased = diagnosed
    .replace("let stage='AUTH_ENTRY',category='GUARD',status=null,validation=null;", "let stage='AUTH_ENTRY',category='GUARD',status=null,validation=null,transportPhase=null;")
    .replace("stage=next;category=kind;status=null;validation=code;", "stage=next;category=kind;status=null;validation=code;transportPhase=null;")
    .replace("  if(detail && ['TIMEOUT','TRANSPORT','RESPONSE_VALIDATION','GUARD'].includes(detail.category)){\n   category=detail.category;\n   validation=category==='RESPONSE_VALIDATION' && ['BODY_BOUND','TEXT_DECODE','RESPONSE_SHAPE'].includes(detail.validation)\n     ? detail.validation : null;\n  }", "  const kind=dataValue(detail,'category'),phase=dataValue(detail,'phase'),value=dataValue(detail,'validation');\n  if(['TIMEOUT','TRANSPORT','RESPONSE_VALIDATION','GUARD'].includes(kind)){\n   category=kind;\n   validation=category==='RESPONSE_VALIDATION' && ['BODY_BOUND','TEXT_DECODE','RESPONSE_SHAPE'].includes(value)\n     ? value : null;\n   transportPhase=['TIMEOUT','TRANSPORT'].includes(kind) &&\n     ['REQUEST','RESPONSE_READ','RESPONSE_DISPOSE'].includes(phase) ? phase : null;\n  }")
    .replace("   httpStatus:category==='HTTP'?status:null,\n   ...(category==='RESPONSE_VALIDATION'", "   httpStatus:category==='HTTP'?status:null,\n   ...(transportPhase && ['AUTH_IDENTITY_READ','AUTH_RUNTIME_READ'].includes(stage) &&\n       ['TIMEOUT','TRANSPORT'].includes(category) ? {transportPhase} : {}),\n   ...(category==='RESPONSE_VALIDATION'");
  need(phased !== diagnosed, 'SOURCE_CONTRACT');
  // SA1: exact protected-runtime correlation header; no provider header changes.
  const correlated = phased.replace('response=await fetcher(url,opts);', "response=await fetcher(url,{...opts,headers:{...opts.headers,'x-request-id':p.operationId}});");
  need(correlated !== phased, 'SOURCE_CONTRACT');
  need(readFileSync(resolve(HERE, 'client.mjs'), 'utf8') === correlated, 'EXTRACTION_DRIFT');
  return true;
}

function readCoordinatorJournal(path, plan, receipt, cleanup = false) {
  need(typeof path === 'string' && path === `/private/tmp/p08-coordinator-${plan.operationId}/journal.json`, 'JOURNAL_PATH');
  const parent = dirname(path);
  const dir = lstatSync(parent), file = lstatSync(path);
  need(dir.isDirectory() && !dir.isSymbolicLink() && (dir.mode & 0o777) === 0o700 &&
    file.isFile() && !file.isSymbolicLink() && (file.mode & 0o777) === 0o600 &&
    realpathSync(parent) === parent && realpathSync(path) === path, 'JOURNAL_PRIVATE');
  const j = JSON.parse(readFileSync(path, 'utf8'));
  need(j.operationId === plan.operationId && j.planSha256 === planHash(plan) &&
    j.authAttempted === true && j.keyCreateAttempted === true &&
    j.keyUidSha256 === hash(receipt.uid) && (cleanup || j.keyDeleteAttempted === false) &&
    (cleanup || (j.authProofAccepted === false && j.phase !== 'CLOSED')), 'JOURNAL_OWNERSHIP');
  return j;
}

export function authorize(plan, approval, {target, receipt, runtime, journalPath, now = Date.now, signal, mode = 'run'} = {}) {
  verifySources();
  need(plan?.mode === 'LOCAL_INTEGRATED_PACKET_ONLY' && plan.externalActionAuthorized === false &&
    plan.automaticRetryAllowed === false && plan.allowanceUsd === 0 &&
    plan.serviceRetention === 'RETAIN_ENABLED_AFTER_KEY_DELETE', 'LOCAL_ONLY');
  need(uuid(plan.operationId) && uuid(plan.tenantId) && uuid(plan.jobId) &&
    plan.tenantId === 'a1adcfd4-15be-404b-9ac3-5edb1fda20f0' &&
    plan.jobId === '9180bef4-561d-47a0-869f-925e6a3dfd96' &&
    plan.project === 'signmons' && /^[0-9]{6,20}$/.test(plan.projectNumber ?? '') &&
    plan.projectNumberSha256 === hash(plan.projectNumber) &&
    plan.ownerPrincipal === 'debynyhan@signmons.com' &&
    plan.runtimeIdentity === 'signmons-calldesk-p07-runtime@signmons.iam.gserviceaccount.com' &&
    plan.keyId === 'signmons-p08-' + plan.operationId.replaceAll('-', ''), 'BUSINESS_SCOPE');
  need(approval?.decision === 'APPROVE_LOCAL_SINGLE_COORDINATOR' && approval.externalActionAuthorized === false &&
    approval.operationId === plan.operationId && approval.planSha256 === planHash(plan), 'LOCAL_APPROVAL');
  need(target && Object.keys(target).sort().join(',') === 'email,fullName,id,role,tenantId' &&
    uuid(target.id) && target.tenantId === plan.tenantId && target.role === 'ADMIN' &&
    target.fullName === 'Signmons Test Administrator' && typeof target.email === 'string' &&
    target.email.length > 0 && target.email === plan.ownerPrincipal, 'TARGET_SCOPE');
  const keyResource = `projects/${plan.projectNumber}/locations/global/keys/${plan.keyId}`;
  need(receipt && Object.keys(receipt).sort().join(',') ===
    'createdInOperation,deleted,displayName,etag,keyResource,keyStringSha256,operationId,ownedAt,restrictions,uid' &&
    receipt.operationId === plan.operationId && receipt.keyResource === keyResource &&
    receipt.displayName === `Signmons P08 ${plan.operationId}` && receipt.createdInOperation === true &&
    receipt.deleted === false && JSON.stringify(receipt.restrictions) ===
    JSON.stringify({apiTargets: [{service: 'identitytoolkit.googleapis.com'}]}) &&
    typeof receipt.uid === 'string' && receipt.uid &&
    typeof receipt.etag === 'string' && receipt.etag && hex(receipt.keyStringSha256), 'OWNED_KEY_SCOPE');
  need(mode === 'run' || mode === 'closeout', 'MODE');
  readCoordinatorJournal(journalPath, plan, receipt, mode === 'closeout');
  need(runtime && runtime.origin === bridgePlan.origin &&
    runtime.jobId === plan.jobId && runtime.tenantId === plan.tenantId &&
    runtime.revocationRequired === true && runtime.devAuthEnabled === false &&
    runtime.identityQualified === true && runtime.restorationApproved === true &&
    runtime.serviceAccount === plan.runtimeIdentity, 'RUNTIME_SCOPE');
  const w = plan.window;
  need(w && Object.keys(w).sort().join(',') === 'cleanupEnd,cutoff,purgeEnd,start,workEnd' &&
    Object.values(w).every(v => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(v)), 'WINDOW_FORMAT');
  const times = Object.fromEntries(Object.entries(w).map(([k, v]) => [k, Date.parse(v)]));
  need(times.start < times.cutoff && times.cutoff < times.workEnd && times.workEnd < times.cleanupEnd &&
    times.cleanupEnd < times.purgeEnd && times.purgeEnd - times.start <= 3600000, 'WINDOW_ORDER');
  need(typeof now === 'function' && (!signal || typeof signal.aborted === 'boolean'), 'CLOCK_OR_SIGNAL');
  const t = now();
  need(t >= times.start && t < times[mode === 'run' ? 'cutoff' : 'cleanupEnd'], 'START_CUTOFF');
  const p = Object.freeze({operationId: plan.operationId, target: Object.freeze({...target}),
    jobId: plan.jobId, window: Object.freeze({...w}),
    signing: Object.freeze({serviceAccount: plan.runtimeIdentity}),
    exchange: Object.freeze({keyResource, keySha256: receipt.keyStringSha256}),
    runtime: Object.freeze({...runtime})});
  const cap = Object.freeze({});
  caps.set(cap, {p, plan, receipt, journalPath, times, now, signal, mode, last: t, closed: false});
  return cap;
}

export function gate(cap, cleanup = false) {
  const c = caps.get(cap);
  need(c && !c.closed, 'CAPABILITY_REQUIRED');
  const t = c.now();
  need(t >= c.last, 'CLOCK_ROLLBACK');
  c.last = t;
  need(t >= c.times.start && t < c.times[cleanup ? 'cleanupEnd' : 'workEnd'], 'OPERATION_DEADLINE');
  need(cleanup || c.mode === 'run', 'CLOSEOUT_ONLY');
  need(cleanup || !c.signal?.aborted, 'INTERRUPTED');
  readCoordinatorJournal(c.journalPath, c.plan, c.receipt, cleanup);
  return c;
}

export function close(cap) {
  const c = caps.get(cap);
  need(c && !c.closed, 'CAPABILITY_REQUIRED');
  c.closed = true;
}

export function exactIdentity(f, s, disabled) {
  need(f?.uid === s.id && f.email === s.email && f.displayName === s.fullName &&
    f.disabled === disabled && f.emailVerified === false, 'IDENTITY_DRIFT');
  need(JSON.stringify(Object.keys(f.customClaims ?? {}).sort()) === JSON.stringify(['role', 'tenantId', 'testOnly']) &&
    f.customClaims.tenantId === s.tenantId && f.customClaims.role === 'admin' &&
    f.customClaims.testOnly === true, 'CLAIMS_DRIFT');
  return f;
}

export function exactApp(u, s, status) {
  need(u?.id === s.id && u.tenantId === s.tenantId && u.email === s.email &&
    u.fullName === s.fullName && u.role === 'ADMIN' && u.status === status, 'APPLICATION_DRIFT');
  return u;
}

export function native() { throw Object.assign(Error('P08_COORDINATOR_AUTH_NATIVE_DISABLED'), {code: 'P08_COORDINATOR_AUTH_NATIVE_DISABLED'}); }
