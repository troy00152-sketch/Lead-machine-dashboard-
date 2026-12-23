'use strict';
/* Integration glue: auto-enqueue on intake, job heartbeats,
   comps-queue processing. All fail-open + gate-closed by default:
   RELIABILITY_LIVE=1 enables ledger/queue writes;
   COMPS_QUEUE_LIVE=1 additionally allows live comps runs (spend).
   Never blocks seller SMS/enroll; never invents comps. */
const lib=require('./cc-reliability-lib');
function addressOf(c){c=c||{};const a=[c.address||c.address1||c.propertyAddress,c.city,c.state,c.zip||c.postalCode].filter(Boolean).join(', ');return a.trim();}
async function autoEnqueue(contacts,deps={}){
  const env=deps.env||process.env;
  if(!lib.liveEnabled(env))return{enqueued:0,reason:'live_gate_closed'};
  try{
    const store=deps.store||lib.blobStore(deps.event);
    const state=await lib.loadState(store);let n=0;
    for(const c of (Array.isArray(contacts)?contacts:[contacts])){
      const address=addressOf(c);if(!address)continue;
      const before=state.queue.items.length;
      const out=lib.enqueue(state.queue,{address,zip:c.zip||c.postalCode||null,source:'intake'},deps.now);
      if(out.ok){state.queue={items:out.items};if(state.queue.items.length>before)n++;}
    }
    await lib.saveState(store,state);return{enqueued:n};
  }catch(e){return{enqueued:0,error:String(e&&e.message||e)};} // fail-open
}
async function heartbeat(job,fn,deps={}){
  const env=deps.env||process.env;
  if(!lib.liveEnabled(env))return fn();
  const now=deps.now||new Date();const id=job+'-'+now.getTime();
  let store,state;
  try{store=deps.store||lib.blobStore(deps.event);state=await lib.loadState(store);
    state.ledger=lib.recordRun(state.ledger,{id,job,status:'started',startedAt:now.toISOString()});
    await lib.saveState(store,state);}catch(e){}
  const t0=Date.now();
  try{const out=await fn();
    try{state=await lib.loadState(store);
      state.ledger=lib.recordRun(state.ledger,{id,job,status:'completed',completedAt:new Date().toISOString(),durationMs:Date.now()-t0});
      await lib.saveState(store,state);}catch(e){}
    return out;
  }catch(err){
    try{state=await lib.loadState(store);
      state.ledger=lib.recordRun(state.ledger,{id,job,status:'failed',completedAt:new Date().toISOString(),durationMs:Date.now()-t0,error:String(err&&err.message||err)});
      await lib.saveState(store,state);}catch(e){}
    throw err;
  }
}
/* Map a gemini-comps style result to queue classification input.
   Only verified sold anchors count; Screen/withheld stays review. */
function mapCompsResult(r){
  r=r||{};const best=r.best3||r.anchors||r.comps||[];
  const anchors=best.filter(a=>a&&(a.verifiedSold||a.soldStatus==='verified'||a.verified))
    .map(a=>({verifiedSold:true,amount:a.amount||a.price,date:a.date||a.saleDate,address:a.address}));
  return{anchors,arv:r.arv||null,mao:r.mao||null,confidence:r.confidence||'low',
    fallback:r.fallback||r.widened||null,error:r.error||null};
}
async function processDueQueue(runner,deps={}){
  const env=deps.env||process.env;
  if(!lib.liveEnabled(env))return{processed:0,reason:'live_gate_closed'};
  if(!deps.synthetic&&env.COMPS_QUEUE_LIVE!=='1')return{processed:0,reason:'comps_queue_gate_closed'};
  const store=deps.store||lib.blobStore(deps.event);
  const state=await lib.loadState(store);const now=deps.now||new Date();
  const due=state.queue.items.filter(i=>i.status==='awaiting'||(i.nextRetryAt&&Date.parse(i.nextRetryAt)<=now.getTime()&&i.status!=='complete'));
  let processed=0;
  for(const item of due.slice(0,deps.limit||20)){
    let result;
    try{result=mapCompsResult(await runner(item));}
    catch(e){result={error:String(e&&e.message||e)};}
    lib.applyResult(state.queue,item.address,result,now);processed++;
  }
  await lib.saveState(store,state);
  return{processed,metrics:lib.dailyMetrics(state.queue,state.ledger,now)};
}
module.exports={addressOf,autoEnqueue,heartbeat,mapCompsResult,processDueQueue};
