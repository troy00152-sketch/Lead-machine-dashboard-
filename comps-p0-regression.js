// P0 (research Dec17): headline exact3/Troy only, provenance priors,
// canonical identity ZIP/county/APN/facts/version, pool differentiation
// risk label, weighted p40 clamped, tier-stop, LLM never numeric.
process.env.CC_COUNTY_LEGAL_OFF='1'; delete process.env.GEMINI_API_KEY;
const assert=require('assert'),fs=require('fs');
const gc=require('./netlify/functions/gemini-comps.js'),T=gc._test;
const PI=require('./assets/property-intelligence.js');
let n=0;const ok=(c,m)=>{assert(c,m);n++;};
const recent=new Date(Date.now()-60*864e5).toISOString().slice(0,10);
const sale=(a,amt,o)=>Object.assign({address:a,amount:amt,date:recent,beds:3,baths:1,sqft:1100,distance:.4},o||{});
(async()=>{
 const stores={};const storeFor=name=>{if(!stores[name])stores[name]=new Map();const m=stores[name];
  return{get:async k=>m.get(k)||null,setJSON:async(k,v)=>m.set(k,v),
   list:async(o)=>({blobs:[...m.keys()].filter(k=>!o||!o.prefix||k.startsWith(o.prefix)).map(key=>({key}))})};};
 T.setCacheStore(storeFor);
 const call=b=>gc.handler({httpMethod:'POST',body:JSON.stringify(b)}).then(x=>JSON.parse(x.body));
 const subj={address:'100 Test St, Birmingham, AL 35211',beds:3,baths:1,sqft:1100};
 const sales=[sale('101 Test St, Birmingham, AL 35211',100000),
              sale('102 Test St, Birmingham, AL 35211',120000),
              sale('103 Test St, Birmingham, AL 35211',140000)];
 // weighted p40 clamped, shuffled determinism
 const d1=T.deterministicComps(subj,sales,null);
 const d2=T.deterministicComps(subj,sales.slice().reverse(),null);
 ok(d1.arv===120000&&d2.arv===120000,'p40 shuffled identical 120000 got '+d1.arv+'/'+d2.arv);
 ok(d1.tier===0&&d1.best3.every(a=>a.adjustedAmount>0),'T0 adjustedAmount every anchor');
 ok(T.weightedP40([{amount:50000},{amount:200000}],{})>=50000,'p40 clamped in-range');
 // tier-stop: T0 3 anchors lock, wider cheap anchor never reprices
 const wide=sales.concat([sale('999 Far St, Birmingham, AL 35211',60000,{distance:4})]);
 ok(T.deterministicComps(subj,wide,null).arv===120000,'tier-stop wider context only');
 // exact3 headline persists + stampable
 let r=await call({subject:subj,sales,repairs:30000});
 ok(r.arv===120000&&r.stampable===true&&r.headlineProvenance==='exact3'&&r.doNotStamp===false,'exact3 stampable '+JSON.stringify({arv:r.arv,stampable:r.stampable,prov:r.headlineProvenance}));
 ok(r.engineVersion===T.ENGINE_VERSION&&r.llmNumeric===false,'engine version + LLM never numeric');
 let hl=await T.headlineGet(null,subj);
 ok(hl&&hl.arv===120000&&hl.provenance==='exact3','exact3 headline persisted');
 // thin never headline/stamp
 const thinSubj={address:'200 Thin St, Birmingham, AL 35211',beds:3,baths:1,sqft:1100};
 r=await call({subject:thinSubj,sales:[sale('201 Thin St, Birmingham, AL 35211',90000)],repairs:30000});
 ok(r.arv>0&&r.stampable===false&&r.doNotStamp===true,'thin prices labeled, never stamps');
 ok(!(await T.headlineGet(null,thinSubj)),'thin never headline');
 // unprovenanced prior rejected (browser/contact/localStorage re-entry)
 const priorSubj={address:'300 Prior St, Birmingham, AL 35211',beds:3,baths:1,sqft:1100};
 r=await call({subject:priorSubj,sales:[],systemArv:114900,repairs:30000});
 ok(r.arv!==114900&&r.rejectedPriorArv===114900,'unprovenanced prior rejected, got arv '+r.arv);
 ok(T.establishedFor({arv:90000,source:'prior/deal-room/stamped ARV'},90000,null,priorSubj)===null,'thin/prior headline rejected');
 ok(T.establishedFor(null,90000,null,priorSubj,'pool')===null,'pool provenance rejected');
 ok(T.establishedFor(null,90000,null,priorSubj,'exact3').arv===90000,'exact3 provenance stands');
 ok(T.headlineTrusted({arv:90000,exact3:false,source:'deterministic verified comps'})===false,'non-exact headline untrusted');
 // canonical identity: Elizabeth ZIP separate, facts/version/county/APN in key
 const e18={address:'2819 Avenue F, Birmingham, AL 35218',beds:3,baths:1,sqft:1100};
 const e11={address:'2819 Avenue F, Birmingham, AL 35211',beds:3,baths:1,sqft:1100};
 ok(T.compsCacheKeys(e18)[0]!==T.compsCacheKeys(e11)[0],'Elizabeth 35218 vs 35211 separate identity');
 ok(/35218/.test(T.compsCacheKeys(e18)[0])&&/jefferson/.test(T.compsCacheKeys(e18)[0])&&
    T.compsCacheKeys(e18)[0].includes(T.ENGINE_VERSION)&&/3x1x1100/.test(T.compsCacheKeys(e18)[0]),
    'canonical key ZIP+county+facts+version: '+T.compsCacheKeys(e18)[0]);
 const e18b=Object.assign({},e18,{sqft:1500});
 ok(T.compsCacheKeys(e18)[0]!==T.compsCacheKeys(e18b)[0],'facts differentiate identity');
 ok(T.compsCacheKeys(Object.assign({},e18,{apn:'29 00 01 1 001 001.000'})).some(k=>/apn-29-00-01/.test(k)),'APN alias key');
 // pool differentiation input required else explicit risk
 const det={arv:114900,best3:[{address:'1725 Mims Ave SW, Birmingham, AL 35211',amount:114900,beds:3,baths:1,sqft:1100}]};
 const risk=T.adjustPoolRead({address:'2819 Avenue F, Birmingham, AL 35218'},JSON.parse(JSON.stringify(det)),null,null);
 ok(risk.identicalPoolRisk===true&&/IDENTICAL-POOL RISK/.test(risk.basis),'identical-pool risk explicit, not adjusted check');
 ok(risk.best3[0].adjustedAmount>0,'pool adjustedAmount displayed');
 const diff=T.adjustPoolRead({address:'2819 Avenue F, Birmingham, AL 35218'},JSON.parse(JSON.stringify(det)),62200,null);
 ok(diff.identicalPoolRisk===false&&diff.differentiationInput==='county appraised'&&diff.arv!==114900,'appraised differentiation input');
 // PI: adjustedAmount + provenance priors + ZIP identity
 const gev=PI.evaluateGemini({status:'ok',closeMatchThin:true,arv:80000,arvLow:70000,arvHigh:90000,
   best3:[{address:'1 A St',amount:100000,adjustedAmount:80000,beds:3,baths:1,sqft:1100}]},{beds:3,baths:1,sqft:1100});
 ok(gev.anchors[0].piPrice===80000,'PI adjustedAmount every surface');
 ok(PI.normAddr('2819 Avenue F, Birmingham, AL 35218')!==PI.normAddr('2819 Avenue F, Birmingham, AL 35211'),'PI ZIP identity');
 const fakeStore={_m:{},getItem(k){return this._m[k]||null;},setItem(k,v){this._m[k]=v;}};
 fakeStore.setItem(PI.sharedCacheKey('2819 Avenue F, Birmingham, AL 35218',30000),
   JSON.stringify({d:{status:'ok',arv:114900,thin:true,doNotStamp:true,best3:[]}}));
 ok(PI.sharedHeadline(fakeStore,'2819 Avenue F, Birmingham, AL 35218')===null,'PI browser thin cache never headline');
 // Brenda seed exact headline holds
 r=await call({subject:{address:'2224 W 44th St, Jacksonville, FL 32209',beds:2,baths:1,sqft:888},sales:[],systemArv:110000,repairs:30000});
 ok(r.arv===110900,'Brenda seed 110900 holds, got '+r.arv);
 // wiring: browser cache V18 all surfaces
 for(const f of ['index.html','conversations.html','assets/property-intelligence.js']){
   const src=fs.readFileSync(__dirname+'/'+f,'utf8');
   ok(/ccGeminiCompsCacheV18shared/.test(src),f+' browser cache V18');
 }
 console.log('comps-p0-regression: '+n+'/'+n+' pass');
})().catch(e=>{console.error(e);process.exit(1);});
