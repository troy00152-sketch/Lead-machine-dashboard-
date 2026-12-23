'use strict';
const assert=require('assert');
const lib=require('../netlify/functions/cc-reliability-lib');
let n=0; const t=(name,fn)=>{fn();n++;console.log('ok',name);};
const anchor={verifiedSold:true,amount:100000,date:'2026-11-01'};
t('complete needs 3 verified + arv + mao',()=>{
  assert.equal(lib.classifyComps({anchors:[anchor,anchor,anchor],arv:150000,mao:80000,lao:56000,approved:true}).status,'complete');
  assert.equal(lib.classifyComps({anchors:[anchor],arv:150000,mao:80000,lao:56000,approved:true}).status,'review');
  assert.equal(lib.classifyComps({anchors:[{amount:1,date:'x'}],arv:1,mao:1}).status,'review');
  assert.equal(lib.classifyComps({anchors:[anchor,anchor,anchor],arv:150000,mao:80000,lao:56000,approved:false}).status,'review');
});
t('error = failed, never invented',()=>{
  assert.equal(lib.classifyComps({error:'source down'}).status,'failed');
});
t('enqueue dedupes, requires address',()=>{
  let q={items:[]}; let out=lib.enqueue(q,{address:'1 A St',zip:'46208'});
  q={items:out.items}; out=lib.enqueue(q,{address:'1 a st'});
  assert.equal(out.deduped,true); assert.equal(lib.enqueue(q,{}).ok,false);
});
t('retry backoff then review after max',()=>{
  let q={items:lib.enqueue({items:[]},{address:'2 B St'}).items};
  for(let i=0;i<3;i++) lib.applyResult(q,'2 B St',{anchors:[anchor]});
  assert.equal(q.items[0].status,'review'); assert.equal(q.items[0].arv,null);
});
t('started-not-completed is flagged, stale detected',()=>{
  const now=new Date('2026-12-23T12:00:00Z');
  let led=lib.recordRun({runs:[]},{id:'a',job:'watchdog',status:'started'});
  assert.equal(lib.jobHealth(led,now).find(j=>j.id==='watchdog').status,'started-not-completed');
  led=lib.recordRun(led,{id:'b',job:'backup',status:'completed',completedAt:'2026-12-20T00:00:00Z'});
  assert.equal(lib.jobHealth(led,now).find(j=>j.id==='backup').status,'stale');
});
t('metrics honest on empty',()=>{
  const m=lib.dailyMetrics({items:[]},{runs:[]});
  assert.equal(m.processed,0); assert.equal(m.arvMaoCompletionRate,0);
});
t('gate closed by default',()=>assert.equal(lib.liveEnabled({}),false));
console.log(n+'/'+n+' PASS');
