// Round11: cached identical pool headline -> differentiated adjusted,
// Elizabeth Avenue F legal, Apasra search instant (old thread).
process.env.CC_COUNTY_LEGAL_OFF='1'; delete process.env.GEMINI_API_KEY;
const assert=require('assert'),fs=require('fs');
const gc=require('./netlify/functions/gemini-comps.js'),T=gc._test;
const county=require('./netlify/functions/cc-county-legal.js');
const convApi=require('./netlify/functions/cc-conversations-api.js');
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
 let r=await call({subject:{address:'1763 Mims Ave SW, Birmingham, AL 35211',beds:3,baths:1,sqft:1100},
  sales:[sale('1725 Mims Ave SW, Birmingham, AL 35211',114900),
         sale('140 Grove Dr, Birmingham, AL 35211',140000),
         sale('1440 16th Way SW, Birmingham, AL 35211',160000)],repairs:30000});
 ok(r.arv===140000,'seed pool p40 140000 got '+r.arv);
 // Live shape: identical pool headline persisted + sent back as systemArv
 const houses=[
  ['1620 Tuscaloosa Ave SW, Birmingham, AL 35211',62200],
  ['1892 Fulton Ave SW, Birmingham, AL 35211',88400],
  ['2819 Avenue F, Birmingham, AL 35218',141000]];
 const arvs=[];
 for(const [addr,appr] of houses){
  const subj={address:addr};
  for(const k of T.headlineKeys(subj))
   await storeFor('cc-comps-cache').setJSON(k,{arv:114900,exact3:false,widened:true,
     source:'widened close-match (36mo/sqft ±50%) — same-ZIP verified market pool',anchors:[]});
  r=await call({subject:{address:addr,appraisedValue:appr},sales:[],systemArv:114900,repairs:30000});
  ok(r.arv>0&&r.arv!==114900,addr+' pool headline invalidated, differentiated got '+r.arv);
  ok(r.poolAdjusted&&r.best3.length&&r.best3.every(a=>a.adjustedAmount>0&&a.adjustmentNotes&&a.adjustmentNotes.length),
     addr+' adjustedAmount+notes every anchor');
  ok(r.best3.some(a=>a.adjustedAmount!==a.amount),addr+' adjusted differs from raw');
  arvs.push(r.arv);
  const r2=await call({subject:{address:addr,appraisedValue:appr},sales:[],systemArv:114900,repairs:30000});
  ok(r2.arv===r.arv,addr+' repeat identical '+r2.arv+' vs '+r.arv);
  const hl=await T.headlineGet(null,subj);
  ok(!hl||Math.round(hl.arv)!==Math.round(r.arv)||hl.exact3,addr+' pool read not persisted as headline');
 }
 ok(new Set(arvs).size===3,'all three differentiated: '+arvs.join(','));
 // Exact headline stands
 ok(T.isPoolDerivedHeadline({arv:110900,exact3:true,source:'widened close-match'})===false,'exact3 never pool-derived');
 ok(T.establishedFor({arv:114900,source:'same-ZIP verified market pool'},114900,null,{address:'x'})===null,'pool headline+sys ignored');
 ok(T.establishedFor({arv:140000,exact3:true,source:'exact'},null,null,{address:'x'}).arv===140000,'exact headline stands');
 // Elizabeth legal: Avenue-letter GIS forms. LIVE shape Dec 17:
 // Street_Name='AVENUE F', ZIP numeric 35218 — quoted ZIP='35218'
 // is a GIS 400, core 'F%' matches only 2819 FAIRFAX AVE Bessemer.
 const wheres=county.PROVIDERS.jefferson.where(county.parseStreet('2819 Avenue F'),{zip:'35218'});
 ok(wheres.every(w=>!/ZIP='\d+'/.test(w))&&wheres.some(w=>/ZIP=35218/.test(w))&&/AVENUE F/.test(wheres[0]),
   'jefferson Avenue F wheres numeric ZIP: '+wheres.join(' | '));
 county.setLegalStore(()=>({get:async()=>null,setJSON:async()=>{}}));
 const witt={Bldg_Number:2819,Street_Name:'AVENUE F',Street_Type:'',ZIP:35218,ADDR_APR:'2819 AVENUE F',
   Property_City:'Birmingham',Legal_Desc:'LOT 5 BLK 28-F 8TH ADD TO ENSLEY LAND COMPANY',
   ParcelNo:'30 00 01 1 032 005.000',OWNERNAME:'WITT ELIZABETH',PrevParcelTotal:61000};
 const fairfax={Bldg_Number:2819,Street_Name:'FAIRFAX',Street_Type:'AVE',ZIP:35020,
   ADDR_APR:'2819 FAIRFAX AVE',Property_City:'Bessemer',Legal_Desc:'LOT 13 BL 55 BESS',ParcelNo:'38 00 02 3 037 015.000'};
 const fetchFn=async(url)=>{
  const where=decodeURIComponent((url.split('where=')[1]||'').split('&')[0]);
  if(/ZIP='\d+'/.test(where))return{ok:true,json:async()=>({error:{code:400,message:'Unable to complete operation.'}})};
  let feats=/AVENUE F/.test(where)?[witt]:[fairfax];
  if(/ZIP=(\d+)/.test(where)){const z=+RegExp.$1;feats=feats.filter(a=>a.ZIP===z);}
  return{ok:true,json:async()=>({features:feats.map(a=>({attributes:a}))})};};
 const legal=await county.lookup({street:'2819 Avenue F',city:'Birmingham',state:'AL',zip:'35218'},fetchFn,null);
 ok(legal.found&&legal.legal==='LOT 5 BLK 28-F 8TH ADD TO ENSLEY LAND COMPANY'&&legal.apn==='30 00 01 1 032 005.000',
   'Elizabeth legal found via Avenue F form: '+JSON.stringify(legal));
 const legalStaleZip=await county.lookup({street:'2819 Avenue F',city:'Birmingham',state:'AL',zip:'35211'},fetchFn,null);
 ok(legalStaleZip.found&&legalStaleZip.zipMismatch&&legalStaleZip.zipMismatch.countyZip==='35218',
   'Elizabeth stale lead ZIP 35211 unique exact parcel, mismatch disclosed');
 // Apasra search: old enrollment among 2000, continuous parallel scan
 const enroll=new Map();
 for(let i=0;i<2000;i++)enroll.set('205555'+String(1000+i),{name:'Seller '+i,address1:i+' Main St',city:'Birmingham',state:'AL'});
 enroll.set('2055559999',{name:'Apasra Hayes',address1:'1763 Mims Ave SW',city:'Birmingham',state:'AL'});
 convApi._test.setEnrollStoreFactory(()=>({
   list:async()=>({blobs:[...enroll.keys()].map(key=>({key}))}),
   get:async k=>enroll.get(k)||null}));
 const t0=Date.now();
 const hits=await convApi._test.searchEnrollmentsByName(null,'Apasra',{});
 ok(hits.length===1&&/Apasra/.test(hits[0].name),'Apasra found among 2000: '+JSON.stringify(hits));
 ok(Date.now()-t0<5000,'Apasra search fast '+(Date.now()-t0)+'ms');
 // Wiring / cache orphans
 const gcSrc=fs.readFileSync(__dirname+'/netlify/functions/gemini-comps.js','utf8');
 ok(/'v12:' \+ ENGINE_VERSION \+ ':' \+ day/.test(gcSrc)&&/P0 headline persistence ONLY/.test(gcSrc),'server cache v12 P0 + pool headline not persisted');
 const idx=fs.readFileSync(__dirname+'/index.html','utf8');
 const conv=fs.readFileSync(__dirname+'/conversations.html','utf8');
 const pi=fs.readFileSync(__dirname+'/assets/property-intelligence.js','utf8');
 ok(/ccGeminiCompsCacheV18shared/.test(idx)&&/ccGeminiCompsCacheV18shared/.test(conv)&&/ccGeminiCompsCacheV18shared/.test(pi),'browser cache V18');
 ok(/adjustedAmount != null \? ' <span/.test(idx)&&/adjustedAmount != null \? ' <span/.test(conv),'adj label always displayed both surfaces');
 const api=fs.readFileSync(__dirname+'/netlify/functions/cc-conversations-api.js','utf8');
 ok(/Round11 Apasra instant/.test(api),'continuous parallel enrollment search');
 console.log('comps-round11-regression: '+n+'/'+n+' pass');
})().catch(e=>{console.error(e);process.exit(1);});
