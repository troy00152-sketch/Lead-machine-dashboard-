// Round8: fresh Ya/Pauline numbers owned/free, Gemini exhausted fallback, Terry search.
process.env.CC_COUNTY_LEGAL_OFF='1'; delete process.env.GEMINI_API_KEY;
const assert=require('assert'),fs=require('fs'),crypto=require('crypto');
const gc=require('./netlify/functions/gemini-comps.js'),T=gc._test;
const PI=require('./assets/property-intelligence.js');
let n=0;const ok=(c,m)=>{assert(c,m);n++;};
const recent=new Date(Date.now()-60*864e5).toISOString().slice(0,10);
const sale=(a,amt,b,ba,sq)=>({address:a,amount:amt,date:recent,beds:b,baths:ba,sqft:sq,distance:.5});
(async()=>{
 const stores={};const storeFor=name=>{if(!stores[name])stores[name]=new Map();
  const m=stores[name];
  return{get:async k=>m.get(k)||null,setJSON:async(k,v)=>m.set(k,v),
   list:async(o)=>({blobs:[...m.keys()].filter(k=>!o||!o.prefix||k.startsWith(o.prefix)).map(key=>({key}))})};};
 T.setCacheStore(storeFor);
 const call=b=>gc.handler({httpMethod:'POST',body:JSON.stringify(b)}).then(x=>JSON.parse(x.body));

 // Gemini credit state detection
 ok(T.geminiCreditState([{httpStatus:429,error:'RESOURCE_EXHAUSTED: prepayment credits depleted'}])==='exhausted','credit exhausted detected');
 ok(T.geminiCreditState([{status:'ok'}])==='ok','credit ok');
 ok(T.geminiCreditState([{error:'timeout'}])==='unavailable','credit unavailable');

 // Pauline fresh Birmingham 35211: same-ZIP verified anchors pooled
 // from a prior house (Apasra) price her — no fed sales, no Gemini.
 let r=await call({subject:{address:'1763 Mims Ave SW, Birmingham, AL 35211',beds:3,baths:1,sqft:1100},
  sales:[sale('1700 Mims Ave SW, Birmingham, AL 35211',70000,3,1,1050),
         sale('1800 Mims Ave SW, Birmingham, AL 35211',76000,3,1,1150),
         sale('1900 Mims Ave SW, Birmingham, AL 35211',82000,3,1,1200)],repairs:30000});
 ok(r.arv===76000,'Apasra seed house p40 76000 got '+r.arv);
 r=await call({subject:{address:'1620 Tuscaloosa Ave SW, Birmingham, AL 35211'},sales:[],repairs:30000});
 ok(r.arv>0&&r.mao>0&&r.lao>0,'Pauline fresh numbers from same-ZIP market pool, got '+r.arv+'/'+r.mao+'/'+r.lao);
 ok(r.closeMatchThin&&r.doNotStamp,'Pauline labeled close-match not stamped');
 const paulineArv=r.arv;
 r=await call({subject:{address:'1620 Tuscaloosa Ave SW, Birmingham, AL 35211'},sales:[],repairs:30000});
 ok(r.arv===paulineArv,'Pauline repeat identical '+r.arv+' vs '+paulineArv);

 // Ya Chen fresh Indianapolis: no same-ZIP pool -> county appraised
 // close-match (legal lookup stubbed via cache store seed).
 storeFor('cc-legal-cache'); const legalStore=stores['cc-legal-cache'];
 for(const k of T.legalCacheKeys({address:'9434 Crystal River Dr, Indianapolis, IN 46240'}))
   legalStore.set(k,{found:true,legal:'CRYSTAL LAKE AT RIVER RIDGE SEC 4 LOT 142',apn:'49-02-16-105-075.000-800',
     county:'Marion County, IN',appraisedValue:300600,status:'FOUND'});
 r=await call({subject:{address:'9434 Crystal River Dr, Indianapolis, IN 46240'},sales:[],repairs:30000});
 ok(r.arv===300600&&r.mao>0&&r.lao>0,'Ya fresh county-appraised numbers 300600, got '+r.arv+'/'+r.mao+'/'+r.lao);
 ok(r.countyAppraised&&r.doNotStamp&&/county appraised/i.test(r.basis||''),'Ya labeled county appraised not stamped: '+r.basis);
 const yaArv=r.arv;
 r=await call({subject:{address:'9434 Crystal River Dr, Indianapolis, IN 46240'},sales:[],repairs:30000});
 ok(r.arv===yaArv,'Ya repeat identical');
 const gev=PI.evaluateGemini({status:'ok',arv:300600,arvLow:300600,arvHigh:300600,
   closeMatchThin:true,countyAppraised:true,doNotStamp:true,best3:[],anchorCount:0},{});
 ok(gev&&gev.range.est===300600,'PI prices county-appraised close-match, never withheld');

 // Market keys
 ok(T.anchorMarketKeys({address:'1620 Tuscaloosa Ave SW, Birmingham, AL 35211'}).includes('market:zip:35211'),'market zip key');
 ok(T.subjectMarketKeys({address:'9434 Crystal River Dr, Indianapolis, IN 46240'}).includes('market:city:indianapolis-in'),'market city key');

 // Terry search fast + partial: many enrollments, Terry recent.
 process.env.GATE_SECRET='test-secret';
 const convApi=require('./netlify/functions/cc-conversations-api.js');
 const mkStore=(seed)=>{const data=new Map(Object.entries(seed||{}).map(([k,v])=>[k,JSON.stringify(v)]));
   return{get:async(k,o)=>{const v=data.get(k);return v==null?null:(o&&o.type==='json'?JSON.parse(v):v);},
     set:async(k,v)=>data.set(k,String(v)),setJSON:async(k,v)=>data.set(k,JSON.stringify(v)),
     list:async()=>({blobs:[...data.keys()].map(key=>({key}))})};};
 const phone='13174766105',threads={};
 threads[phone]={phone,name:'',market:'indianapolis',preview:'hi',lastAt:Date.now(),unread:0};
 const enrollSeed={[phone]:{firstName:'Terry',lastName:'Jackson',address1:'2516 E 18th St',city:'Indianapolis',state:'IN'}};
 for(let i=0;i<300;i++){const p='1317555'+String(1000+i);threads[p]={phone:p,name:'',preview:'x',lastAt:Date.now()-i*1000,unread:0};
   enrollSeed[p]={firstName:'Seller'+i,lastName:'Test',address1:i+' Main St',city:'Indianapolis',state:'IN'};}
 const conv=mkStore({index:{updatedAt:Date.now(),threads}});
 const enroll=mkStore(enrollSeed);
 convApi._test.setStoreFactory(()=>conv);
 convApi._test.setEnrollStoreFactory(()=>enroll);
 const expiry=String(Math.floor(Date.now()/1000)+3600);
 const sig=crypto.createHmac('sha256','test-secret').update(expiry).digest('hex');
 const t0=Date.now();
 const res=await convApi.handler({httpMethod:'GET',headers:{cookie:'lm_auth='+expiry+'.'+sig},
   queryStringParameters:{action:'search',q:'Terry Jackson'},body:''});
 const body=JSON.parse(res.body);
 ok(body.threads&&body.threads.some(t=>t.key===phone&&/Terry Jackson/.test(t.name||'')),
   'Terry Jackson findable, got '+JSON.stringify(body.threads&&body.threads.map(t=>t.name)));
 ok(Date.now()-t0<8000,'Terry search fast '+(Date.now()-t0)+'ms');
 convApi._test.setStoreFactory(null);convApi._test.setEnrollStoreFactory(null);

 // wiring
 const idx=fs.readFileSync(__dirname+'/index.html','utf8'),convHtml=fs.readFileSync(__dirname+'/conversations.html','utf8');
 ok(/ccGeminiCompsCacheV18shared/.test(idx)&&/ccGeminiCompsCacheV18shared/.test(convHtml),'browser cache V18 orphans withheld');
 const gcSrc=fs.readFileSync(__dirname+'/netlify/functions/gemini-comps.js','utf8');
 ok(/geminiCreditState/.test(gcSrc)&&/county appraised value close-match/.test(gcSrc)&&/marketPoolGet/.test(gcSrc),'owned fallback wired');
 ok(!/buy.*credits|purchase.*credits/i.test(gcSrc),'no credit purchase in code');
 console.log('comps-round8-regression: '+n+'/'+n+' pass');
})().catch(e=>{console.error(e);process.exit(1);});
