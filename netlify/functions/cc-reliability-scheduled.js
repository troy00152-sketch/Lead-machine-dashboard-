'use strict';
/* Daily reliability check (schedule in netlify.toml, 13:30 UTC).
   Records its own completion in the ledger, flags stale/failed jobs
   and comps items past retry time. Alerting = metrics API/dashboard;
   no messages sent, no spend. Gate RELIABILITY_LIVE='1'. */
const lib=require('./cc-reliability-lib');
async function runScheduled(event,deps={}){
  const env=deps.env||process.env;
  if(((event&&event.headers)||{})['x-nf-event']!=='schedule')
    return {statusCode:403,body:JSON.stringify({error:'Scheduled only'})};
  if(!lib.liveEnabled(env))
    return {statusCode:200,body:JSON.stringify({ok:true,ran:false,reason:'live_gate_closed'})};
  const now=deps.now||new Date();
  const store=deps.store||lib.blobStore(event);
  const state=await lib.loadState(store);
  const id='reliability-'+now.toISOString().slice(0,10);
  state.ledger=lib.recordRun(state.ledger,{id,job:'reliability',status:'started',startedAt:now.toISOString()});
  const metrics=lib.dailyMetrics(state.queue,state.ledger,now);
  const alerts=metrics.jobs.filter(j=>j.status==='stale'||j.status==='failed'||j.status==='started-not-completed')
    .map(j=>j.id+':'+j.status);
  const dueRetry=state.queue.items.filter(i=>i.nextRetryAt&&Date.parse(i.nextRetryAt)<=now.getTime()).length;
  state.ledger=lib.recordRun(state.ledger,{id,job:'reliability',status:'completed',
    completedAt:new Date().toISOString(),alerts,dueRetry});
  await lib.saveState(store,state);
  return {statusCode:200,body:JSON.stringify({ok:true,ran:true,alerts,dueRetry,metrics})};
}
exports.handler=event=>runScheduled(event);
module.exports={handler:exports.handler,runScheduled};
