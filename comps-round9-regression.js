// Round9: restored panel headline, all-surface search, pool
// differentiation (sqft/bed/bath + county appraised), wording.
process.env.CC_COUNTY_LEGAL_OFF='1'; delete process.env.GEMINI_API_KEY;
const assert=require('assert'),fs=require('fs');
const gc=require('./netlify/functions/gemini-comps.js'),T=gc._test;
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

 // Pool adjustment units
 let adj=T.adjustPoolAnchor({beds:4,baths:2,sqft:1600},{amount:100000,beds:3,baths:1,sqft:1000});
 ok(adj.amount>100000&&adj.notes.length===3,'bigger subject adjusts up: '+adj.amount+' '+adj.notes);
 adj=T.adjustPoolAnchor({beds:2,baths:1,sqft:700},{amount:100000,beds:3,baths:1,sqft:1400});
 ok(adj.amount<100000,'smaller subject adjusts down: '+adj.amount);
 let read=T.adjustPoolRead({beds:3,baths:1,sqft:1100},
   {arv:114900,arvLow:114900,arvHigh:125000,best3:[{address:'a',amount:114900,beds:3,baths:1,sqft:1100,why:'x'}],basis:'pool',verify:[]},62200);
 ok(read.arv===Math.round(Math.sqrt(114900*62200))&&read.poolAdjusted,'appraised reconciliation differentiates: '+read.arv);
 ok(/reconciled toward county appraised/.test(read.basis),'adjustment labeled: '+read.basis);
 read=T.adjustPoolRead({beds:3,baths:1,sqft:1100},
   {arv:114900,best3:[{address:'a',amount:114900,beds:3,baths:1,sqft:1100}],basis:'pool',verify:[]},200000);
 ok(read.arv===114900,'appraised above pool never raises ARV');

 // Live shape: seed Birmingham pool, fresh houses must NOT all price
 // at the identical lowest anchor.
 let r=await call({subject:{address:'1763 Mims Ave SW, Birmingham, AL 35211',beds:3,baths:1,sqft:1100},
  sales:[sale('1700 Mims Ave SW, Birmingham, AL 35211',114900,3,1,1100),
         sale('1800 Mims Ave SW, Birmingham, AL 35211',125000,3,1,1150),
         sale('1900 Mims Ave SW, Birmingham, AL 35211',140000,3,1,1200)],repairs:30000});
 ok(r.arv===125000,'seed house p40 125000 got '+r.arv);
 // Fresh bigger house, specs known -> adjusted, not 114900
 r=await call({subject:{address:'1892 Fulton Ave SW, Birmingham, AL 35211',beds:4,baths:2,sqft:1700},sales:[],repairs:30000});
 ok(r.arv>0&&r.arv!==114900,'fresh bigger house differentiated, got '+r.arv);
 const bigArv=r.arv;
 r=await call({subject:{address:'1892 Fulton Ave SW, Birmingham, AL 35211',beds:4,baths:2,sqft:1700},sales:[],repairs:30000});
 ok(r.arv===bigArv,'fresh bigger repeat identical');
 // Fresh smaller house -> different again
 r=await call({subject:{address:'1620 Tuscaloosa Ave SW, Birmingham, AL 35211',beds:2,baths:1,sqft:750},sales:[],repairs:30000});
 ok(r.arv>0&&r.arv!==114900&&r.arv!==bigArv,'fresh smaller house differentiated, got '+r.arv);
 ok(r.closeMatchThin&&r.doNotStamp,'pool read labeled close-match not stamped');

 // Wiring: restored headline, wording, all-surface search, cache V18
 const pi=fs.readFileSync(__dirname+'/assets/property-intelligence.js','utf8');
 ok(/Round9 restored-withheld/.test(pi)&&/priorHeadline\(s, addr\)/.test(pi),'restored panel prices off headline');
 ok(/if \(!_arv\) return;/.test(pi),'no headline = no withheld restored panel');
 ok(/NOT withheld/.test(pi)&&/ev\.range && ev\.range\.est > 0/.test(pi),'sold-comps wording agrees with numbers');
 const idx=fs.readFileSync(__dirname+'/index.html','utf8');
 const conv=fs.readFileSync(__dirname+'/conversations.html','utf8');
 const contacts=fs.readFileSync(__dirname+'/contacts.html','utf8');
 const pipe=fs.readFileSync(__dirname+'/pipeline.html','utf8');
 ok(/ccGeminiCompsCacheV18shared/.test(idx)&&/ccGeminiCompsCacheV18shared/.test(conv)&&/ccGeminiCompsCacheV18shared/.test(pi),'browser cache V18');
 ok(/Round9 all-surface search/.test(idx)&&/action=search&q=/.test(idx),'dashboard unified search wired');
 ok(/ctUnifiedSearch/.test(contacts)&&/action=search&q=/.test(contacts),'contacts unified search wired');
 ok(/pipeUnifiedSearch/.test(pipe)&&/action=search&q=/.test(pipe),'pipeline unified search wired');
 const gcSrc=fs.readFileSync(__dirname+'/netlify/functions/gemini-comps.js','utf8');
 ok(/adjustPoolRead\(subject, owned, \(cl && cl\.appraisedValue\)/.test(gcSrc),'pool adjustment wired both scopes');
 console.log('comps-round9-regression: '+n+'/'+n+' pass');
})().catch(e=>{console.error(e);process.exit(1);});
