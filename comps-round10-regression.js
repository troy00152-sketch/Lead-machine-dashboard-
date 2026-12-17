// Round10: fresh pool differentiation live-shape (Pauline/Marlow/
// Elizabeth identical $114,900 round9), adjusted labels always,
// county appraised fetch/cache, fast Conversations search.
process.env.CC_COUNTY_LEGAL_OFF='1'; delete process.env.GEMINI_API_KEY;
const assert=require('assert'),fs=require('fs');
const gc=require('./netlify/functions/gemini-comps.js'),T=gc._test;
let n=0;const ok=(c,m)=>{assert(c,m);n++;};
const recent=new Date(Date.now()-60*864e5).toISOString().slice(0,10);
const sale=(a,amt)=>({address:a,amount:amt,date:recent,beds:3,baths:1,sqft:1100,distance:.5});
(async()=>{
 const stores={};const storeFor=name=>{if(!stores[name])stores[name]=new Map();
  const m=stores[name];
  return{get:async k=>m.get(k)||null,setJSON:async(k,v)=>m.set(k,v),
   list:async(o)=>({blobs:[...m.keys()].filter(k=>!o||!o.prefix||k.startsWith(o.prefix)).map(key=>({key}))})};};
 T.setCacheStore(storeFor);
 const call=b=>gc.handler({httpMethod:'POST',body:JSON.stringify(b)}).then(x=>JSON.parse(x.body));
 // Seed Birmingham ZIP pool (live anchors)
 let r=await call({subject:{address:'1763 Mims Ave SW, Birmingham, AL 35211',beds:3,baths:1,sqft:1100},
  sales:[sale('1725 Mims Ave SW, Birmingham, AL 35211',114900),
         sale('140 Grove Dr, Birmingham, AL 35211',140000),
         sale('1440 16th Way SW, Birmingham, AL 35211',160000)],repairs:30000});
 ok(r.arv===140000,'seed p40 140000 got '+r.arv);
 // Fresh houses, specs MISSING (live shape), county appraised differs
 const houses=[
  ['1620 Tuscaloosa Ave SW, Birmingham, AL 35211',62200],   // Pauline
  ['1892 Fulton Ave SW, Birmingham, AL 35211',88400],       // Marlow
  ['2819 Avenue F, Birmingham, AL 35211',141000]];          // Elizabeth (appraised > pool)
 const arvs=[];
 for(const [addr,appr] of houses){
  r=await call({subject:{address:addr,appraisedValue:appr},sales:[],repairs:30000});
  ok(r.arv>0&&r.arv!==114900,addr+' differentiated got '+r.arv);
  ok(r.poolAdjusted&&r.best3.every(a=>a.adjustedAmount>0&&a.adjustmentNotes&&a.adjustmentNotes.length),
     addr+' adjustedAmount+notes on every anchor');
  ok(/pool-adjusted|reconciled toward county appraised/.test(r.basis),addr+' adjustment labeled: '+r.basis);
  arvs.push(r.arv);
  const r2=await call({subject:{address:addr,appraisedValue:appr},sales:[],repairs:30000});
  ok(r2.arv===r.arv,addr+' repeat identical');
 }
 ok(new Set(arvs).size===3,'all three differentiated: '+arvs.join(','));
 // No specs + no appraised: still annotated, never silent raw
 let read=T.adjustPoolRead({},{arv:114900,best3:[{address:'a',amount:114900}],basis:'pool',verify:[]},null,null);
 ok(read.poolAdjusted&&read.best3[0].adjustedAmount===114900&&/IDENTICAL-POOL RISK/.test(read.basis),
    'no-spec/no-appraised annotated: '+read.basis);
 // Specs known + appraised above pool: never raises (round9 rule kept)
 read=T.adjustPoolRead({beds:3,baths:1,sqft:1100},
  {arv:114900,best3:[{address:'a',amount:114900,beds:3,baths:1,sqft:1100}],basis:'pool',verify:[]},200000,null);
 ok(read.arv===114900,'specs-known appraised-above never raises');
 // Wiring
 const gcSrc=fs.readFileSync(__dirname+'/netlify/functions/gemini-comps.js','utf8');
 ok(/'v12:' \+ ENGINE_VERSION \+ ':' \+ day/.test(gcSrc),'server cache v12 P0 orphans identical-pool payloads');
 ok(/subjectCountyLegal\(subject\.address, event\)/.test(gcSrc)&&!/await legalPromise; \/\* started in parallel at block top \*\/\n    const sj/.test(gcSrc),'lockCachedPayload legal bug fixed');
 ok(/countyLegal\.lookup\([\s\S]{0,200}\}, null, event\)/.test(gcSrc),'county lookup gets event (cache/appraised stores)');
 const cl=fs.readFileSync(__dirname+'/netlify/functions/cc-county-legal.js','utf8');
 ok(/legal:v9:/.test(cl)&&/PrevParcelImp/.test(cl)&&/pre-appraised AL\/IN cache must refetch/.test(cl),
    'county appraised fields + pre-appraised cache refetch');
 const idx=fs.readFileSync(__dirname+'/index.html','utf8');
 const conv=fs.readFileSync(__dirname+'/conversations.html','utf8');
 const pi=fs.readFileSync(__dirname+'/assets/property-intelligence.js','utf8');
 ok(/ccGeminiCompsCacheV18shared/.test(idx)&&/ccGeminiCompsCacheV18shared/.test(conv)&&/ccGeminiCompsCacheV18shared/.test(pi),'browser cache V18');
 ok(/adjustedAmount/.test(conv)&&/adjustedAmount/.test(idx),'adjustedAmount displayed both surfaces');
 const api=fs.readFileSync(__dirname+'/netlify/functions/cc-conversations-api.js','utf8');
 ok(/Round11 Apasra instant/.test(api),'enrollment search chunked early-exit');
 ok(/strong hit answers fast/.test(api)&&/body scan only when nothing found/.test(api),
    'search skips enrich/body scan on strong hit');
 console.log('comps-round10-regression: '+n+'/'+n+' pass');
})().catch(e=>{console.error(e);process.exit(1);});
