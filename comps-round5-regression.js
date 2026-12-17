// Round5: Brenda marketing $110k vs deterministic $110,900; QuickOffer
// $204,688 widened avg; fresh Donald withheld no numbers.
process.env.CC_COUNTY_LEGAL_OFF='1'; delete process.env.GEMINI_API_KEY;
const assert=require('assert'),fs=require('fs');
const gc=require('./netlify/functions/gemini-comps.js'),T=gc._test;
const PI=require('./assets/property-intelligence.js');
let n=0;const ok=(c,m)=>{assert(c,m);n++;};
const recent=new Date(Date.now()-60*864e5).toISOString().slice(0,10);
const old=new Date(Date.now()-700*864e5).toISOString().slice(0,10);
const sale=(a,amt,b,ba,sq,x)=>Object.assign({address:a,amount:amt,date:recent,beds:b,baths:ba,sqft:sq,distance:.5},x||{});
(async()=>{
 const stores={};const storeFor=name=>{if(!stores[name])stores[name]=new Map();
  return{get:async k=>stores[name].get(k)||null,setJSON:async(k,v)=>stores[name].set(k,v)};};
 T.setCacheStore(storeFor);
 const call=b=>gc.handler({httpMethod:'POST',body:JSON.stringify(b)}).then(x=>JSON.parse(x.body));
 const subj={address:'2224 W 44th St, Jacksonville, FL 32209',beds:2,baths:1,sqft:888};
 const exact=[sale('2245 W 43rd St, Jacksonville, FL 32209',110900,2,1,868),
  sale('3316 Marlo St, Jacksonville, FL 32209',125000,2,1,854),
  sale('1559 W 31st St, Jacksonville, FL 32209',113000,2,1,759)];
 let r=await call({subject:subj,sales:exact,repairs:30000});
 ok(r.arv===110900&&r.mao===56630&&r.lao===39641,'Brenda deterministic establishes 110900/56630/39641 got '+r.arv+'/'+r.mao+'/'+r.lao);
 // marketing rounded systemArv cannot replace persisted deterministic
 r=await call({subject:subj,sales:exact,repairs:30000,systemArv:110000});
 ok(r.arv===110900&&r.mao===56630&&r.lao===39641,'marketing 110k held, got '+r.arv+'/'+r.mao+'/'+r.lao);
 ok(T.establishedFor({arv:110900,exact3:true},110000,{arv:110000},subj).arv===110900,'establishedFor exact headline > unprovenanced marketing');
 ok(T.establishedFor({arv:80000},110900,null,{address:'1 X St, Birmingham, AL 35211'})===null,'unprovenanced prior rejected (P0)');
 // lower exact fresh cannot supersede
 const lower=[sale('1643 W 34th St, Jacksonville, FL 32209',110000,2,1,895),
  sale('2513 Spirea St, Jacksonville, FL 32209',125000,2,1,854),
  sale('2022 W 16th St, Jacksonville, FL 32209',113000,2,1,776)];
 const det=T.deterministicComps(subj,lower,110900);
 const locked=T.applyHeadlineLock(subj,Object.assign({},det),{arv:110900,exact3:true,anchors:exact});
 ok(locked.arv===113000&&locked.supersededHeadline,'P0 fresh exact3 documented supersede p40');
 // PI surfaces
 const mem=new Map(),storage={getItem:k=>mem.get(k)||null,setItem:(k,v)=>mem.set(k,v)};
 PI.saveReconciled(storage,subj.address,{range:{low:110900,est:110900,high:125000},confidence:'LOW',
  confidenceText:'det',source:'deterministic verified comps',stampable:true,headlineProvenance:'exact3',
  anchors:exact.map(x=>({address:x.address,piPrice:x.amount,date:x.date,beds:2,baths:1,sqft:x.sqft})),dropped:[]});
 const ev110={range:{low:110000,est:110000,high:125000},anchors:exact.map(x=>({piPrice:x.amount})),
  dropped:[],confidence:'LOW',confidenceText:'fresh',source:'deterministic verified comps',expansion:{tier:0}};
 ok(PI.applyCached(ev110,PI.loadReconciled(storage,subj.address)).range.est===110900,'PI Analyze guard holds 110900 over 110000');
 ok(PI.holdPrior(ev110,{arv:110900,range:{low:110900,high:125000},source:'guard'}).range.est===110900,'holdPrior rounded lower held');
 // QuickOffer index wiring
 const idx=fs.readFileSync(__dirname+'/index.html','utf8');
 ok(/compHeadlineArv/.test(idx)&&/starred average is screen-only context/.test(idx),'QuickOffer headline lock, avg context only');
 ok(/never send widened avg as prior/.test(idx)&&/systemArvProvenance/.test(idx),'Gemini systemArv headline+provenance only + sync back');
 ok(/ccGeminiCompsCacheV18shared/.test(idx),'index cache V18 orphans poisoned');
 const conv=fs.readFileSync(__dirname+'/conversations.html','utf8');
 ok(/ccGeminiCompsCacheV18shared/.test(conv),'conversations cache V18');
 // Fresh withheld: only old/sqft-off verified sales -> widened close-match numbers
 const freshSubj={address:'100 Fresh St, Birmingham, AL 35211',beds:3,baths:1,sqft:1000};
 const freshSales=[sale('101 Fresh St, Birmingham, AL 35211',70000,3,1,1450,{date:old}),
  sale('102 Fresh St, Birmingham, AL 35211',75000,3,1,600,{date:old}),
  sale('103 Fresh St, Birmingham, AL 35211',72000,3,1,1400,{date:old})];
 const fd=T.deterministicComps(freshSubj,freshSales,null);
 ok(fd.arv===72000&&fd.closeMatchThin /* P0 weighted p40 in-range, not lowest anchor */ && fd.stampable!==true&&fd.doNotStamp&&fd.anchorCount>=1,'fresh widened close-match numbers, got '+JSON.stringify(fd.arv));
 r=await call({subject:freshSubj,sales:freshSales,repairs:30000});
 ok(r.arv===72000&&r.doNotStamp&&r.stampable!==true&&r.mao===29400&&r.lao===Math.round(r.mao*0.7),'fresh handler widened adjusted numbers got '+r.arv+'/'+r.mao+'/'+r.lao);
 ok(r.subject&&/NOT FOUND|FOUND/.test(r.subject.legalStatus||r.subject.legal),'fresh legal honest status');
 const gev=PI.evaluateGemini({status:'ok',thin:true,closeMatchThin:true,doNotStamp:true,arv:70000,arvLow:70000,arvHigh:75000,
  best3:freshSales.map(x=>({address:x.address,amount:x.amount,date:x.date,beds:3,baths:1,sqft:x.sqft}))},{beds:3,baths:1,sqft:1000});
 ok(gev&&gev.range.est===70000&&gev.closeMatchThin,'PI Analyze close-match not withheld');
 // few houses holds: repeat Brenda + fresh identical
 const r2=await call({subject:subj,sales:exact,repairs:30000,systemArv:110000});
 ok(r2.arv===110900&&r2.mao===56630,'Brenda repeat hold');
 console.log('comps-round5-regression: '+n+'/'+n+' pass');
})().catch(e=>{console.error(e);process.exit(1);});
