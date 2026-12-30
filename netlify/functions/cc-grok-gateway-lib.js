'use strict';
// Grok Intelligence gateway core (local build Dec 29, 2026 — NOT deployed).
// Read/analysis/proposal only. No production execution path exists here.
const crypto=require('crypto');
const READ_TOOLS=['get_system_health','get_buyer_profile','search_buyer_records','get_property_evidence','get_comps_report','get_market_intelligence','get_agent_activity'];
const ANALYSIS_TOOLS=['audit_comps','challenge_underwriting','audit_buyer_quality','detect_duplicate_records','analyze_market_opportunities','review_agent_decisions','generate_executive_report'];
const PREPARE_TOOLS=['prepare_buyer_record_update','prepare_system_fix','prepare_workflow_change','prepare_deployment','prepare_data_import'];
const ALL=[...READ_TOOLS,...ANALYSIS_TOOLS,...PREPARE_TOOLS];
function toolClass(t){return READ_TOOLS.includes(t)?'read':ANALYSIS_TOOLS.includes(t)?'analysis':PREPARE_TOOLS.includes(t)?'prepare':null;}
function authGrok(header,env){const tok=(env&&env.GROK_GATEWAY_TOKEN)||'';if(!tok)return{ok:false,error:'gateway not configured'};const given=String(header||'').replace(/^Bearer\s+/i,'');const a=Buffer.from(given),b=Buffer.from(tok);if(a.length!==b.length||!crypto.timingSafeEqual(a,b))return{ok:false,error:'unauthorized'};return{ok:true,identity:'grok-service'};}
function opHash(op){return crypto.createHash('sha256').update(JSON.stringify(op)).digest('hex');}
function makeApprovalRequest(op,now){const req={action:op.action,targets:op.targets,before:op.before,after:op.after,reason:op.reason,evidence:op.evidence,risk:op.risk,rollback:op.rollback};return{id:'apr_'+crypto.randomUUID(),hash:opHash(req),request:req,status:'pending',createdAt:now,expiresAt:now+24*3600*1000,executes:false};}
function decideApproval(rec,decision,now){if(rec.status!=='pending')return{ok:false,error:'already decided'};if(now>rec.expiresAt){rec.status='expired';return{ok:false,error:'expired'};}rec.status=decision==='approve'?'approved':'rejected';rec.decidedAt=now;return{ok:true,status:rec.status};}
function verifyForExecution(rec,op,now){if(!rec||rec.status!=='approved')return{ok:false,error:'no approval, no execution'};if(now>rec.expiresAt)return{ok:false,error:'approval expired'};if(opHash(op)!==rec.hash)return{ok:false,error:'operation changed, approval invalid'};return{ok:true};}
function auditRecord(orig,findings){return{originalRecommendation:orig,grokFindings:findings.findings,evidence:findings.evidence,agreement:findings.agreement,confidence:findings.confidence,missingEvidence:findings.missingEvidence||[],recommendedResolution:findings.resolution,neitherOverrules:true};}
module.exports={READ_TOOLS,ANALYSIS_TOOLS,PREPARE_TOOLS,ALL,toolClass,authGrok,opHash,makeApprovalRequest,decideApproval,verifyForExecution,auditRecord};
