// cc-learning.js — Phase 3 Self-Learning AI (Troy Dec 19 2026).
// Real blob stores: feedback/corrections, knowledge base (versioned,
// approval-gated), AI version proposals (Troy approves — NO uncontrolled
// self-modification), testing lab runs (deterministic guard cases),
// deal outcomes + pattern analysis (correlation ≠ causation, min sample),
// performance counts from real records only — never manufactured %.
'use strict';
const ccAuth=require('./cc-auth');
let blobs=null;try{blobs=require('@netlify/blobs');}catch(e){}
let guards=null;try{guards=require('../../bot/src/guards');}catch(e){}
let memory=null;try{memory=require('../../bot/src/memory');}catch(e){}
const STORE='cc-learning';
const DEPARTMENTS=['Property Intelligence','AI Acquisitions','Skip Tracing','AI Underwriting','ARV and MAO','Repair Estimator','AI Attorney','Deal Commander','Cash Buyer Intelligence','Dispositions','Transaction Management','Financial Center','Conversational AI (Amber)','Sam (voice)'];
const AGENTS=[
 {id:'amber',name:'Amber — seller text bot',where:'bot/src/handler.js + prompt.js + guards.js'},
 {id:'sam',name:'Sam — inbound voice',where:'netlify/functions/cc-sam-webhook.js'},
 {id:'attorney',name:'AI Attorney',where:'netlify/functions/cc-attorney.js'},
 {id:'commander',name:'Deal Commander',where:'commander.html'},
 {id:'underwriting',name:'Comps / Underwriting',where:'Command Center comps engine'}];

// ---- pure logic (tested) ----
function analyzeConversation(history){
 const mem=memory?memory.extractMemory(history):{};
 const inbound=(history||[]).filter(m=>m.direction==='inbound').map(m=>String(m.body||''));
 const text=inbound.join(' ').toLowerCase();
 const signals=[];
 if(/\b(yes|sure|okay|ok|sounds good|let'?s talk|call me)\b/.test(text))signals.push('positive-intent');
 if(/\b(no interest|not interested|stop|leave me alone)\b/.test(text))signals.push('negative-intent');
 if(mem.askingPrice)signals.push('price-named');
 if(mem.timeline)signals.push('timeline-given');
 if(mem.condition&&mem.condition.length)signals.push('condition-given');
 if(mem.objections&&mem.objections.length)signals.push('objection');
 let classification='UNQUALIFIED';
 if(signals.includes('negative-intent'))classification='NOT INTERESTED';
 else if(signals.includes('positive-intent')&&(mem.askingPrice||mem.timeline))classification='HOT';
 else if(mem.askingPrice||mem.timeline||(mem.condition&&mem.condition.length))classification='WARM';
 else if(inbound.length)classification='ENGAGED';
 const next=classification==='HOT'?'Offer call times / book appointment'
  :classification==='WARM'?'Ask the one missing qualifier (motivation, condition, timeline, or price)'
  :classification==='NOT INTERESTED'?'Seal DND — do not contact'
  :classification==='ENGAGED'?'Answer their question first, then one motivation question'
  :'No seller evidence yet';
 return {memory:mem,signals,classification,nextAction:next,
  note:'Classification from actual conversation evidence only.'};
}
function performanceCounts(data){
 const fb=data.feedback||[],tests=data.tests||[],out=data.outcomes||[],kb=data.knowledge||[],ver=data.versions||[];
 const accurate=fb.filter(f=>f.verdict==='accurate').length;
 const inaccurate=fb.filter(f=>f.verdict==='inaccurate').length;
 const rated=accurate+inaccurate;
 const lastTest=tests[0]||null;
 return {
  feedbackTotal:fb.length,accurate,inaccurate,
  answerAccuracyRated:rated?{accurate,rated,pct:Math.round(100*accurate/rated)}:null,
  correctionsPending:fb.filter(f=>f.status==='pending').length,
  correctionsApproved:fb.filter(f=>f.status==='approved').length,
  knowledgeDocs:kb.length,knowledgeApproved:kb.filter(k=>k.status==='approved').length,
  versionProposals:ver.length,versionsApproved:ver.filter(v=>v.status==='approved').length,
  versionsPending:ver.filter(v=>v.status==='proposed').length,
  testRuns:tests.length,lastTest:lastTest?{at:lastTest.at,passed:lastTest.passed,total:lastTest.total}:null,
  outcomesRecorded:out.length,
  dealsClosed:out.filter(o=>o.result==='closed').length,
  dealsLost:out.filter(o=>o.result==='lost').length,
  note:'Real measured counts only. No manufactured percentages; accuracy shows only over human-rated answers.'};
}
function outcomePatterns(outcomes){
 const out=outcomes||[];const patterns=[];
 const closed=out.filter(o=>o.result==='closed'),lost=out.filter(o=>o.result==='lost');
 if(out.length<5)return{patterns:[],sample:out.length,
  note:'Not enough recorded outcomes yet (need 5+) — patterns would be invented. Record closed/lost deals as they happen.'};
 const avg=(arr,k)=>{const v=arr.map(o=>Number(o[k])).filter(Number.isFinite);return v.length?Math.round(v.reduce((a,b)=>a+b,0)/v.length):null;};
 const bySource={};
 for(const o of out){const s=o.leadSource||'unknown';bySource[s]=bySource[s]||{total:0,closed:0};bySource[s].total++;if(o.result==='closed')bySource[s].closed++;}
 for(const [s,v] of Object.entries(bySource))if(v.total>=3)
   patterns.push({kind:'lead-source',detail:s+': '+v.closed+'/'+v.total+' closed',sample:v.total});
 const arvErr=closed.map(o=>(Number(o.actualResale)&&Number(o.estimatedArv))?Number(o.actualResale)-Number(o.estimatedArv):null).filter(v=>v!==null);
 if(arvErr.length>=3)patterns.push({kind:'underwriting',detail:'Avg actual resale minus estimated ARV: $'+Math.round(arvErr.reduce((a,b)=>a+b,0)/arvErr.length).toLocaleString('en-US'),sample:arvErr.length});
 const repErr=closed.map(o=>(Number(o.actualRepairs)&&Number(o.estimatedRepairs))?Number(o.actualRepairs)-Number(o.estimatedRepairs):null).filter(v=>v!==null);
 if(repErr.length>=3)patterns.push({kind:'underwriting',detail:'Avg actual repairs minus estimated: $'+Math.round(repErr.reduce((a,b)=>a+b,0)/repErr.length).toLocaleString('en-US'),sample:repErr.length});
 return{patterns,sample:out.length,closed:closed.length,lost:lost.length,
  avgAssignmentFee:avg(closed,'assignmentFee'),
  note:'Correlation, not proven causation. Underwriting hard-locked ARV/MAO rules never auto-change — Troy approves any rule change.'};
}
function retrieveKnowledge(docs,query){
 const q=String(query||'').toLowerCase().split(/[^a-z0-9]+/).filter(w=>w.length>3);
 return (docs||[]).filter(d=>d.status==='approved').map(d=>{
   const hay=(d.title+' '+d.body).toLowerCase();
   const score=q.reduce((a,w)=>a+(hay.includes(w)?1:0),0);
   return{...d,score};}).filter(d=>d.score>0).sort((a,b)=>b.score-a.score).slice(0,5)
   .map(d=>({id:d.id,title:d.title,category:d.category,version:d.version,score:d.score,
     excerpt:String(d.body).slice(0,400),
     note:'Approved knowledge — not verified legal authority unless separately attorney-approved.'}));
}
// Testing lab: deterministic cases against the REAL guard/memory code.
function runTestLab(){
 const cases=[];
 const t=(name,fn)=>{let pass=false,detail='';try{const r=fn();pass=!!r.pass;detail=r.detail||'';}catch(e){detail=e.message;}cases.push({name,pass,detail});};
 t('Opt-out "STOP" seals',()=>({pass:guards&&guards.classifyInbound('STOP',[],{}).verdict==='silence-dnd',detail:'classifyInbound'}));
 t('Embedded stop "Dude stop" seals',()=>({pass:guards&&guards.classifyInbound('Dude stop',[],{}).verdict==='silence-dnd',detail:'Siete fixture'}));
 t('"No interest" seals',()=>({pass:guards&&guards.classifyInbound('No interest',[],{}).verdict==='silence-dnd',detail:'Maria Langston fixture'}));
 t('Are-you-local detected, no site push',()=>({pass:guards&&guards.detectLocalQuestion('Are you local')&&!/directpropertybuyersllc/.test(guards.LOCAL_PRESENCE_TEXT||''),detail:guards.LOCAL_PRESENCE_TEXT||''}));
 t('Wrong number recognized',()=>({pass:guards&&(guards.isClearWrongPerson('wrong number, this is not me')||guards.isBareWrongNumber('wrong number')),detail:'wrong-person guard'}));
 t('Memory: price+condition+timeline remembered, no re-ask',()=>{
   const h=[{direction:'outbound',body:'What kind of shape is it in?'},{direction:'inbound',body:'Roof is old, kitchen needs work. I want 90k, moving next month, inherited it.'}];
   const m=memory.extractMemory(h);
   return{pass:m.askingPrice===90000&&m.answeredTopics.includes('condition')&&m.answeredTopics.includes('timeline'),detail:m.summary||''};});
 t('Conversation analysis: hot seller',()=>{
   const a=analyzeConversation([{direction:'inbound',body:'Yes call me, I want 80000, need to sell this month'}]);
   return{pass:a.classification==='HOT',detail:a.classification+' — '+a.nextAction};});
 t('Conversation analysis: not interested seals',()=>{
   const a=analyzeConversation([{direction:'inbound',body:'No interest'}]);
   return{pass:a.classification==='NOT INTERESTED',detail:a.nextAction};});
 t('Version gate: proposal cannot self-approve',()=>{
   const v={status:'proposed'};return{pass:transitionVersion(v,'approve','ai')===null,detail:'AI actor blocked; Troy/admin only'};});
 t('Knowledge: unapproved docs never retrieved',()=>{
   const r=retrieveKnowledge([{id:'1',title:'x',body:'wholesaling rules',status:'pending',version:1}],'wholesaling');
   return{pass:r.length===0,detail:'pending excluded'};});
 return{cases,passed:cases.filter(c=>c.pass).length,total:cases.length,at:new Date().toISOString()};
}
function transitionVersion(v,action,actor){
 if(actor==='ai')return null; // no uncontrolled self-modification, ever
 if(action==='approve'&&v.status==='proposed')return{...v,status:'approved'};
 if(action==='reject'&&v.status==='proposed')return{...v,status:'rejected'};
 if(action==='rollback'&&v.status==='approved')return{...v,status:'rolled-back'};
 return null;
}
function automationRecommendations(data){
 const recs=[];const p=performanceCounts(data);
 if(p.correctionsPending)recs.push({fix:'Review '+p.correctionsPending+' pending AI correction(s)',impact:'Approved corrections improve future answers'});
 if(p.versionsPending)recs.push({fix:p.versionsPending+' AI version proposal(s) awaiting your approval',impact:'Nothing publishes without Troy'});
 if(!p.testRuns)recs.push({fix:'Run the Testing Lab before next AI change',impact:'Baseline pass/fail on real guard cases'});
 if(p.outcomesRecorded<5)recs.push({fix:'Record closed/lost deal outcomes ('+p.outcomesRecorded+'/5)',impact:'Unlocks real pattern analysis — no invented patterns before that'});
 if(!p.knowledgeApproved)recs.push({fix:'Approve knowledge-base documents',impact:'Amber/departments retrieve only approved knowledge'});
 return{recommendations:recs,note:'Recommendations only — no workflow activates without Troy authorization.'};
}

function makeStore(event){if(!blobs)throw new Error('@netlify/blobs unavailable');try{if(blobs.connectLambda)blobs.connectLambda(event);}catch(e){}return blobs.getStore(STORE);}
async function readJson(s,k,def){try{const v=await s.get(k,{type:'json'});return v&&typeof v==='object'?v:def;}catch(e){return def;}}
exports.handler=async(event)=>{
 const headers={'Content-Type':'application/json','Cache-Control':'no-store'};
 const json=(c,o)=>({statusCode:c,headers,body:JSON.stringify(o)});
 if(!ccAuth.isAdmin(event))return json(401,{error:'Not signed in.'});
 const q=event.queryStringParameters||{};const action=q.action||'home';const now=new Date().toISOString();
 const body=()=>{try{return JSON.parse(event.body||'{}');}catch(e){return{};}};
 try{
  if(action==='analyze'&&event.httpMethod==='POST'){const b=body();
    const history=Array.isArray(b.history)?b.history:String(b.text||'').split('\n').filter(Boolean).map(l=>({direction:/^out:/i.test(l)?'outbound':'inbound',body:l.replace(/^(in|out):/i,'').trim()}));
    return json(200,analyzeConversation(history));}
  if(action==='test-lab'&&event.httpMethod==='POST'){
    const run=runTestLab();const s=makeStore(event);
    const tests=await readJson(s,'tests',[]);tests.unshift(run);await s.setJSON('tests',tests.slice(0,50));
    return json(200,run);}
  const s=makeStore(event);
  const load=async()=>({feedback:await readJson(s,'feedback',[]),knowledge:await readJson(s,'knowledge',[]),
    versions:await readJson(s,'versions',[]),tests:await readJson(s,'tests',[]),outcomes:await readJson(s,'outcomes',[])});
  if(action==='home'){const d=await load();
    return json(200,{departments:DEPARTMENTS,agents:AGENTS,performance:performanceCounts(d),
      patterns:outcomePatterns(d.outcomes),automation:automationRecommendations(d),
      feedback:d.feedback.slice(0,50),knowledge:d.knowledge.map(k=>({...k,body:String(k.body).slice(0,300)})),
      versions:d.versions,tests:d.tests.slice(0,10),outcomes:d.outcomes.slice(0,50),
      rules:['No uncontrolled AI self-modification — Troy approves every production change','One unverified correction never becomes a verified legal/property fact','Uploaded docs are not verified legal authority','Correlation is not causation','Hard-locked ARV/MAO rules never auto-change','No training on private seller data without explicit permission']});}
  if(action==='feedback'&&event.httpMethod==='POST'){const b=body();
    if(!b.note&&!b.verdict)return json(400,{error:'Correction note or verdict required.'});
    const fb=await readJson(s,'feedback',[]);
    const rec={id:'fb'+Date.now().toString(36),at:now,agent:String(b.agent||'amber').slice(0,40),
      verdict:['accurate','inaccurate'].includes(b.verdict)?b.verdict:null,
      original:String(b.original||'').slice(0,2000),correction:String(b.correction||'').slice(0,2000),
      note:String(b.note||'').slice(0,2000),status:'pending',
      note2:'Pending until Troy/admin approves — never auto-verified.'};
    fb.unshift(rec);await s.setJSON('feedback',fb.slice(0,500));return json(200,{recorded:rec});}
  if(action==='feedback-decide'&&event.httpMethod==='POST'){const b=body();
    const fb=await readJson(s,'feedback',[]);const rec=fb.find(f=>f.id===b.id);
    if(!rec)return json(404,{error:'Feedback not found.'});
    if(!['approved','rejected'].includes(b.decision))return json(400,{error:'approved or rejected required.'});
    rec.status=b.decision;rec.decidedAt=now;await s.setJSON('feedback',fb);
    return json(200,{recorded:rec});}
  if(action==='knowledge'&&event.httpMethod==='POST'){const b=body();
    if(!b.title||!b.body)return json(400,{error:'Title and document text required.'});
    const kb=await readJson(s,'knowledge',[]);
    const prior=kb.filter(k=>k.title===String(b.title).slice(0,160));
    const rec={id:'kb'+Date.now().toString(36),at:now,title:String(b.title).slice(0,160),
      category:String(b.category||'procedure').slice(0,60),body:String(b.body).slice(0,50000),
      version:prior.length+1,status:'pending',source:String(b.source||'Troy/admin upload').slice(0,160)};
    kb.unshift(rec);await s.setJSON('knowledge',kb.slice(0,200));
    return json(200,{recorded:{...rec,body:undefined},note:'Pending approval — not retrieved, not legal authority, until approved.'});}
  if(action==='knowledge-decide'&&event.httpMethod==='POST'){const b=body();
    const kb=await readJson(s,'knowledge',[]);const rec=kb.find(k=>k.id===b.id);
    if(!rec)return json(404,{error:'Document not found.'});
    if(!['approved','rejected'].includes(b.decision))return json(400,{error:'approved or rejected required.'});
    rec.status=b.decision;rec.decidedAt=now;await s.setJSON('knowledge',kb);
    return json(200,{recorded:{...rec,body:undefined}});}
  if(action==='retrieve'){const kb=await readJson(s,'knowledge',[]);
    return json(200,{results:retrieveKnowledge(kb,q.query||'')});}
  if(action==='version-propose'&&event.httpMethod==='POST'){const b=body();
    if(!b.agent||!b.change)return json(400,{error:'Agent and proposed change required.'});
    const ver=await readJson(s,'versions',[]);
    const rec={id:'v'+Date.now().toString(36),at:now,agent:String(b.agent).slice(0,40),
      change:String(b.change).slice(0,4000),reason:String(b.reason||'').slice(0,1000),
      status:'proposed',note:'AI may propose; only Troy/admin approval publishes. Rollback available after approval.'};
    ver.unshift(rec);await s.setJSON('versions',ver.slice(0,200));return json(200,{recorded:rec});}
  if(action==='version-decide'&&event.httpMethod==='POST'){const b=body();
    const ver=await readJson(s,'versions',[]);const i=ver.findIndex(v=>v.id===b.id);
    if(i<0)return json(404,{error:'Version proposal not found.'});
    const next=transitionVersion(ver[i],b.decision,'admin');
    if(!next)return json(400,{error:'Invalid transition from '+ver[i].status+' via '+b.decision+'.'});
    next.decidedAt=now;ver[i]=next;await s.setJSON('versions',ver);
    return json(200,{recorded:next,note:'Recorded. Applying an approved prompt/config change is a separate tested deploy — this registry never self-modifies production.'});}
  if(action==='outcome'&&event.httpMethod==='POST'){const b=body();
    if(!['closed','lost'].includes(b.result))return json(400,{error:'result closed or lost required.'});
    const out=await readJson(s,'outcomes',[]);
    const rec={id:'oc'+Date.now().toString(36),at:now,result:b.result,
      property:String(b.property||'').slice(0,200),market:String(b.market||'').slice(0,60),
      leadSource:String(b.leadSource||'').slice(0,80),
      estimatedArv:Number(b.estimatedArv)||null,actualResale:Number(b.actualResale)||null,
      estimatedRepairs:Number(b.estimatedRepairs)||null,actualRepairs:Number(b.actualRepairs)||null,
      assignmentFee:Number(b.assignmentFee)||null,purchasePrice:Number(b.purchasePrice)||null,
      buyer:String(b.buyer||'').slice(0,120),notes:String(b.notes||'').slice(0,1000)};
    out.unshift(rec);await s.setJSON('outcomes',out.slice(0,500));
    return json(200,{recorded:rec,patterns:outcomePatterns(out)});}
  return json(400,{error:'unknown action'});
 }catch(e){return json(500,{error:'Learning module: '+e.message});}
};
module.exports={analyzeConversation,performanceCounts,outcomePatterns,retrieveKnowledge,runTestLab,transitionVersion,automationRecommendations,DEPARTMENTS,AGENTS,handler:exports.handler};
