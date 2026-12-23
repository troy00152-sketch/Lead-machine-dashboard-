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
      if(out.ok){state.queue=Object.assign({},state.queue,{items:out.items});if(state.queue.items.length>before)n++;}
    }
    await lib.saveQueue(store,state);return{enqueued:n};
  }catch(e){return{enqueued:0,error:String(e&&e.message||e)};} // fail-open
}
async function heartbeat(job,fn,deps={}){
  const env=deps.env||process.env;
  if(!lib.liveEnabled(env))return fn();
  const now=deps.now||new Date();const id=job+'-'+now.getTime();
  let store,state;
  try{store=deps.store||lib.blobStore(deps.event);state=await lib.loadState(store);
    state.ledger=lib.recordRun(state.ledger,{id,job,status:'started',startedAt:now.toISOString()});
    await lib.saveLedger(store,state);}catch(e){}
  const t0=Date.now();
  try{const out=await fn();
    try{state=await lib.loadState(store);
      state.ledger=lib.recordRun(state.ledger,{id,job,status:'completed',completedAt:new Date().toISOString(),durationMs:Date.now()-t0});
      await lib.saveLedger(store,state);}catch(e){}
    return out;
  }catch(err){
    try{state=await lib.loadState(store);
      state.ledger=lib.recordRun(state.ledger,{id,job,status:'failed',completedAt:new Date().toISOString(),durationMs:Date.now()-t0,error:String(err&&err.message||err)});
      await lib.saveLedger(store,state);}catch(e){}
    throw err;
  }
}
/* Map a gemini-comps style result to queue classification input.
   Only verified sold anchors count; Screen/withheld stays review. */
function mapCompsResult(r){
  r=r||{};const best=r.best3||r.anchors||r.comps||[];
  const anchors=best.filter(a=>{if(!a)return false;
      const st=String(a.soldStatus||a.saleStatus||a.status||'').toLowerCase();
      return a.verifiedSold===true||a.verified===true||st==='verified'||
        ((st==='sold'||st==='closed')&&(a.source||a.sourceRef||a.sourceUrl));})
    .map(a=>({verifiedSold:true,amount:a.amount||a.price,date:a.date||a.saleDate,address:a.address}));
  const listed=!!(r.listing&&(r.listing.listed===true||r.listing.pass===true||
    ['active','pending','contingent','listed','for sale','under contract'].includes(String(r.listing.status||'').toLowerCase())));
  return{anchors,arv:r.arv||null,mao:r.mao||null,lao:r.lao||null,
    screenArv:r.arv||null,screenMao:r.mao||null,screenLao:r.lao||null,
    approved:r.valuationApproved===true&&!listed&&r.doNotStamp!==true&&r.thin!==true,
    confidence:r.confidence||'low',
    fallback:[r.fallback||r.widened||null,listed?'listed with realtor = PASS':null,
      r.listingNotChecked?'listing not checked':null].filter(Boolean).join('; ')||null,
    error:r.error||null};
}
async function processDueQueue(runner,deps={}){
  const env=deps.env||process.env;
  if(!lib.liveEnabled(env))return{processed:0,reason:'live_gate_closed'};
  if(!deps.synthetic&&String(env.COMPS_QUEUE_LIVE||'').trim()!=='1')return{processed:0,reason:'comps_queue_gate_closed'};
  const store=deps.store||lib.blobStore(deps.event);
  const state=await lib.loadState(store);const now=deps.now||new Date();
  const today=now.toISOString().slice(0,10);
  if(!state.queue.daily||state.queue.daily.date!==today)state.queue.daily={date:today,count:0};
  const capRaw=deps.dailyCap!=null?deps.dailyCap:env.COMPS_QUEUE_DAILY_CAP;
  const cap=Math.max(1,Math.min(200,parseInt(capRaw,10)||72));
  if(state.queue.daily.count>=cap)
    return{processed:0,reason:'daily_cap_reached',cap,metrics:lib.dailyMetrics(state.queue,state.ledger,now)};
  const due=state.queue.items.filter(i=>i.status==='awaiting'||(i.nextRetryAt&&Date.parse(i.nextRetryAt)<=now.getTime()&&i.status!=='complete'))
    .sort((a,b)=>Date.parse(a.enqueuedAt||0)-Date.parse(b.enqueuedAt||0));
  let processed=0;
  const limit=Math.max(1,Math.min(deps.limit||20,cap-state.queue.daily.count));
  for(const item of due.slice(0,limit)){
    let result;
    try{result=mapCompsResult(await runner(item));}
    catch(e){result={error:String(e&&e.message||e)};}
    lib.applyResult(state.queue,item.address,result,now);
    state.queue.daily.count++;processed++;
    await lib.saveQueue(store,state); /* per-item: crash never re-spends finished houses */
  }
  if(!processed)await lib.saveQueue(store,state);
  return{processed,cap,metrics:lib.dailyMetrics(state.queue,state.ledger,now)};
}
module.exports={addressOf,autoEnqueue,heartbeat,mapCompsResult,processDueQueue};
