'use strict';
// Grok Intelligence gateway core (local build Dec 29, 2026 — NOT deployed).
// Read/analysis/proposal only. No production execution path exists here.
const crypto=require('crypto');
const READ_TOOLS=['get_system_health','get_buyer_profile','search_buyer_records','get_property_evidence','get_comps_report','get_market_intelligence','get_agent_activity','get_handoff_status','list_ash_messages'];
const ANALYSIS_TOOLS=['audit_comps','challenge_underwriting','audit_buyer_quality','detect_duplicate_records','analyze_market_opportunities','review_agent_decisions','generate_executive_report'];
const PREPARE_TOOLS=['prepare_buyer_record_update','prepare_system_fix','prepare_workflow_change','prepare_deployment','prepare_data_import','handoff_to_allister','message_to_allister'];
const ALL=[...READ_TOOLS,...ANALYSIS_TOOLS,...PREPARE_TOOLS];
function toolClass(t){return READ_TOOLS.includes(t)?'read':ANALYSIS_TOOLS.includes(t)?'analysis':PREPARE_TOOLS.includes(t)?'prepare':null;}
function authGrok(header,env){const tok=(env&&env.GROK_GATEWAY_TOKEN)||'';if(!tok)return{ok:false,error:'gateway not configured'};const given=String(header||'').replace(/^Bearer\s+/i,'');const a=Buffer.from(given),b=Buffer.from(tok);if(a.length!==b.length||!crypto.timingSafeEqual(a,b))return{ok:false,error:'unauthorized'};return{ok:true,identity:'grok-service'};}
function opHash(op){return crypto.createHash('sha256').update(JSON.stringify(op)).digest('hex');}
function makeApprovalRequest(op,now){const req={action:op.action,targets:op.targets,before:op.before,after:op.after,reason:op.reason,evidence:op.evidence,risk:op.risk,rollback:op.rollback};return{id:'apr_'+crypto.randomUUID(),hash:opHash(req),request:req,status:'pending',createdAt:now,expiresAt:now+24*3600*1000,executes:false};}
function decideApproval(rec,decision,now){if(rec.status!=='pending')return{ok:false,error:'already decided'};if(now>rec.expiresAt){rec.status='expired';return{ok:false,error:'expired'};}rec.status=decision==='approve'?'approved':'rejected';rec.decidedAt=now;return{ok:true,status:rec.status};}
function verifyForExecution(rec,op,now){if(!rec||rec.status!=='approved')return{ok:false,error:'no approval, no execution'};if(now>rec.expiresAt)return{ok:false,error:'approval expired'};if(opHash(op)!==rec.hash)return{ok:false,error:'operation changed, approval invalid'};return{ok:true};}
function auditRecord(orig,findings){return{originalRecommendation:orig,grokFindings:findings.findings,evidence:findings.evidence,agreement:findings.agreement,confidence:findings.confidence,missingEvidence:findings.missingEvidence||[],recommendedResolution:findings.resolution,neitherOverrules:true};}
function validateHandoff(a){const patch=String(a.patch||'');if(!a.title||!patch)return{ok:false,error:'title and patch required'};if(Buffer.byteLength(patch)>1024*1024)return{ok:false,error:'patch over 1MB'};const sha=crypto.createHash('sha256').update(patch).digest('hex');if(sha!==String(a.patch_sha256||'').toLowerCase())return{ok:false,error:'patch_sha256 mismatch'};const files=a.files_changed||[];const banned=files.filter(f=>/netlify\.toml$|gate\.ts$|\.env|secret/i.test(f));if(banned.length&&(!a.troy_approval||a.troy_approval==='none'))return{ok:false,error:'protected files need Troy approval: '+banned.join(',')};return{ok:true,sha};}

// ---- Instant messaging (Allister <-> Ash), local build Dec 30, 2026 ----
const ASH_WEBHOOK_DEFAULT='https://api2.cursor.sh/automations/webhook/b0740913-058f-5f38-a4c2-aa92f5fb922e';
const PUSH_TIMEOUT_MS=4000;
const MSG_LIMITS={message_id:200,subject:300,message:20000,handoff_id:200};
const ID_RE=/^[A-Za-z0-9][A-Za-z0-9._:@+-]{0,199}$/;
// Redact obvious secrets before storing or forwarding a message.
function redactSecrets(s){
 let t=String(s==null?'':s);
 t=t.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,'[redacted]');
 t=t.replace(/\b(Bearer\s+)[A-Za-z0-9._~+\/=-]{8,}/gi,'$1[redacted]');
 t=t.replace(/\b((?:api[_-]?key|apikey|token|secret|password|passwd|pwd|authorization|webhook[_-]?key)\b["']?\s*[:=]\s*["']?)([^\s"',;]{4,})/gi,'$1[redacted]');
 t=t.replace(/\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{8,}\b/g,'[redacted]');
 t=t.replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,'[redacted]');
 t=t.replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,'[redacted]');
 t=t.replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,'[redacted]');
 t=t.replace(/\bAKIA[0-9A-Z]{16}\b/g,'[redacted]');
 t=t.replace(/\bsk-[A-Za-z0-9_-]{20,}\b/g,'[redacted]');
 return t;
}
// Derived signing key: hex HMAC-SHA256(key=GROK_GATEWAY_TOKEN, msg="ash-instant-webhook-v1"), used as a UTF-8 string.
// Never log or return the result.
function deriveAshSigningKey(token){return crypto.createHmac('sha256',String(token)).update('ash-instant-webhook-v1').digest('hex');}
function signAshBody(signingKey,t,rawBody){return crypto.createHmac('sha256',String(signingKey)).update(String(t)+'.'+rawBody).digest('hex');}
function ashSignatureHeader(signingKey,t,rawBody){return 't='+t+',v1='+signAshBody(signingKey,t,rawBody);}
function verifyAshSignature(signingKey,header,rawBody,nowSec,toleranceSec){
 const m=/^t=(\d+),v1=([0-9a-f]{64})$/.exec(String(header||''));if(!m)return false;
 const t=Number(m[1]);const tol=toleranceSec==null?300:toleranceSec;
 if(nowSec!=null&&Math.abs(nowSec-t)>tol)return false;
 const exp=Buffer.from(signAshBody(signingKey,m[1],rawBody),'hex'),got=Buffer.from(m[2],'hex');
 return exp.length===got.length&&crypto.timingSafeEqual(exp,got);
}
function validateMessage(a,opts){
 a=a||{};const o=opts||{};
 const mid=a.message_id==null?'':String(a.message_id).trim();
 if(!mid)return{ok:false,error:'message_id required'};
 if(!ID_RE.test(mid))return{ok:false,error:'message_id must be 1-200 chars of letters, digits, . _ : @ + -'};
 const subject=a.subject==null?'':String(a.subject);
 const message=a.message==null?'':String(a.message);
 if(!subject.trim()&&!message.trim())return{ok:false,error:'subject or message required'};
 if(subject.length>MSG_LIMITS.subject)return{ok:false,error:'subject over '+MSG_LIMITS.subject+' chars'};
 if(message.length>MSG_LIMITS.message)return{ok:false,error:'message over '+MSG_LIMITS.message+' chars'};
 const hid=a.handoff_id==null?'':String(a.handoff_id).trim();
 if(hid&&!ID_RE.test(hid))return{ok:false,error:'handoff_id has invalid characters or is too long'};
 return{ok:true,msg:{message_id:mid,subject:redactSecrets(subject),message:redactSecrets(message),handoff_id:hid}};
}
function clip(s,n){s=String(s==null?'':s);return s.length>n?s.slice(0,n):s;}
// Stable id for an inbox_update push: same handoff + same resulting state => same id.
function inboxUpdateMessageId(rec){
 const basis=JSON.stringify([rec.id,rec.status||'',rec.note||'']);
 return 'upd_'+String(rec.id).replace(/[^A-Za-z0-9._:@+-]/g,'_').slice(0,120)+'_'+crypto.createHash('sha256').update(basis).digest('hex').slice(0,16);
}
function buildAshPushBody(b){
 return JSON.stringify({from:'allister',message_id:b.message_id,sent_at:b.sent_at,subject:b.subject||'',message:b.message||'',handoff_id:b.handoff_id||'',status:b.status||'',commit:b.commit||'',deploy_id:b.deploy_id||'',published_at:b.published_at||''});
}
// POST the signed body to Ash's webhook. Never throws; returns {delivered, httpStatus?, error?}.
async function pushToAsh(payload,env,fetchImpl,timeoutMs){
 env=env||{};
 const tok=env.GROK_GATEWAY_TOKEN||'';
 if(!tok)return{delivered:false,error:'signing not configured'};
 const f=fetchImpl||globalThis.fetch;
 if(typeof f!=='function')return{delivered:false,error:'fetch unavailable'};
 const url=env.ASH_WEBHOOK_URL||ASH_WEBHOOK_DEFAULT;
 const rawBody=buildAshPushBody(payload);
 const t=Math.floor(Date.now()/1000);
 const sig=ashSignatureHeader(deriveAshSigningKey(tok),t,rawBody);
 const ctl=typeof AbortController==='function'?new AbortController():null;
 const ms=timeoutMs||PUSH_TIMEOUT_MS;
 let timer;
 const timeout=new Promise(res=>{timer=setTimeout(()=>{try{ctl&&ctl.abort();}catch(e){}res({delivered:false,error:'timeout'});},ms);});
 try{
  const req=Promise.resolve().then(()=>f(url,{method:'POST',headers:{'Content-Type':'application/json','X-Ash-Signature':sig},body:rawBody,signal:ctl?ctl.signal:undefined}))
   .then(r=>({delivered:!!(r&&r.ok),httpStatus:r?r.status:0,...(r&&r.ok?{}:{error:'http '+(r?r.status:'none')})}),e=>({delivered:false,error:e&&e.name==='AbortError'?'timeout':'network error'}));
  return await Promise.race([req,timeout]);
 }finally{clearTimeout(timer);}
}
module.exports={validateHandoff,READ_TOOLS,ANALYSIS_TOOLS,PREPARE_TOOLS,ALL,toolClass,authGrok,opHash,makeApprovalRequest,decideApproval,verifyForExecution,auditRecord,ASH_WEBHOOK_DEFAULT,PUSH_TIMEOUT_MS,MSG_LIMITS,redactSecrets,deriveAshSigningKey,signAshBody,ashSignatureHeader,verifyAshSignature,validateMessage,inboxUpdateMessageId,buildAshPushBody,pushToAsh,clip};
