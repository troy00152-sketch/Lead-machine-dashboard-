// Round7: Analyze=in-thread (Loviette/Terry, APN canonical), fresh Ya numbers, Terry search.
process.env.CC_COUNTY_LEGAL_OFF='1'; delete process.env.GEMINI_API_KEY;
const assert=require('assert'),fs=require('fs'),crypto=require('crypto');
const gc=require('./netlify/functions/gemini-comps.js'),T=gc._test;
const PI=require('./assets/property-intelligence.js');
let n=0;const ok=(c,m)=>{assert(c,m);n++;};
const recent=new Date(Date.now()-60*864e5).toISOString().slice(0,10);
const sale=(a,amt,b,ba,sq,x)=>Object.assign({address:a,amount:amt,date:recent,beds:b,baths:ba,sqft:sq,distance:.5},x||{});
(async()=>{
 const stores={};const storeFor=name=>{if(!stores[name])stores[name]=new Map();
  return{get:async k=>stores[name].get(k)||null,setJSON:async(k,v)=>stores[name].set(k,v)};};
 T.setCacheStore(storeFor);
 const call=b=>gc.handler({httpMethod:'POST',body:JSON.stringify(b)}).then(x=>JSON.parse(x.body));

 // Loviette in-thread $153k (stamped prior + widened anchors), then Analyze:
 // different address form, APN carried, no sales, conflicting subject specs.
 let r=await call({subject:{address:'108 N Dover St, Kinston, NC 28501',apn:'4525-92-4515'},
   sales:[sale('109 Hill St, Kinston, NC 28501',153000,3,1,1200),
          sale('104 E Highland Ave, Kinston, NC 28501',180000,3,1,1250),
          sale('106 W Daniels St, Kinston, NC 28501',210000,3,1,1300)],
   repairs:30000,systemArv:153000});
 ok(r.arv===180000,'Loviette in-thread p40 180000 got '+r.arv);
 r=await call({subject:{address:'108 North Dover Street, Kinston, North Carolina',apn:'4525 92 4515',beds:2,baths:2,sqft:700},
   sales:[],repairs:30000});
 ok(r.arv===180000&&r.mao>0&&r.lao>0,'Loviette Analyze=in-thread p40 even APN/no sales, got '+r.arv+'/'+r.mao+'/'+r.lao);
 const gevL=PI.evaluateGemini(r,{beds:2,baths:2,sqft:700});
 ok(gevL&&gevL.range.est===180000,'Loviette PI Analyze prices p40, got '+(gevL&&gevL.range.est));

 // Terry in-thread $140k, Analyze APN-only identity (address form variant).
 r=await call({subject:{address:'2516 E 18th St, Indianapolis, IN 46218',apn:'49-07-32-216-004.000-101'},
   sales:[sale('3137 Gale St, Indianapolis, IN',140000,3,1,1000),
          sale('3329 Downey Ave, Indianapolis, IN',155000,3,1,1050),
          sale('3706 Hillside Ave, Indianapolis, IN',165000,3,1,1100)],
   repairs:30000,systemArv:140000});
 ok(r.arv===155000,'Terry in-thread p40 155000 got '+r.arv);
 r=await call({subject:{address:'2516 East 18th Street, Indianapolis, Indiana',apn:'49-07-32-216-004.000-101',beds:4,baths:2,sqft:1800},
   sales:[],repairs:30000});
 ok(r.arv===155000&&r.mao>0,'Terry Analyze=in-thread p40 even APN, got '+r.arv);
 ok(T.compsCacheKeys({address:'x, y',apn:'49-07-32-216-004.000-101'}).some(k=>k.includes('apn-49-07-32-216-004-000-101')),'APN canonical key');
 ok(T.normApn('4525-92-4515')==='4525-92-4515','normApn');

 // Withheld poison cache never blocks headline (seed store directly).
 const subjW={address:'999 Poison Ln, Kinston, NC 28501'};
 for(const k of T.compsCacheKeys(subjW))
   stores['cc-comps-cache'].set(k,{status:'ok',deterministic:true,arv:null,mao:null,best3:[],thin:true});
 r=await call({subject:subjW,sales:[],repairs:30000,systemArv:90000,systemArvProvenance:'exact3'});
 ok(r.arv===90000,'withheld cache poison ignored, exact3 headline 90000 got '+r.arv);

 // Fresh Ya Chen: anchors only outside strict/widen tiers (48mo, sqft far)
 // -> ultra-widen labeled close-match numbers, repeat identical, not withheld.
 const old=new Date(Date.now()-48*30.44*864e5).toISOString().slice(0,10);
 const ya={address:'123 Ya Chen Way, Indianapolis, IN 46201',beds:3,baths:1,sqft:1000};
 const yaSales=[sale('200 A St, Indianapolis, IN',70000,3,1,2200,{date:old,distance:20}),
                sale('300 B St, Indianapolis, IN',75000,3,1,2300,{date:old,distance:21})];
 r=await call({subject:ya,sales:yaSales,repairs:30000});
 ok(r.arv>0&&r.arv!==70000&&r.mao>0&&r.closeMatchThin&&r.poolAdjusted,'Ya fresh widened adjusted numbers got '+r.arv); const yaArv=r.arv;
 ok(/widened/i.test(r.basis||''),'Ya widen labeled: '+r.basis);
 const rYa2=await call({subject:ya,sales:[],repairs:30000});
 ok(rYa2.arv===yaArv,'Ya repeat identical adjusted, got '+rYa2.arv+' vs '+yaArv);
 const gevY=PI.evaluateGemini({status:'ok',arv:70000,headlineArv:70000,best3:[],anchorCount:0},{beds:3,baths:1});
 ok(gevY&&gevY.range.est===70000,'PI headline no-anchor prices, never withheld');

 // PI shared in-thread cache headline for Analyze.
 const mem=new Map(),storage={getItem:k=>mem.get(k)||null,setItem:(k,v)=>mem.set(k,v),removeItem:k=>mem.delete(k)};
 mem.set(PI.sharedCacheKey('108 N Dover St, Kinston, NC 28501',30000),
   JSON.stringify({ts:Date.now(),d:{status:'ok',arv:153000,arvLow:153000,arvHigh:210000,best3:[],stampable:true,headlineProvenance:'exact3'}}));
 ok(PI.priorHeadline(storage,'108 North Dover Street, Kinston, NC 28501').arv===153000,'PI shared in-thread headline 153000');
 mem.set(PI.sharedCacheKey('1 Withheld St, Kinston, NC',30000),
   JSON.stringify({ts:Date.now(),d:{status:'ok',arv:null,best3:[]}}));
 ok(!PI.sharedHeadline(storage,'1 Withheld St, Kinston, NC'),'PI withheld shared entry never headline');

 // Terry search: index name blank, enrollment knows Terry Jackson.
 process.env.GATE_SECRET='test-secret';
 const convApi=require('./netlify/functions/cc-conversations-api.js');
 const mkStore=(seed)=>{const data=new Map(Object.entries(seed||{}).map(([k,v])=>[k,JSON.stringify(v)]));
   return{get:async(k,o)=>{const v=data.get(k);return v==null?null:(o&&o.type==='json'?JSON.parse(v):v);},
     set:async(k,v)=>data.set(k,String(v)),setJSON:async(k,v)=>data.set(k,JSON.stringify(v)),
     list:async()=>({blobs:[...data.keys()].map(key=>({key}))}),_data:data};};
 const phone='13174766105';
 const conv=mkStore({index:{updatedAt:Date.now(),threads:{[phone]:{phone,name:'',market:'indianapolis',preview:'hi',lastAt:Date.now(),unread:0}}},
   [phone]:{key:phone,phone,name:'',messages:[{body:'hello',at:Date.now(),dir:'in'}],unread:0}});
 const enroll=mkStore({[phone]:{firstName:'Terry',lastName:'Jackson',address1:'2516 E 18th St',city:'Indianapolis',state:'IN',apn:'49-07-32-216-004.000-101'}});
 convApi._test.setStoreFactory(()=>conv);
 convApi._test.setEnrollStoreFactory(()=>enroll);
 const expiry=String(Math.floor(Date.now()/1000)+3600);
 const sig=crypto.createHmac('sha256','test-secret').update(expiry).digest('hex');
 const res=await convApi.handler({httpMethod:'GET',headers:{cookie:'lm_auth='+expiry+'.'+sig},
   queryStringParameters:{action:'search',q:'Terry Jackson'},body:''});
 const body=JSON.parse(res.body);
 ok(body.threads&&body.threads.some(t=>t.key===phone&&/Terry Jackson/.test(t.name||'')),
   'Terry Jackson findable by name, got '+JSON.stringify(body.threads&&body.threads.map(t=>t.name)));
 ok(convApi._test.searchHayHit('Jackson, Terry — 2516 E 18th','Terry Jackson'),'search token order-proof');
 convApi._test.setStoreFactory(null);convApi._test.setEnrollStoreFactory(null);

 // wiring assertions
 const idx=fs.readFileSync(__dirname+'/index.html','utf8'),convHtml=fs.readFileSync(__dirname+'/conversations.html','utf8');
 ok(/ccGeminiCompsCacheV18shared/.test(idx)&&/ccGeminiCompsCacheV18shared/.test(convHtml),'browser cache V18 orphans withheld');
 ok(/withheld\/thin\/pool never caches/.test(idx)&&/withheld\/thin\/pool never caches/.test(convHtml),'withheld/thin/pool never caches both surfaces');
 ok(/apn: \(subjFacts && subjFacts\.apn\)/.test(convHtml),'in-thread sends APN');
 const piSrc=fs.readFileSync(__dirname+'/assets/property-intelligence.js','utf8');
 ok(/apn: p\.apn/.test(piSrc),'Analyze sends APN');
 console.log('comps-round7-regression: '+n+'/'+n+' pass');
})().catch(e=>{console.error(e);process.exit(1);});
