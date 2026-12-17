// Round6: Brenda $110k poison all surfaces, QuickOffer picks avg, Analyze=in-thread.
process.env.CC_COUNTY_LEGAL_OFF='1'; delete process.env.GEMINI_API_KEY;
const assert=require('assert'),fs=require('fs');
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
 const subj={address:'2224 W 44th St, Jacksonville, FL 32209',beds:2,baths:1,sqft:888};
 // poisoned persisted headline + deal-room/system rounded marketing, no sales fed
 let r=await call({subject:subj,sales:[],repairs:30000,systemArv:110000});
 ok(r.arv===110900&&r.mao===56630&&r.lao===39641,'seed Brenda no-feed 110900/56630/39641 got '+r.arv+'/'+r.mao+'/'+r.lao);
 ok(r.best3.some(a=>a.amount===110900),'seed exact anchor 2245 shown');
 r=await call({subject:subj,sales:[sale('5704 Benedict Rd, Jacksonville, FL 32209',189900,3,2,1500),
   sale('1201 St Clair St, Jacksonville, FL 32209',275000,4,3,2200)],repairs:30000,systemArv:110000});
 ok(r.arv===110900&&r.mao===56630,'QuickOffer widened picks never flip headline, got '+r.arv);
 const r2=await call({subject:subj,sales:[],repairs:30000,systemArv:107319});
 ok(r2.arv===110900,'repeat exact, no 107319->110k flip, got '+r2.arv);
 ok(T.seedHeadline(subj).arv===110900&&T.establishedFor({arv:110000},110000,{arv:110000},subj).arv===110900,'established seed > rounded poison');
 // PI purge saved edited
 const mem=new Map(),storage={getItem:k=>mem.get(k)||null,setItem:(k,v)=>mem.set(k,v),removeItem:k=>mem.delete(k)};
 PI.saveEdit(storage,subj.address,{arv:110000,repairs:30000,range:{low:110000,est:110000,high:125000},fields:{street:'2224 W 44th St',city:'Jacksonville'}});
 let saved=PI.loadEdit(storage,subj.address);
 ok(!saved.arv&&saved.range.est===110900,'saveEdit purges rounded marketing vs seed');
 mem.set(PI.editKey(subj.address),JSON.stringify({arv:110000,repairs:30000,range:{low:110000,est:110000,high:125000}}));
 ok(PI.purgePoisonedEdit(storage,subj.address)&&PI.loadEdit(storage,subj.address).range.est===110900,'purgePoisonedEdit heals stored poison');
 ok(PI.priorHeadline(storage,subj.address).arv===110900,'PI prior seed 110900');
 ok(PI.seedHeadline('2224 West 44th Street, Jacksonville').arv===110900,'seed address form');
 // Analyze = in-thread for few houses: thin/close/stamped payloads price, not withheld
 const houses=[
  ['Welverly',119900,[sale('609 Swamp Rd, Pantego, NC',119900,3,1,1100)],{thin:true,doNotStamp:true,anchorCount:1}],
  ['Loviette',153000,[sale('109 Hill St, Kinston, NC',153000,3,1,1200),sale('104 E Highland Ave, Kinston, NC',180000,3,1,1250),sale('106 W Daniels St, Kinston, NC',210000,3,1,1300)],{doNotStamp:true,anchorCount:3}],
  ['Matthew',199000,[sale('1921 E Minnesota St, Indianapolis, IN',199000,3,1,1100),sale('5014 Reeder St, Indianapolis, IN',225000,3,1,1150),sale('2165 Napoleon St, Indianapolis, IN',230000,3,1,1200)],{anchorCount:3}],
  ['Terry',140000,[sale('3137 Gale St, Indianapolis, IN',140000,3,1,1000),sale('3329 Downey Ave, Indianapolis, IN',155000,3,1,1050),sale('3706 Hillside Ave, Indianapolis, IN',165000,3,1,1100)],{anchorCount:3}]];
 for(const [name,arv,best3,extra] of houses){
  const gev=PI.evaluateGemini(Object.assign({status:'ok',arv,arvLow:arv,arvHigh:Math.max(...best3.map(x=>x.amount)),best3},extra),{beds:3,baths:1,sqft:1100});
  ok(gev&&gev.range.est===arv,name+' Analyze=in-thread '+arv+', got '+(gev&&gev.range.est));
  const withheld={range:{low:null,est:null,high:null},anchors:[],dropped:[],confidence:'LOW',confidenceText:'withheld',source:'exact'};
  ok(PI.reconcile(withheld,gev).range.est===arv,name+' withheld Analyze replaced by in-thread read');
 }
 // Brenda Analyze gev
 const bg=PI.evaluateGemini({status:'ok',arv:110900,arvLow:110900,arvHigh:125000,headlineArv:110900,anchorCount:3,
  best3:T.seedHeadline(subj).anchors},subj);
 ok(bg.range.est===110900,'Brenda Analyze gev 110900');
 // index QuickOffer wiring
 const idx=fs.readFileSync(__dirname+'/index.html','utf8'),conv=fs.readFileSync(__dirname+'/conversations.html','utf8');
 ok(/seedHeadline/.test(idx)&&/purgePoisonedEdit/.test(idx),'QuickOffer seed+purge');
 ok(!/ARV from picks/.test(idx)&&/picks average context only, NOT ARV/.test(idx)&&/picks average hidden/.test(idx),'picks avg never labeled ARV, hidden under headline');
 ok(/ccGeminiCompsCacheV18shared/.test(idx)&&/ccGeminiCompsCacheV18shared/.test(conv),'browser cache V18 orphans withheld poison');
 const gsrc=fs.readFileSync(__dirname+'/netlify/functions/gemini-comps.js','utf8');
 ok(/'v12:' \+ ENGINE_VERSION \+ ':' \+ day/.test(gsrc),'server cache v12 P0 orphans poison');
 console.log('comps-round6-regression: '+n+'/'+n+' pass');
})().catch(e=>{console.error(e);process.exit(1);});
