'use strict';
/* Dec 23 regression: RELIABILITY_LIVE=1 + redeploy, page still said
   "not activated". Root causes pinned here:
   1. blobStore never called connectLambda(event) (house Nov 19 rule)
      -> getStore throws in Lambda-compat mode once gate opens.
   2. API let that throw unhandled; page masked ANY non-enabled
      response (401/500/store crash) as "not activated".
   3. liveEnabled strict ==='1' broke on env paste whitespace. */
const assert=require('assert');
const crypto=require('crypto');
const fs=require('fs');
const path=require('path');
const lib=require('../netlify/functions/cc-reliability-lib');
const api=require('../netlify/functions/cc-reliability-api');
let n=0; const ok=name=>{n++;console.log('ok',name);};

(async()=>{
  // gate: whitespace-tolerant, still only '1'
  assert.equal(lib.liveEnabled({RELIABILITY_LIVE:'1'}),true);
  assert.equal(lib.liveEnabled({RELIABILITY_LIVE:' 1 '}),true);
  assert.equal(lib.liveEnabled({RELIABILITY_LIVE:'true'}),false);
  assert.equal(lib.liveEnabled({}),false);
  ok('liveEnabled trims env whitespace, only 1 activates');

  // blobStore: connectLambda(event) called before getStore
  const blobsPath=require.resolve('@netlify/blobs',{paths:[path.join(__dirname,'..')]});
  const calls=[];
  require.cache[blobsPath]={id:blobsPath,filename:blobsPath,loaded:true,exports:{
    connectLambda:event=>calls.push(['connectLambda',event]),
    getStore:opts=>{calls.push(['getStore',opts]);return{opts};},
  }};
  const fakeEvent={headers:{}};
  const store=lib.blobStore(fakeEvent);
  assert.deepEqual(calls[0],['connectLambda',fakeEvent]);
  assert.equal(calls[1][0],'getStore');
  assert.equal(store.opts.name,'cc-reliability');
  delete require.cache[blobsPath];
  ok('blobStore connectLambda(event) before getStore');

  // Dec 23 live 503: consistency:'strong' throws in prod (no
  // uncachedEdgeURL, Dec 5 lesson). Mock prod behavior; blobStore
  // must not request strong, and reads must succeed.
  require.cache[blobsPath]={id:blobsPath,filename:blobsPath,loaded:true,exports:{
    connectLambda:()=>{},
    getStore:opts=>{
      if(opts&&opts.consistency==='strong')
        throw new Error("Netlify Blobs has failed to perform a read using strong consistency because the environment has not been configured with a 'uncachedEdgeURL' property");
      return {opts,async get(){return null;},async setJSON(){}};
    },
  }};
  const prodStore=lib.blobStore(fakeEvent);
  assert.notEqual(prodStore.opts.consistency,'strong');
  const state=await lib.loadState(prodStore);
  assert.deepEqual(state,{ledger:{runs:[]},queue:{items:[]}});
  delete require.cache[blobsPath];
  ok('blobStore never requests strong consistency (prod 503 regression)');

  // API: gate open + working store -> enabled:true
  const secret='test-secret';
  const expiry=String(Math.floor(Date.now()/1000)+3600);
  const sig=crypto.createHmac('sha256',secret).update(expiry).digest('hex');
  const event={httpMethod:'GET',headers:{cookie:'lm_auth='+expiry+'.'+sig}};
  const mem={data:{},async get(k){return this.data[k]||null;},
    async setJSON(k,v){this.data[k]=v;}};
  let res=await api.handle(event,{env:{RELIABILITY_LIVE:'1',GATE_SECRET:secret},store:mem});
  assert.equal(res.statusCode,200);
  assert.equal(JSON.parse(res.body).enabled,true);
  ok('gate open + store ok -> enabled true');

  // API: gate open + store throws -> 503 store_error, NOT gate-closed
  const broken={async get(){throw new Error('blobs context missing');}};
  res=await api.handle(event,{env:{RELIABILITY_LIVE:'1',GATE_SECRET:secret},store:broken});
  const body=JSON.parse(res.body);
  assert.equal(res.statusCode,503);
  assert.equal(body.reason,'store_error');
  assert.equal(body.liveGate,true);
  ok('store failure surfaces as store_error, never not-activated');

  // API: gate closed stays honest live_gate_closed
  res=await api.handle(event,{env:{GATE_SECRET:secret},store:mem});
  assert.equal(JSON.parse(res.body).reason,'live_gate_closed');
  ok('gate closed still live_gate_closed');

  // Page: only live_gate_closed may say "not activated"
  const html=fs.readFileSync(path.join(__dirname,'..','reliability.html'),'utf8');
  assert.ok(html.includes("d.reason==='live_gate_closed'"));
  assert.ok(html.includes('status===401'));
  assert.ok(html.includes("credentials:'same-origin'"));
  ok('page distinguishes gate-closed / 401 / store error');

  console.log(n+'/'+n+' PASS');
})().catch(e=>{console.error(e);process.exit(1);});
