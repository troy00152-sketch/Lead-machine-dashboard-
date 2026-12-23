'use strict';
/* Reliability + comps-queue API. Admin only (lm_auth).
   GET -> daily metrics + queue. POST enqueue / comps-result / run.
   Gate RELIABILITY_LIVE='1' required; closed = no Blobs access.
   No send/spend endpoints exist. */
const crypto=require('crypto');
const lib=require('./cc-reliability-lib');
const H={'Content-Type':'application/json','Cache-Control':'no-store'};
const json=(s,o)=>({statusCode:s,headers:H,body:JSON.stringify(o)});
function isAdmin(event,env){
  const secret=(env||process.env).GATE_SECRET||(env||process.env).DASHBOARD_PASSWORD;
  if(!secret) return false;
  const cookie=String((event.headers||{}).cookie||(event.headers||{}).Cookie||'')
    .split(';').map(s=>s.trim()).find(s=>s.startsWith('lm_auth='));
  if(!cookie) return false;
  const [expiry,sig]=cookie.slice(8).split('.');
  if(!expiry||!sig||parseInt(expiry,10)*1000<Date.now()) return false;
  const exp=crypto.createHmac('sha256',secret).update(expiry).digest('hex');
  const a=Buffer.from(sig),b=Buffer.from(exp);
  return a.length===b.length&&crypto.timingSafeEqual(a,b);
}
async function handle(event,deps={}){
  const env=deps.env||process.env;
  if(!isAdmin(event,env)) return json(401,{error:'Not signed in'});
  if(!lib.liveEnabled(env)) return json(200,{enabled:false,reason:'live_gate_closed',
    note:'Set RELIABILITY_LIVE=1 (separate authorization) to activate.'});
  let store,state;
  try{
    store=deps.store||lib.blobStore(event);
    state=await lib.loadState(store);
  }catch(e){
    /* Gate is open but the store failed — say so. Never let this
       read as "not activated" (Dec 23 masking bug). */
    return json(503,{enabled:false,liveGate:true,reason:'store_error',
      error:String(e&&e.message||e),
      note:'RELIABILITY_LIVE is on, but the reliability store could not be read.'});
  }
  if(event.httpMethod==='POST'){
    let b={}; try{b=JSON.parse(event.body||'{}');}catch(e){}
    if(b.action==='enqueue'){
      const out=lib.enqueue(state.queue,b); if(!out.ok) return json(400,out);
      state.queue={items:out.items};
    } else if(b.action==='comps-result'){
      const out=lib.applyResult(state.queue,b.address,b.result);
      if(!out.ok) return json(400,out);
    } else if(b.action==='run'){
      state.ledger=lib.recordRun(state.ledger,b.run||{});
    } else return json(400,{error:'unknown_action'});
    try{ await lib.saveState(store,state); }
    catch(e){ return json(503,{enabled:false,liveGate:true,reason:'store_error',
      error:String(e&&e.message||e),
      note:'RELIABILITY_LIVE is on, but the reliability store could not be written.'}); }
  }
  return json(200,{enabled:true,metrics:lib.dailyMetrics(state.queue,state.ledger),
    queue:state.queue.items.slice(-200)});
}
exports.handler=event=>handle(event);
module.exports={handler:exports.handler,handle,isAdmin};
