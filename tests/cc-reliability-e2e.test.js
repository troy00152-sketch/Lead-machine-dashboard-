'use strict';
const assert=require('assert');
const lib=require('../netlify/functions/cc-reliability-lib');
const integ=require('../netlify/functions/cc-reliability-integrate');
function memStore(){const m={};return{get:async k=>m[k]||null,setJSON:async(k,v)=>{m[k]=JSON.parse(JSON.stringify(v));},_m:m};}
(async()=>{
  let n=0;const t=(name,fn)=>{fn();n++;console.log('ok',name);};
  const env={RELIABILITY_LIVE:'1'};const store=memStore();
  // 1 intake auto-enqueue (synthetic)
  let out=await integ.autoEnqueue([
    {address:'1 Good St',city:'Indianapolis',state:'IN',zip:'46208'},
    {address:'2 Thin St',city:'Chocowinity',state:'NC',zip:'27817'},
    {address:'1 Good St',city:'Indianapolis',state:'IN',zip:'46208'}],{env,store});
  t('auto-enqueue dedupes intake',()=>assert.equal(out.enqueued,2));
  // 2 comps runner synthetic: good=3 verified, thin=0
  const anchor={verifiedSold:true,amount:120000,date:'2026-11-01',address:'9 Comp St'};
  const runner=async item=>item.address.startsWith('1 Good')
    ?{best3:[anchor,anchor,anchor],arv:150000,mao:80000,lao:56000,valuationApproved:true,confidence:'high'}
    :{best3:[],arv:null,mao:null,fallback:'radius widened to 2mi, still 0 verified'};
  out=await integ.processDueQueue(runner,{env,store,synthetic:true});
  t('queue processed both',()=>assert.equal(out.processed,2));
  let state=await lib.loadState(store);
  const good=state.queue.items.find(i=>i.address.startsWith('1 Good'));
  const thin=state.queue.items.find(i=>i.address.startsWith('2 Thin'));
  t('complete only with evidence+ARV+MAO',()=>{assert.equal(good.status,'complete');assert.equal(good.arv,150000);assert.equal(good.lao,56000);assert.equal(good.approved,true);});
  t('thin -> review w/ reason, no invented numbers',()=>{
    assert.equal(thin.status,'review');assert.equal(thin.arv,null);
    assert.match(thin.reason,/only 0 verified/);assert.match(thin.reason,/fallback/);});
  // 3 heartbeat success + failure recorded
  await integ.heartbeat('watchdog',async()=>({ok:true}),{env,store});
  await assert.rejects(integ.heartbeat('backup',async()=>{throw new Error('boom');},{env,store}));
  state=await lib.loadState(store);
  const health=lib.jobHealth(state.ledger,new Date());
  t('heartbeat completed/failed in ledger',()=>{
    assert.equal(health.find(j=>j.id==='watchdog').status,'healthy');
    assert.equal(health.find(j=>j.id==='backup').status,'failed');});
  // 4 gates closed = no writes, fn still runs (fail-open)
  const store2=memStore();
  out=await integ.autoEnqueue([{address:'3 X St'}],{env:{},store:store2});
  t('gate closed auto-enqueue no-op',()=>assert.equal(out.enqueued,0));
  assert.equal(await integ.heartbeat('watchdog',async()=>42,{env:{},store:store2}),42);n++;console.log('ok gate closed heartbeat fail-open');
  out=await integ.processDueQueue(runner,{env,store}); // no COMPS_QUEUE_LIVE
  t('live comps spend gate closed',()=>assert.equal(out.reason,'comps_queue_gate_closed'));
  // 5 metrics dashboard numbers
  const m=lib.dailyMetrics(state.queue,state.ledger,new Date());
  t('metrics received/complete/review/rate',()=>{
    assert.equal(m.received,2);assert.equal(m.complete,1);assert.equal(m.review,1);
    assert.equal(m.arvMaoCompletionRate,50);assert.ok(m.jobs.length>=8);});
  console.log(n+'/'+n+' PASS');
})().catch(e=>{console.error(e);process.exit(1);});
