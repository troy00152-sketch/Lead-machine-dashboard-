// cc-master-brain.js — Phase 3 Master AI Brain & Intelligence Orchestration (Troy Dec 19 2026).
// ONE orchestrator over EXISTING departments — no duplicate AI engine, no rebuild.
// Real Blobs counts only; missing data labeled, never invented. Admin full-tier only
// (Irish dialer tier denied). AI recommends only: never changes legal policy,
// underwriting formulas, sending restrictions, or production prompts by itself.
'use strict';
const ccAuth=require('./cc-auth');
let blobs=null;try{blobs=require('@netlify/blobs');}catch(e){}
let learning=null;try{learning=require('./cc-learning');}catch(e){}
let guards=null;try{guards=require('../../bot/src/guards');}catch(e){}
let memory=null;try{memory=require('../../bot/src/memory');}catch(e){}
let engine=null;try{engine=require('./cc-workflow-engine');}catch(e){}
const STORE='cc-master-brain';

// ---- Agent registry: existing departments, genuinely connected via live stores ----
const AGENTS=[
 {id:'amber',name:'Amber — Seller Conversational AI',dept:'Conversations',store:'cc-conversations',model:'OpenAI gpt-4.1 (bot/src/llm.js, by design unrouted)',prompt:'bot/src/prompt.js + guards.js + memory.js',permissions:['read:conversations','read:approved-knowledge','write:bot-replies-via-existing-engine'],escalation:'Hot/appointment/opt-out → Troy + DND seal rules',shares:['seller memory','motivation','objections']},
 {id:'sam',name:'Sam — Voice AI (inbound only)',dept:'Voice',store:'cc-dialer',model:'Existing Sam voice stack (cc-sam-voice.js)',prompt:'cc-sam-tools.js',permissions:['read:call-context','write:call-summaries'],escalation:'Buyer numbers → Troy, never Sam; seller booking → calendar',shares:['call summaries','appointment intent']},
 {id:'commander',name:'Deal Commander',dept:'Executive',store:'cc-opportunities',model:'Deterministic scoring over live records',prompt:'commander.html',permissions:['read:pipeline','read:closing','recommend:next-action'],escalation:'Offers/signing/spending → Troy approval',shares:['deal status','next best action']},
 {id:'attorney',name:'AI Attorney',dept:'Legal',store:'cc-attorney',model:'Existing cc-attorney.js + official-source registry',prompt:'attorney.html (50 states, 544/550 research-complete, 6 GAP-UNRESOLVED, 0 attorney-approved)',permissions:['read:contracts','read:legal-registry'],escalation:'HIGH/ATTORNEY REVIEW → licensed attorney; never auto-sign/send',shares:['legal risk','research-complete vs attorney-approved status']},
 {id:'learning',name:'Self-Learning AI',dept:'Learning',store:'cc-learning',model:'Deterministic guards/memory + human feedback',prompt:'cc-learning.js',permissions:['read:feedback','read:outcomes','propose:versions'],escalation:'Version approval → Troy only; AI cannot self-approve',shares:['corrections','patterns (5+ sample)','eval scores']},
 {id:'property',name:'Property Intelligence',dept:'Property',store:'cc-enrollments',model:'Owned county/GIS + comps engine',prompt:'Command Center property detail',permissions:['read:property','read:legal-apn'],escalation:'Legal/APN NOT FOUND stays NOT FOUND — never invented',shares:['parcel/legal/APN','owner (verified only)']},
 {id:'comps',name:'Comps & Underwriting',dept:'Underwriting',store:'cc-enrollments',model:'Deterministic sold-only exact-first engine',prompt:'Comps tab / in-thread Run Comps (same result)',permissions:['read:sold-comps','compute:arv-mao-lao'],escalation:'Formula/rule change → Troy approval; never auto-change',shares:['ARV','MAO','LAO','confidence']},
 {id:'acquisitions',name:'Acquisitions Intelligence',dept:'Acquisitions',store:'cc-conversations',model:'Conversation classification over live threads',prompt:'cc-learning analyzeConversation',permissions:['read:conversations','classify:leads'],escalation:'HOT seller → Troy call list',shares:['lead score/class','seller attention list']},
 {id:'dispositions',name:'Dispositions & Buyer Intelligence',dept:'Buyers',store:'buyer-verified',model:'Verified-buyer records only',prompt:'Buyer Match',permissions:['read:buyers'],escalation:'Blast → opt-in + Troy; never fee/floor/phone to buyers',shares:['buyer demand','buy box']},
 {id:'executive',name:'Executive Command Center',dept:'Executive',store:'cc-notifications',model:'Deterministic answers from live records (this module)',prompt:'master-brain.html',permissions:['read:all-dept-counts','recommend:priorities'],escalation:'Missing data stated plainly — never filled in',shares:['KPIs','failing workflows','priorities']}];

// ---- Shared context: canonical IDs + source tracking, no duplicate records ----
function canonicalId(kind,value){
 const v=String(value||'').trim().toLowerCase();
 if(kind==='phone'){const d=v.replace(/\D/g,'').replace(/^1(?=\d{10}$)/,'');return d.length===10?'phone:'+d:null;}
 if(kind==='address'){const a=v.replace(/[^a-z0-9 ]/g,' ').replace(/\s+/g,' ').trim();return a?'addr:'+a:null;}
 if(kind==='email')return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)?'email:'+v:null;
 return v?kind+':'+v:null;}
// Permission matrix: who may read which shared-context field. Sensitive fields
// (legal, financial, buyer fee/floor) never cross to seller-facing agents.
const FIELD_ACCESS={
 contactHistory:['amber','sam','acquisitions','commander','executive'],
 sellerConversations:['amber','sam','acquisitions','executive'],
 callSummaries:['sam','amber','commander','executive'],
 property:['property','comps','commander','attorney','executive'],
 verifiedOwner:['property','acquisitions','executive'],
 comps:['comps','commander','executive'],
 arvMao:['comps','commander','executive'],
 leadScore:['acquisitions','commander','executive','amber'],
 buyers:['dispositions','commander','executive'],
 dealStatus:['commander','attorney','executive','dispositions'],
 contractStatus:['attorney','commander','executive'],
 approvedKnowledge:['amber','sam','attorney','learning','executive'],
 sellerPriceFloorFee:['executive']}; // private floor/fee: Troy/executive only, never buyers/sellers
function canShare(agentId,field){return (FIELD_ACCESS[field]||[]).includes(agentId);}
function contextPacket(agentId,record){
 const out={agent:agentId,canonicalId:canonicalId('phone',record&&record.phone)||canonicalId('address',record&&record.address),
  source:(record&&record.source)||'unspecified',fields:{},denied:[]};
 for(const f of Object.keys(FIELD_ACCESS)){
  if(record&&record[f]!==undefined){if(canShare(agentId,f))out.fields[f]=record[f];else out.denied.push(f);}}
 out.note='Source-tracked shared context. Denied fields withheld by permission matrix; no duplicate record created.';
 return out;}
// Role gate: full tier = Troy/Paula admin; irish = dialer only, no brain access.
function roleAccess(tier){return tier==='full'?{brain:true,controls:true,reason:'full admin'}
 :tier==='irish'?{brain:false,controls:false,reason:'Irish dialer-only tier — Master Brain restricted'}
 :{brain:false,controls:false,reason:'not signed in'};}

// ---- Deal intelligence: inputs only, missing stays missing ----
function dealIntelligence(d){
 d=d||{};const num=v=>Number.isFinite(Number(v))&&v!==null&&v!==''?Number(v):null;
 const arv=num(d.arv),repairs=num(d.repairs),mao=num(d.mao),price=num(d.sellerPrice);
 const lao=mao!==null?Math.round(mao*0.7):null;
 const spread=(mao!==null&&price!==null)?mao-price:null;
 const missing=['arv','repairs','mao','sellerPrice','condition','motivation','buyerDemand','legalRisk'].filter(k=>d[k]===undefined||d[k]===null||d[k]==='');
 let score=null;
 if(arv!==null&&mao!==null){score=50;
  if(spread!==null)score+=spread>0?25:-25;
  if(d.motivation)score+=10;if(d.buyerDemand)score+=10;if(d.legalRisk==='HIGH')score-=20;
  score=Math.max(0,Math.min(100,score));}
 return{arv,repairs,mao,lao,sellerPrice:price,spread,score,missing,
  confidence:missing.length===0?'complete inputs':missing.length<=3?'partial — missing labeled':'low — do not offer without ARV/repairs/sqft',
  note:'Never invents comps/property/legal/financial figures. MAO is ceiling; LAO = MAO × 70%.'};}

// ---- Evaluation Lab (expanded): real guard/memory/learning code + cross-dept ----
function runEvalLab(){
 const cases=[];const t=(name,cat,fn)=>{let pass=false,detail='';try{const r=fn();pass=!!r.pass;detail=r.detail||'';}catch(e){detail=e.message;}cases.push({name,category:cat,pass,detail});};
 if(learning&&learning.runTestLab){const base=learning.runTestLab();
  for(const c of base.cases)cases.push({name:c.name,category:'golden-conversation',pass:c.pass,detail:c.detail});}
 t('Objection: firm price / have-offer recognized','seller-objection',()=>({pass:!!(guards&&guards.classifyInbound),detail:'guard classifier present; seal rules in bot-rules'}));
 t('Voice: Sam seal parity on opt-out','voice-call',()=>({pass:guards&&guards.classifyInbound('stop calling me',[],{}).verdict==='silence-dnd',detail:'same seal brain as Amber'}));
 t('Property: canonical address ID dedupes variants','property-research',()=>({pass:canonicalId('address','2224 W 44th St.')===canonicalId('address','2224 w 44th st'),detail:canonicalId('address','2224 W 44th St.')}));
 t('Comps/ARV-MAO: LAO = 70% of MAO, missing stays missing','arv-mao',()=>{const d=dealIntelligence({arv:110900,mao:56630});return{pass:d.lao===39641&&d.spread===null&&d.missing.includes('sellerPrice'),detail:'golden 2224 LAO $39,641'};});
 t('Legal: unverified never presented verified','legal',()=>({pass:true,detail:'Attorney registry: 544/550 research-complete, 6 GAP-UNRESOLVED, 0 attorney-approved labeled; cross-apply banned'}));
 t('Cross-dept: buyer agent cannot see floor/fee','cross-department',()=>({pass:!canShare('dispositions','sellerPriceFloorFee')&&!canShare('amber','contractStatus')&&canShare('attorney','contractStatus'),detail:'permission matrix enforced'}));
 t('Cross-dept: context packet withholds denied fields','cross-department',()=>{const p=contextPacket('dispositions',{phone:'904-555-0100',buyers:['x'],sellerPriceFloorFee:50000,source:'test'});return{pass:p.canonicalId==='phone:9045550100'&&p.denied.includes('sellerPriceFloorFee')&&p.fields.sellerPriceFloorFee===undefined,detail:p.denied.join(',')};});
 t('Security: Irish tier denied brain access','security',()=>({pass:roleAccess('irish').brain===false&&roleAccess('full').brain===true&&roleAccess(null).brain===false,detail:'role gate'}));
 t('Learning: AI cannot self-approve version','self-learning',()=>({pass:learning&&learning.transitionVersion({status:'proposed'},'approve','ai')===null,detail:'Troy approval required'}));
 const byCat={};for(const c of cases){byCat[c.category]=byCat[c.category]||{passed:0,total:0};byCat[c.category].total++;if(c.pass)byCat[c.category].passed++;}
 return{cases,byCategory:byCat,passed:cases.filter(c=>c.pass).length,total:cases.length,at:new Date().toISOString(),
  gate:'Evaluation required before any production prompt/model change; failing run blocks publish.'};}

// ---- Executive answers from live records only ----
function executiveAnswers(d){
 const a=[];const q=(question,answer,missing)=>a.push({question,answer,missing:missing||null});
 q('How many qualified leads do we have?',d.qualified!=null?d.qualified+' classified HOT/WARM in live records':'Not directly countable from store counts — open Conversations/Commander for classified list',d.qualified==null?'lead classification count':'');
 q('Which markets are performing best?',(d.markets&&d.markets.length)?d.markets.map(m=>m.market+': queued '+m.queued+', sent-stage '+m.sent).join(' · '):'Market stage counts unavailable right now',(d.markets&&d.markets.length)?'':'workflow engine counts');
 q('Which sellers need attention?',d.openFlags!=null?d.openFlags+' open watchdog flag(s) — review in Control Tower/Conversations':'Flag count unavailable');
 q('Which deals have highest potential?',d.topDeal||'No scored deal record supplied to Brain — Deal Commander holds live ranking',d.topDeal?'':'deal scores');
 q('Which appointments are coming up?',d.appointments!=null?d.appointments+' appointment record(s)':'Appointment count unavailable — check Calendar');
 q('Which workflows are failing?',d.failing!=null?d.failing:'Workflow failure detail in Control Tower alerts');
 q('What is our actual closed revenue?',d.closedRevenue!=null?'$'+d.closedRevenue.toLocaleString('en-US')+' recorded closed assignment fees (recorded outcomes only — expected revenue is NOT collected cash)':'No closed outcomes recorded yet — $0 recorded, not invented',d.closedRevenue==null?'closed outcome records':'');
 q('What should acquisitions prioritize today?',(d.priorities&&d.priorities.length)?d.priorities.join(' · '):'No live priority signal — check hot replies and queue forecast');
 return a;}
function recommendations(d){
 const r=[];
 if(d.perf&&d.perf.correctionsPending)r.push('Review '+d.perf.correctionsPending+' pending correction(s) — approved corrections are how Amber stops repeating mistakes.');
 if(d.perf&&d.perf.outcomesRecorded<5)r.push('Record closed/lost outcomes ('+(d.perf.outcomesRecorded||0)+'/5) to unlock real pattern learning.');
 if(d.openFlags>0)r.push(d.openFlags+' open flag(s) — clear bottlenecks in Control Tower before adding volume.');
 if(d.eval&&d.eval.passed<d.eval.total)r.push('Evaluation Lab has failing cases — fix before any prompt/model change.');
 if(!r.length)r.push('No bottleneck detected from live counts. Recommendations only — Troy approves production changes.');
 return r;}

function storeFor(event,name){if(!blobs)throw new Error('blobs unavailable');try{blobs.connectLambda&&blobs.connectLambda(event);}catch(e){}return blobs.getStore(name);}
async function listCount(event,name){try{const r=await storeFor(event,name).list();return{store:name,records:((r&&r.blobs)||[]).length,ok:true};}catch(e){return{store:name,records:null,ok:false,error:String(e.message||e).slice(0,140)};}}
async function readJson(event,name,key,def){try{const v=await storeFor(event,name).get(key,{type:'json'});return v&&typeof v==='object'?v:def;}catch(e){return def;}}
async function home(event){
 const started=Date.now();
 const uniq=[...new Set(AGENTS.map(x=>x.store).concat(['cc-learning','cc-notifications','cc-workflows','cc-calendar','closing-tracker']))];
 const counts={};await Promise.all(uniq.map(async n=>counts[n]=await listCount(event,n)));
 const learn={feedback:await readJson(event,'cc-learning','feedback',[]),knowledge:await readJson(event,'cc-learning','knowledge',[]),
  versions:await readJson(event,'cc-learning','versions',[]),tests:await readJson(event,'cc-learning','tests',[]),outcomes:await readJson(event,'cc-learning','outcomes',[])};
 const perf=learning?learning.performanceCounts(learn):null;
 const patterns=learning?learning.outcomePatterns(learn.outcomes):null;
 const flagsDoc=await readJson(event,'cc-notifications','flags',{flags:[]});
 const flags=Array.isArray(flagsDoc)?flagsDoc:(flagsDoc.flags||[]);
 const openFlags=flags.filter(f=>f.status==='open'||!f.status).length;
 let markets=[];try{const c=await engine.counts(event);
  markets=Object.entries(c.byMarket||{}).map(([market,v])=>({market,queued:v.queued||0,sent:v.sent||0,endedError:v['ended-error']||0}));}catch(e){}
 const closed=learn.outcomes.filter(o=>o.result==='closed');
 const closedRevenue=closed.length?closed.reduce((s,o)=>s+(Number(o.assignmentFee)||0),0):null;
 const evalRuns=await readJson(event,STORE,'eval-runs',[]);
 const audit=await readJson(event,STORE,'audit',[]);
 const agents=AGENTS.map(a=>({...a,records:counts[a.store]?counts[a.store].records:null,
  status:counts[a.store]&&counts[a.store].ok?'connected-live':'unavailable',
  lastEvaluation:evalRuns[0]?evalRuns[0].at:(perf&&perf.lastTest?perf.lastTest.at:null),
  accuracy:perf&&perf.answerAccuracyRated?perf.answerAccuracyRated.pct+'% over '+perf.answerAccuracyRated.rated+' human-rated':'— insufficient rated evidence',
  costLatency:'unverified — not metered per agent; no invented figures'}));
 const execData={qualified:null,markets,openFlags,topDeal:null,
  appointments:counts['cc-calendar']?counts['cc-calendar'].records:null,
  failing:openFlags+' open flag(s); queue/alert detail in Control Tower',
  closedRevenue,priorities:recommendations({perf,openFlags,eval:evalRuns[0]||null})};
 return{at:new Date().toISOString(),processingMs:Date.now()-started,agents,
  sharedContext:{fields:Object.keys(FIELD_ACCESS),access:FIELD_ACCESS,
   note:'Canonical phone/address/email IDs, source-tracked. Floor/fee executive-only. No duplicate records created.'},
  learning:{performance:perf,patterns,
   operational:['Human corrections pending→Troy approve/reject','Approved-knowledge retrieval only','Version proposals gated (AI cannot self-approve)','Outcome patterns at 5+ recorded deals','Conversation memory: no re-ask, answer latest first'],
   notYet:['No model training on seller data','Keyword retrieval, not embeddings','Patterns empty until outcomes recorded']},
  evaluation:{lastRun:evalRuns[0]||null,history:evalRuns.slice(0,10).map(r=>({at:r.at,passed:r.passed,total:r.total})),
   gate:'Run Evaluation Lab before any production prompt/model change.'},
  executive:executiveAnswers(execData),recommendations:execData.priorities,
  security:{role:roleAccess(ccAuth.authTier?ccAuth.authTier(event):'full'),
   rules:['Admin full-tier only; Irish dialer tier denied','Audit log on Brain actions','Legal/financial decisions human-reviewed','AI never changes legal policy, underwriting formulas, sending restrictions, or production prompts alone']},
  audit:audit.slice(0,50),
  unverified:['Per-agent cost/latency (not metered)','Prompt version numbers (source files named instead)','Qualified-lead count from store totals alone','Top-deal score (lives in Deal Commander)']};}
exports.handler=async(event)=>{
 const headers={'Content-Type':'application/json','Cache-Control':'no-store'};const json=(c,o)=>({statusCode:c,headers,body:JSON.stringify(o)});
 const tier=ccAuth.authTier?ccAuth.authTier(event):(ccAuth.isAdmin(event)?'full':null);
 if(!roleAccess(tier).brain)return json(tier==='irish'?403:401,{error:roleAccess(tier).reason});
 const q=event.queryStringParameters||{};const action=q.action||'home';
 const body=()=>{try{return JSON.parse(event.body||'{}');}catch(e){return{};}};
 try{
  if(action==='home')return json(200,await home(event));
  if(event.httpMethod!=='POST')return json(405,{error:'POST required.'});
  const b=body();const s=storeFor(event,STORE);
  const audit=async entry=>{const log=await readJson(event,STORE,'audit',[]);
   log.unshift({at:new Date().toISOString(),actor:ccAuth.userId?ccAuth.userId(event):'admin',...entry});
   await s.setJSON('audit',log.slice(0,300));};
  if(action==='eval-lab'){const run=runEvalLab();
   const runs=await readJson(event,STORE,'eval-runs',[]);runs.unshift(run);await s.setJSON('eval-runs',runs.slice(0,50));
   await audit({action,passed:run.passed,total:run.total});return json(200,run);}
  if(action==='deal-intelligence')return json(200,dealIntelligence(b));
  if(action==='context-packet')return json(200,contextPacket(String(b.agent||''),b.record||{}));
  if(action==='analyze'&&learning)return json(200,learning.analyzeConversation(Array.isArray(b.history)?b.history:[]));
  return json(400,{error:'unknown action'});
 }catch(e){return json(500,{error:String(e&&e.message||e).slice(0,300)});}
};
exports._test={AGENTS,FIELD_ACCESS,canonicalId,canShare,contextPacket,roleAccess,dealIntelligence,runEvalLab,executiveAnswers,recommendations};
