'use strict';
/* CC Reliability + Comps Queue — pure logic.
   Daily job ledger (started != completed), stale-job detection,
   bounded retry backoff, comps-review queue, daily metrics.
   Never invents comps/ARV: insufficient evidence = review queue
   with a documented reason. No send/spend code exists here. */
const JOBS = [
  { id:'workflow-tick', label:'Seller workflow tick', maxGapMin:5 },
  { id:'inbound-sweep', label:'Bot inbound sweep', maxGapMin:5 },
  { id:'watchdog', label:'Watchdog', maxGapMin:5 },
  { id:'buyer-hunter', label:'Buyer Hunter (8 AM ET)', maxGapMin:1500 },
  { id:'backup', label:'Nightly backup', maxGapMin:1500 },
  { id:'reliability', label:'Reliability daily check', maxGapMin:1500 },
  { id:'comps-queue', label:'Comps queue (every 20 min)', maxGapMin:90 },
  { id:'ceo-audit', label:'CEO audit (weekly)', maxGapMin:11000 },
  { id:'gmail-token-watch', label:'Gmail token watch', maxGapMin:1500 },
];
const MAX_RETRIES = 3;
function liveEnabled(env){ return String((env||process.env).RELIABILITY_LIVE||'').trim()==='1'; }
function backoffMin(attempt){ return Math.min(240, 5*Math.pow(2,Math.max(0,attempt-1))); }
function recordRun(ledger, run){
  const runs=(ledger&&ledger.runs)||[];
  const i=runs.findIndex(r=>r.id===run.id);
  const rec=Object.assign({}, i>=0?runs[i]:{}, run);
  if(i>=0) runs[i]=rec; else runs.push(rec);
  return { runs: runs.slice(-500) };
}
function jobHealth(ledger, now){
  const t=(now||new Date()).getTime();
  return JOBS.map(j=>{
    const rs=((ledger&&ledger.runs)||[]).filter(r=>r.job===j.id);
    const last=rs[rs.length-1]||null;
    const lastDone=[...rs].reverse().find(r=>r.status==='completed')||null;
    let status='unknown';
    if(last&&last.status==='failed') status='failed';
    else if(lastDone) status=(t-Date.parse(lastDone.completedAt))/60000<=j.maxGapMin?'healthy':'stale';
    else if(last) status='started-not-completed';
    return { id:j.id,label:j.label,status,
      lastCompletedAt:lastDone?lastDone.completedAt:null,
      lastError:last&&last.status==='failed'?(last.error||'failed'):null };
  });
}
/* Comps result classification — mirrors Accuracy Engine gates:
   complete ONLY with server valuationApproved=true (stampable exact3,
   evidence-complete, not listed/screen) + >=3 verified sold anchors
   + ARV/MAO/LAO. Screen trio is stored labeled, never complete. */
function classifyComps(r){
  r=r||{};
  const anchors=Array.isArray(r.anchors)?r.anchors.filter(a=>a&&a.verifiedSold&&a.amount>0&&a.date):[];
  if(r.error) return { status:'failed', reason:String(r.error), confidence:'low' };
  if(r.approved===true&&anchors.length>=3&&r.arv>0&&r.mao>0&&r.lao>0)
    return { status:'complete', reason:'approved exact3: 3+ verified sold anchors', confidence:r.confidence||'medium', anchors:anchors.length };
  const why=[];
  if(r.approved!==true) why.push('screen/not approved — numbers labeled, do not quote');
  if(anchors.length<3) why.push('only '+anchors.length+' verified sold anchor(s), need 3');
  if(!(r.arv>0)) why.push('ARV withheld/unproven');
  if(!(r.mao>0)) why.push('MAO withheld/unproven');
  if(!(r.lao>0)) why.push('LAO withheld/unproven');
  if(r.fallback) why.push('fallback used: '+r.fallback);
  return { status:'review', reason:why.join('; '), confidence:'low', anchors:anchors.length };
}
function enqueue(queue, prop, now){
  const q=(queue&&queue.items)||[];
  const key=String(prop.address||'').trim().toLowerCase();
  if(!key) return { ok:false, error:'address_required' };
  const existing=[...q].reverse().find(i=>i.key===key);
  const freshComplete=existing&&existing.status==='complete'&&
    (now||new Date()).getTime()-Date.parse(existing.lastAttemptAt||existing.enqueuedAt||0)<30*86400000;
  if(existing&&(existing.status!=='complete'||freshComplete))
    return { ok:true, deduped:true, status:existing.status, items:q };
  q.push({ key, address:prop.address, zip:prop.zip||null, status:'awaiting',
    attempts:0, enqueuedAt:(now||new Date()).toISOString(), reason:null, nextRetryAt:null });
  return { ok:true, items:q.slice(-2000) };
}
function applyResult(queue, address, result, now){
  const q=(queue&&queue.items)||[]; const t=now||new Date();
  const item=[...q].reverse().find(i=>i.key===String(address||'').trim().toLowerCase()&&i.status!=='complete')
    ||[...q].reverse().find(i=>i.key===String(address||'').trim().toLowerCase());
  if(!item) return { ok:false, error:'not_in_queue' };
  const c=classifyComps(result);
  item.attempts++; item.lastAttemptAt=t.toISOString(); item.reason=c.reason;
  item.confidence=c.confidence; item.anchors=c.anchors||0;
  item.arv=c.status==='complete'?result.arv:null;
  item.mao=c.status==='complete'?result.mao:null;
  item.lao=c.status==='complete'?result.lao:null;
  item.approved=c.status==='complete';
  item.screenArv=result.screenArv||result.arv||null;
  item.screenMao=result.screenMao||result.mao||null;
  item.screenLao=result.screenLao||result.lao||null;
  if(c.status==='complete'){ item.status='complete'; item.nextRetryAt=null; }
  else if(item.attempts>=MAX_RETRIES){ item.status='review'; item.nextRetryAt=null; }
  else { item.status=c.status==='failed'?'failed':'review';
    item.nextRetryAt=new Date(t.getTime()+backoffMin(item.attempts)*60000).toISOString(); }
  return { ok:true, item };
}
function dailyMetrics(queue, ledger, now){
  const items=(queue&&queue.items)||[];
  const by=s=>items.filter(i=>i.status===s).length;
  const complete=by('complete');
  return { date:(now||new Date()).toISOString().slice(0,10),
    received:items.length,processed:items.filter(i=>i.attempts>0).length,retries:items.reduce((a,i)=>a+Math.max(0,(i.attempts||0)-1),0), complete, awaiting:by('awaiting'),
    failed:by('failed'), review:by('review'),
    arvMaoCompletionRate:items.length?Math.round(1000*complete/items.length)/10:0,
    dueNow:items.filter(i=>i.status==='awaiting'||(i.nextRetryAt&&Date.parse(i.nextRetryAt)<=(now||new Date()).getTime()&&i.status!=='complete')).length,
    oldestAwaitingHours:(()=>{const a=items.filter(i=>i.status==='awaiting').map(i=>Date.parse(i.enqueuedAt)).filter(Number.isFinite);
      return a.length?Math.round(((now||new Date()).getTime()-Math.min(...a))/360000)/10:0;})(),
    compsToday:(queue&&queue.daily&&queue.daily.date===(now||new Date()).toISOString().slice(0,10))?queue.daily.count||0:0,
    jobs:jobHealth(ledger,now) };
}
function blobStore(event){
  const blobs = require('@netlify/blobs');
  /* connectLambda first (house Nov 19 rule; same as buyer-hunter /
     frontier): without it getStore throws in Lambda-compat mode
     because the Blobs context was never configured from the event.
     That was the Dec 23 "env=1 but page not activated" failure —
     gate open, API crashed on store access, page masked it. */
  try { if (event && typeof blobs.connectLambda === 'function') blobs.connectLambda(event); } catch (e) {}
  /* NEVER consistency:'strong' (Dec 5 lesson, re-proven Dec 23 live
     503): production has no uncachedEdgeURL, so a strong store
     throws BlobsConsistencyError on every read/write — metrics API
     503 store_error, heartbeats/enqueue fail-open silently, ledger
     stays empty. Default (eventual) consistency only, same as
     buyer-hunter/frontier/deals-api. */
  return blobs.getStore({ name:'cc-reliability' });
}
async function loadState(store){
  const [ledger,queue]=await Promise.all([store.get('ledger',{type:'json'}),store.get('queue',{type:'json'})]);
  return { ledger:ledger||{runs:[]}, queue:queue||{items:[]} };
}
async function saveState(store,state){
  await store.setJSON('ledger',state.ledger); await store.setJSON('queue',state.queue);
}
/* Single-key saves: heartbeat (ledger) must never clobber a queue
   update that landed after its load, and vice versa (eventual
   consistency race, Dec 23 permanent-daily guard). */
async function saveLedger(store,state){ await store.setJSON('ledger',state.ledger); }
async function saveQueue(store,state){ await store.setJSON('queue',state.queue); }
module.exports={JOBS,MAX_RETRIES,liveEnabled,backoffMin,recordRun,jobHealth,
  classifyComps,enqueue,applyResult,dailyMetrics,blobStore,loadState,saveState,saveLedger,saveQueue};
