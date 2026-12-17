const PI=require('./assets/property-intelligence.js');let p=0,f=0;const t=(n,c)=>{c?p++:(f++,console.log('FAIL',n))};
t('tier70',PI.math(110000,30000).mao===56000);t('lao',PI.math(110000,30000).lao===39200);
t('tier80',PI.tier(150000)===.8);t('815',PI.tier(250000)===.815);t('829',PI.tier(350000)===.829);t('849',PI.tier(500000)===.849);
t('legal-notfound',PI.legal({}).text==='NOT FOUND');t('legal-exact',PI.legal({legalDescription:'LOT 4 BLK 3'}).text==='LOT 4 BLK 3');
t('no-negative',PI.math(20000,30000).mao===null);
t('brenda-math',PI.math(103000,30000).mao===51100&&PI.math(103000,30000).lao===35770);

// BRENDA BUG: 2224 2bd/1ba 888sf, engine fallback best $189k/$275k, indication $204,688
const brendaBad={property:{beds:2,baths:1,sqft:888},comps:{indication:204688,confidence:'LOW',
  appraiserFallback:{fallback:true},
  best:[{address:'A St',amount:189000,date:'2026-11-01',beds:3,baths:2,sqft:1400,distance:.5,fallbackPick:true},
        {address:'B St',amount:275000,date:'2026-11-01',beds:4,baths:2,sqft:1900,distance:.6,fallbackPick:true},
        {address:'C St',amount:150000,date:'2026-11-01',beds:3,baths:1,sqft:1200,distance:.4,fallbackPick:true}]}};
let ev=PI.evaluate(brendaBad);
t('brenda-bad-arv-withheld',ev.range.est===null&&ev.range.est!==204688);
t('brenda-bad-no-anchors',ev.anchors.length===0&&ev.dropped.length===3);
t('brenda-bad-low',ev.confidence==='LOW');

// Same bad prices even if mislabeled exact: sqft/outlier screens kill them
const brendaMislabeled={property:{beds:2,baths:1,sqft:888},comps:{indication:204688,confidence:'HIGH',best:[
  {address:'A St',amount:189000,date:'2026-11-01',beds:2,baths:1,sqft:1400,distance:.5},
  {address:'B St',amount:275000,date:'2026-11-01',beds:2,baths:1,sqft:1900,distance:.6},
  {address:'C St',amount:103000,date:'2026-11-01',beds:2,baths:1,sqft:900,distance:.4}]}};
ev=PI.evaluate(brendaMislabeled);
t('brenda-mislabeled-thin-exact-never-204k',ev.range.est===103000&&ev.anchors.length===1&&ev.confidence==='LOW'&&ev.expansion.thin);

// BRENDA GOOD exact anchors 103/107/114 (CC $103k, marketing $110k)
const brendaGood={property:{beds:2,baths:1,sqft:888},comps:{indication:103000,confidence:'LOW',best:[
  {address:'2022 W 16th St',amount:103000,date:'2026-10-01',beds:2,baths:1,sqft:900,distance:.5},
  {address:'1536 W 3rd St',amount:107000,date:'2026-10-01',beds:2,baths:1,sqft:850,distance:.7},
  {address:'821 W 30th St',amount:114000,date:'2026-10-01',beds:2,baths:1,sqft:950,distance:.9}]}};
ev=PI.evaluate(brendaGood);
t('brenda-good-arv103',ev.range.est===103000&&ev.range.low===103000&&ev.range.high===114000);
t('brenda-good-mao',PI.math(ev.range.est,30000).mao===51100);

// Outlier exact comp dropped, never anchors; distressed dropped
const outlier={property:{beds:3,baths:1,sqft:1100},comps:{indication:200000,confidence:'HIGH',best:[
  {address:'X',amount:100000,date:'2026-11-01',beds:3,baths:1,sqft:1100,distance:.3},
  {address:'Y',amount:105000,date:'2026-11-01',beds:3,baths:1,sqft:1150,distance:.4},
  {address:'Z',amount:110000,date:'2026-11-01',beds:3,baths:1,sqft:1080,distance:.5},
  {address:'BIG',amount:275000,date:'2026-11-01',beds:3,baths:1,sqft:1120,distance:.2},
  {address:'DIST',amount:40000,date:'2026-11-01',beds:3,baths:1,sqft:1100,distance:.2,distressedReason:'distressed'}]}};
ev=PI.evaluate(outlier);
t('outlier-dropped',ev.anchors.every(a=>a.amount<=110000)&&ev.dropped.some(d=>d.address==='BIG'));
t('distressed-dropped',ev.dropped.some(d=>d.address==='DIST'));
t('indication-outside-range-ignored',ev.range.est===100000); // conservative low, not 200k indication

// INDY exact set works
const indy={property:{beds:3,baths:1,sqft:1200},comps:{indication:150000,confidence:'MEDIUM',best:[
  {address:'1622 S State Ave comp1',amount:145000,date:'2026-11-01',beds:3,baths:1,sqft:1180,distance:.4},
  {address:'comp2',amount:150000,date:'2026-11-01',beds:3,baths:1,sqft:1250,distance:.6},
  {address:'comp3',amount:155000,date:'2026-11-01',beds:3,baths:1,sqft:1210,distance:.8}]}};
ev=PI.evaluate(indy);
t('indy-arv',ev.range.est===150000&&ev.confidence==='MEDIUM');
t('indy-mao80',PI.math(150000,30000).mao===96000&&PI.math(150000,30000).lao===67200);

// Gemini deterministic: thin never stamps; good anchors conservative low, LOW
t('gemini-thin-null',PI.evaluateGemini({status:'ok',thin:true,doNotStamp:true,arv:110000,anchorCount:1,best3:[]},{beds:2,baths:1,sqft:888})===null);
let gev=PI.evaluateGemini({status:'ok',arv:103000,arvLow:103000,arvHigh:114000,anchorCount:3,best3:[
  {address:'2022 W 16th St',amount:103000,date:'2026-10-01',beds:2,baths:1,sqft:900},
  {address:'1536 W 3rd St',amount:107000,date:'2026-10-01',beds:2,baths:1,sqft:850},
  {address:'821 W 30th St',amount:114000,date:'2026-10-01',beds:2,baths:1,sqft:950}]},{beds:2,baths:1,sqft:888});
t('gemini-brenda103-low',gev&&gev.range.est===103000&&gev.confidence==='LOW');

// Persistence: edits survive reload (storage round-trip, per-address)
const mem={};const storage={getItem:k=>mem[k]??null,setItem:(k,v)=>{mem[k]=v}};
PI.saveEdit(storage,'100 Main St, Jacksonville, FL 32209',{arv:110000,repairs:23000,range:{low:103000,est:103000,high:114000},fields:{street:'2224 W 44th St'}});
let loaded=PI.loadEdit(storage,'100 main st jacksonville fl 32209');
t('persist-arv-repairs',loaded&&loaded.arv===110000&&loaded.repairs===23000);
t('persist-other-addr-null',PI.loadEdit(storage,'1622 S State Ave, Indianapolis, IN')===null);
t('persist-math-after-reload',PI.math(loaded.arv,loaded.repairs).mao===60900);


// WIDENED EXACT — Indy: fallback replaced best, exact candidates buried.
// Exact 3/1 at 3-4mi / sqft +25% must price, labeled WIDENED, MEDIUM.
const indyWidened={property:{beds:3,baths:1,sqft:1200},comps:{indication:999999,appraiserFallback:{fallback:true},confidence:'LOW',
  best:[{address:'FB1',amount:250000,date:'2026-11-01',beds:4,baths:2,sqft:2000,distance:1,fallbackPick:true}],
  candidates:[
   {address:'Indy exact A',amount:140000,date:'2026-10-01',beds:3,baths:1,sqft:1500,distance:3.2},
   {address:'Indy exact B',amount:145000,date:'2026-09-01',beds:3,baths:1,sqft:1450,distance:3.8},
   {address:'Indy exact C',amount:150000,date:'2026-08-01',beds:3,baths:1,sqft:1400,distance:4.5},
   {address:'Indy distressed',amount:60000,date:'2026-10-01',beds:3,baths:1,sqft:1250,distance:2.5,distressedReason:'foreclosure'}],
  allSales:[{address:'Indy exact A',amount:140000,date:'2026-10-01',beds:3,baths:1,sqft:1500,distance:3.2,disposition:'exact'}]}};
ev=PI.evaluate(indyWidened);
t('indy-widened-prices',ev.range.est===140000&&ev.anchors.length===3);
t('indy-widened-labeled',ev.expansion.tier===1&&/WIDENED/.test(ev.confidenceText)&&/WIDENED/.test(ev.anchors[0].piWhy));
t('indy-widened-medium',ev.confidence==='MEDIUM');
t('indy-distressed-out',!ev.anchors.some(a=>a.address==='Indy distressed')&&ev.dropped.some(d=>d.address==='Indy distressed'));
t('indy-fallback-nonexact-out',!ev.anchors.some(a=>a.address==='FB1'));
t('indy-dedupe-pool',ev.anchors.filter(a=>a.address==='Indy exact A').length===1);

// Carolina thin: only 2 exact even widened (7mi) -> prices LOW thin, never blank
const carolinaThin={property:{beds:3,baths:2,sqft:1600},comps:{indication:null,confidence:'LOW',best:[],candidates:[
  {address:'NC exact A',amount:180000,date:'2026-07-01',beds:3,baths:2,sqft:1900,distance:7},
  {address:'NC exact B',amount:190000,date:'2026-06-01',beds:3,baths:2,sqft:2000,distance:8},
  {address:'NC nonexact',amount:300000,date:'2026-10-01',beds:4,baths:3,sqft:2400,distance:1}]}};
ev=PI.evaluate(carolinaThin);
t('carolina-thin-widened-prices',ev.range.est===180000&&ev.anchors.length===2&&ev.confidence==='LOW'&&ev.expansion.thin&&ev.expansion.tier===2);
t('carolina-mao-from-thin',PI.math(ev.range.est,30000).mao===120000);

// No exact at widest -> honest blank; distressed-only exact never prices
const noExact={property:{beds:3,baths:1,sqft:1200},comps:{best:[
  {address:'D1',amount:50000,date:'2026-10-01',beds:3,baths:1,sqft:1200,distance:1,distressedReason:'auction'},
  {address:'N1',amount:200000,date:'2026-10-01',beds:4,baths:2,sqft:1800,distance:1}]}};
ev=PI.evaluate(noExact);
t('no-exact-honest-blank',ev.range.est===null&&ev.anchors.length===0);

// Normal tier preferred over widened when 3 normal exist
const normalFirst={property:{beds:3,baths:1,sqft:1200},comps:{indication:150000,best:[
  {address:'Near A',amount:145000,date:'2026-11-01',beds:3,baths:1,sqft:1180,distance:.4},
  {address:'Near B',amount:150000,date:'2026-11-01',beds:3,baths:1,sqft:1250,distance:.6},
  {address:'Near C',amount:155000,date:'2026-11-01',beds:3,baths:1,sqft:1210,distance:.8}],
  candidates:[{address:'Far exact',amount:90000,date:'2026-11-01',beds:3,baths:1,sqft:1200,distance:9}]}};
ev=PI.evaluate(normalFirst);
t('normal-tier-first',ev.expansion.tier===0&&ev.range.est===150000&&!ev.anchors.some(a=>a.address==='Far exact'));

// Trace route: PropertyReach Core 60K only, no other vendor named
const fs=require('fs');
const piSrc=fs.readFileSync(__dirname+'/assets/property-intelligence.js','utf8');
const phSrc=fs.readFileSync(__dirname+'/netlify/functions/cc-owner-phones.js','utf8');
t('trace-route-core60k-only',/PropertyReach Core 60K free trace only/.test(PI.TRACE_ROUTE));
t('no-other-skip-vendors',!/batchleads|tracerfy|skip.?genie|propstream|\bTLO\b/i.test(piSrc+phSrc));

// WIDENED REGRESSION (live Dec 15): Brenda widened-thin $128,184 must NOT
// override Gemini deterministic $103k. Closest full exact > deterministic
// > widened/thin; widen only if no ARV; conservative lowest, flagged.
const brendaWidenedThin={property:{beds:2,baths:1,sqft:888},comps:{indication:204688,confidence:'LOW',best:[],candidates:[
  {address:'Far exact',amount:128184,date:'2026-09-16',beds:2,baths:1,sqft:1250,distance:7}]}};
let evW=PI.evaluate(brendaWidenedThin);
t('brenda-widened-thin-alone-128184',evW.range.est===128184&&evW.expansion.tier>0&&evW.expansion.thin);
let gev103=PI.evaluateGemini({status:'ok',stampable:true,headlineProvenance:'exact3',arv:103000,arvLow:103000,arvHigh:114000,anchorCount:3,best3:[
  {address:'2022 W 16th St',amount:103000,date:'2026-10-01',beds:2,baths:1,sqft:900},
  {address:'1536 W 3rd St',amount:107000,date:'2026-10-01',beds:2,baths:1,sqft:850},
  {address:'821 W 30th St',amount:114000,date:'2026-10-01',beds:2,baths:1,sqft:950}]},{beds:2,baths:1,sqft:888});
let rec=PI.reconcile(evW,gev103);
t('brenda-reconcile-103k-not-128184',rec.range.est===103000&&rec.range.est!==128184);
t('brenda-reconcile-mao-lao',PI.math(rec.range.est,30000).mao===51100&&PI.math(rec.range.est,30000).lao===35770);
t('brenda-reconcile-superseded-noted',/superseded widened\/thin exact read \$128,184/.test(rec.confidenceText));
// Closest tier full exact wins outright over deterministic
rec=PI.reconcile(PI.evaluate(normalFirst),gev103);
t('closest-tier-full-exact-wins',rec.range.est===150000&&rec.expansion.tier===0);
// No exact ARV -> deterministic prices (widen only if no ARV, either source)
rec=PI.reconcile(PI.evaluate(noExact),PI.evaluateGemini({status:'ok',arv:103000,anchorCount:3,best3:[
  {address:'2022 W 16th St',amount:103000,date:'2026-10-01',beds:2,baths:1,sqft:900},
  {address:'1536 W 3rd St',amount:107000,date:'2026-10-01',beds:2,baths:1,sqft:850},
  {address:'821 W 30th St',amount:114000,date:'2026-10-01',beds:2,baths:1,sqft:950}]},{beds:2,baths:1,sqft:888}));
t('no-arv-deterministic-prices',rec.range.est===103000);
// Carolina: widened $198k vs deterministic $200k -> conservative lowest kept, FLAGged
const carolina198={property:{beds:3,baths:2,sqft:1600},comps:{best:[],candidates:[
  {address:'NC exact A',amount:198000,date:'2026-07-01',beds:3,baths:2,sqft:2000,distance:7},
  {address:'NC exact B',amount:205000,date:'2026-06-01',beds:3,baths:2,sqft:2100,distance:8}]}};
let gev200=PI.evaluateGemini({status:'ok',arv:200000,anchorCount:3,best3:[
  {address:'NC det A',amount:200000,date:'2026-10-01',beds:3,baths:2,sqft:1650},
  {address:'NC det B',amount:205000,date:'2026-09-01',beds:3,baths:2,sqft:1700},
  {address:'NC det C',amount:210000,date:'2026-08-01',beds:3,baths:2,sqft:1550}]},{beds:3,baths:2,sqft:1600});
rec=PI.reconcile(PI.evaluate(carolina198),gev200);
t('carolina-198-conservative-kept',rec.range.est===198000&&rec.deterministicEst===200000);
t('carolina-198-flagged-vs-200',/FLAG deterministic read \$200,000 vs widened conservative \$198,000/.test(rec.confidenceText));
// Indy widened $145k ok: no deterministic -> widened stands; higher deterministic -> 145 kept flagged
const indy145={property:{beds:3,baths:1,sqft:1200},comps:{best:[],candidates:[
  {address:'Indy exact A',amount:145000,date:'2026-10-01',beds:3,baths:1,sqft:1500,distance:3.2},
  {address:'Indy exact B',amount:150000,date:'2026-09-01',beds:3,baths:1,sqft:1450,distance:3.8},
  {address:'Indy exact C',amount:155000,date:'2026-08-01',beds:3,baths:1,sqft:1400,distance:4.5}]}};
t('indy-widened-145-stands-no-det',PI.reconcile(PI.evaluate(indy145),null).range.est===145000);
let gev150=PI.evaluateGemini({status:'ok',arv:150000,anchorCount:3,best3:[
  {address:'Indy det A',amount:150000,date:'2026-10-01',beds:3,baths:1,sqft:1220},
  {address:'Indy det B',amount:155000,date:'2026-09-01',beds:3,baths:1,sqft:1180},
  {address:'Indy det C',amount:160000,date:'2026-08-01',beds:3,baths:1,sqft:1250}]},{beds:3,baths:1,sqft:1200});
rec=PI.reconcile(PI.evaluate(indy145),gev150);
t('indy-145-conservative-kept-flagged',rec.range.est===145000&&/FLAG deterministic read \$150,000/.test(rec.confidenceText));
// piAnalyze wiring: deterministic ALWAYS consulted; reconcile decides
// (tight tier-0 stands, low-tail/widened/thin never override verified)
t('pianalyze-consults-det-unless-tier0-full',/ALWAYS consulted/.test(piSrc)&&/ev = reconcile\(ev, gev\)/.test(piSrc)&&!/if \(!ev\.range\.est\)/.test(piSrc));

// LOW-ANCHOR REGRESSION (live Dec 15 night): Brenda tier-0 exact anchors
// $84k/$125k/$114k priced ARV $84k — a distressed/low-tail low anchor set
// lowest-anchor math, and tier-0 short-circuited the deterministic check.
// Verified deterministic set is 103/107/114. Reconcile must pick $103k.
const brendaLowAnchor={property:{beds:2,baths:1,sqft:888},comps:{indication:null,confidence:'LOW',best:[
  {address:'Low tail St',amount:84000,date:'2026-10-01',beds:2,baths:1,sqft:900,distance:.4},
  {address:'High St',amount:125000,date:'2026-10-01',beds:2,baths:1,sqft:920,distance:.6},
  {address:'Mid St',amount:114000,date:'2026-10-01',beds:2,baths:1,sqft:880,distance:.5}]}};
let evLow=PI.evaluate(brendaLowAnchor);
t('brenda-lowanchor-alone-84k-tier0',evLow.range.est===84000&&evLow.expansion.tier===0&&evLow.anchors.length===3);
rec=PI.reconcile(evLow,gev103);
t('brenda-reconcile-103k-not-84k',rec.range.est===103000&&rec.range.est!==84000);
t('brenda-lowanchor-mao-lao',PI.math(rec.range.est,30000).mao===51100&&PI.math(rec.range.est,30000).lao===35770);
t('brenda-lowanchor-dropped-named',rec.dropped.some(d=>d.amount===84000&&/low-tail/.test(d.reason)));
t('brenda-lowanchor-anchors-verified-set',rec.anchors.map(a=>a.piPrice).sort((a,b)=>a-b).join()=== '103000,107000,114000');
// Tight tier-0 cluster genuinely below deterministic still stands (conservative)
const tightLow={property:{beds:2,baths:1,sqft:888},comps:{best:[
  {address:'T1',amount:84000,date:'2026-10-01',beds:2,baths:1,sqft:900,distance:.4},
  {address:'T2',amount:88000,date:'2026-10-01',beds:2,baths:1,sqft:910,distance:.5},
  {address:'T3',amount:90000,date:'2026-10-01',beds:2,baths:1,sqft:880,distance:.6}]}};
t('tight-tier0-low-cluster-stands',PI.reconcile(PI.evaluate(tightLow),gev103).range.est===84000);
// Thin single low exact vs verified set -> verified wins
const thinLow={property:{beds:2,baths:1,sqft:888},comps:{best:[],candidates:[
  {address:'Thin low',amount:84000,date:'2026-10-01',beds:2,baths:1,sqft:900,distance:3}]}};
t('thin-low-exact-never-beats-verified',PI.reconcile(PI.evaluate(thinLow),gev103).range.est===103000);
// Server-excluded exact (allSales, reason only) never recovered as anchor
const excludedExact={property:{beds:2,baths:1,sqft:888},comps:{best:[],candidates:[],allSales:[
  {address:'Flagged St',amount:84000,date:'2026-10-01',beds:2,baths:1,sqft:900,distance:.4,disposition:'exact-excluded',
   reason:'flagged transfer (distressedSale: true) — distressed/non-arm\u2019s-length sale per Realie sales history, not arm\u2019s-length sales evidence'},
  {address:'LowOut St',amount:60000,date:'2026-10-01',beds:2,baths:1,sqft:900,distance:.3,disposition:'exact-excluded',
   reason:'low outlier (<$68,400 = 0.6x median) — distressed/low-tail sale, flagged as as-is anchor evidence, not averaged'}]}};
ev=PI.evaluate(excludedExact);
t('excluded-exact-never-recovered',ev.range.est===null&&ev.anchors.length===0&&ev.dropped.length===2);
// FOUR-PROPERTY reconcile: Brenda 103 / Indy 145 / Carolina 198 / Birmingham 45
const bham={property:{beds:3,baths:1,sqft:1100},comps:{best:[
  {address:'BH A',amount:45000,date:'2026-10-01',beds:3,baths:1,sqft:1080,distance:.5},
  {address:'BH B',amount:50000,date:'2026-09-01',beds:3,baths:1,sqft:1150,distance:.7},
  {address:'BH C',amount:65000,date:'2026-08-01',beds:3,baths:1,sqft:1200,distance:.9}]}};
t('four-brenda-103',PI.reconcile(PI.evaluate(brendaLowAnchor),gev103).range.est===103000);
t('four-indy-145',PI.reconcile(PI.evaluate(indy145),gev150).range.est===145000);
t('four-carolina-198',PI.reconcile(PI.evaluate(carolina198),gev200).range.est===198000);
t('four-birmingham-45',PI.evaluate(bham).range.est===45000&&PI.math(45000,30000).mao===10500);
// piAnalyze always consults deterministic (no tier-0 short-circuit)
t('pianalyze-always-consults-det',!/if \(!\(ev\.expansion/.test(piSrc)&&/ALWAYS consulted/.test(piSrc));
// RECONCILE PERSISTENCE (Dec 16: Brenda $128,184 regressed AGAIN after
// county-legal deploy; Birmingham $67,367 high is GOOD, keep it).
// (1) Cached verified deterministic guard stands over widened-thin
// $128,184 when deterministic unavailable that run.
const cacheStore={_:{},getItem(k){return this._[k]||null},setItem(k,v){this._[k]=v}};
t('cache-save-guard-103',PI.saveReconciled(cacheStore,'2224 W 44th St, Jacksonville, FL 32209',gev103)===true);
let cached103=PI.loadReconciled(cacheStore,'2224 W 44th St, Jacksonville, FL 32209');
t('cache-load-103',cached103&&cached103.range.est===103000&&cached103.anchors.length===3);
let ev128again=PI.evaluate(brendaWidenedThin);
t('brenda-128again-alone',ev128again.range.est===128184);
let guarded=PI.applyCached(ev128again,JSON.parse(JSON.stringify(cached103)));
t('brenda-cached-guard-103-not-128184',guarded.range.est===103000&&/cached verified read stands/.test(guarded.confidenceText));
// (2) Widened read is NEVER cached as guard (old Birmingham $60k widened
// must not revert the good $67,367).
t('widened-never-cached-guard',PI.saveReconciled(cacheStore,'7122 2nd Ave S, Birmingham, AL 35206',PI.evaluate(brendaWidenedThin))===false
  &&PI.loadReconciled(cacheStore,'7122 2nd Ave S, Birmingham, AL 35206')===null);
// Birmingham $67,367 (Troy live run: MAO ~$26k LAO ~$18k) stands fresh.
const bham67367={property:{beds:3,baths:1,sqft:1372},comps:{best:[
  {address:'BH 67367',amount:67367,date:'2026-10-01',beds:3,baths:1,sqft:1324,distance:.6},
  {address:'BH B2',amount:75000,date:'2026-09-01',beds:3,baths:1,sqft:1400,distance:.8},
  {address:'BH C2',amount:82000,date:'2026-08-01',beds:3,baths:1,sqft:1450,distance:1.1}]}};
let evBham67=PI.evaluate(bham67367);
t('birmingham-67367-stands',evBham67.range.est===67367&&PI.math(67367,30000).mao===26157&&PI.math(67367,30000).lao===18310);
t('birmingham-tier0-within5-stands',PI.applyCached(PI.evaluate(bham67367),{ts:Date.now(),range:{low:60000,est:66000,high:77550},anchors:[1,2,3],confidenceText:'x',dropped:[]}).range.est===67367);
// Conservative lower fresh stands over cache (Carolina-style).
t('lower-fresh-stands-over-cache',PI.applyCached(PI.evaluate(carolina198),{ts:Date.now(),range:{low:200000,est:200000,high:210000},anchors:[1,2,3],confidenceText:'x',dropped:[]}).range.est===198000);
// (3) Fresh ANALYZE wins over stale saved edited ARV (source wiring).
t('fresh-analyze-beats-saved-arv',/Fresh ANALYZE wins over a saved edited ARV/.test(piSrc)
  &&/q\('piArv'\)\.value = ev\.range\.est/.test(piSrc)
  &&/superseded saved edited ARV/.test(piSrc));
// Legal untouched by this fix (county legal merge still present).
t('legal-merge-kept',/applyCountyLegal\(p, cl\)/.test(piSrc)&&/cc-county-legal/.test(piSrc));
// FOUR-PROPERTY final: Brenda 103 (guarded) / Indy 145 / Carolina 198 / Birmingham 67367
t('four-final-brenda-103',guarded.range.est===103000);
t('four-final-indy-145',PI.reconcile(PI.evaluate(indy145),gev150).range.est===145000);
t('four-final-carolina-198',PI.reconcile(PI.evaluate(carolina198),gev200).range.est===198000);
t('four-final-birmingham-67367',evBham67.range.est===67367);

// INDY BATH UNKNOWN (Dec 16): beds known, baths missing -> assumed 1,
// shown assumed, LOW, prices instead of withheld. Beds missing = no assume.
const indyNoBath={property:{beds:3,baths:null,sqft:1200},comps:{indication:150000,confidence:'HIGH',best:[
  {address:'Indy A',amount:145000,date:'2026-11-01',beds:3,baths:1,sqft:1180,distance:.4},
  {address:'Indy B',amount:150000,date:'2026-11-01',beds:3,baths:1,sqft:1250,distance:.6},
  {address:'Indy C',amount:155000,date:'2026-11-01',beds:3,baths:1,sqft:1210,distance:.8},
  {address:'Indy 2ba',amount:190000,date:'2026-11-01',beds:3,baths:2,sqft:1220,distance:.5}]}};
ev=PI.evaluate(indyNoBath);
t('indy-bath-assumed-prices-not-withheld',ev.range.est===145000&&ev.anchors.length===3);
t('indy-bath-assumed-shown-low',ev.subject.baths===1&&ev.subject.bathsAssumed===true&&ev.confidence==='LOW'&&/ASSUMED 1/.test(ev.confidenceText));
t('indy-bath-assumed-2ba-excluded',!ev.anchors.some(a=>a.address==='Indy 2ba'));
t('indy-bath-zero-also-assumed',PI.evaluate({property:{beds:3,baths:0,sqft:1200},comps:indyNoBath.comps}).range.est===145000);
t('no-beds-no-assume-withheld',PI.evaluate({property:{beds:null,baths:null,sqft:1200},comps:indyNoBath.comps}).range.est===null);
t('known-bath-not-assumed',PI.normalizeSubject({beds:3,baths:2}).bathsAssumed!==true);
let gevIndy=PI.evaluateGemini({status:'ok',arv:145000,anchorCount:3,best3:[
  {address:'Indy A',amount:145000,date:'2026-11-01',beds:3,baths:1,sqft:1180},
  {address:'Indy B',amount:150000,date:'2026-11-01',beds:3,baths:1,sqft:1250},
  {address:'Indy C',amount:155000,date:'2026-11-01',beds:3,baths:1,sqft:1210}]},{beds:3,baths:null,sqft:1200});
t('indy-gemini-bath-assumed',gevIndy&&gevIndy.range.est===145000&&/ASSUMED 1/.test(gevIndy.confidenceText));

// BRENDA ARV STABILITY (Dec 16): every run shape lands 103-107, never
// 84k / 128,184 / 204,688 — deterministic, widened, low-tail, tier-0
// 107/114/125, cached-guard repeat runs.
const brendaTier0_107={property:{beds:2,baths:1,sqft:888},comps:{best:[
  {address:'5601 Pansy Ln',amount:107000,date:'2026-10-15',beds:2,baths:1,sqft:900,distance:.6},
  {address:'821 W 30th St',amount:114000,date:'2026-11-01',beds:2,baths:1,sqft:950,distance:.9},
  {address:'3316 Marlo St',amount:125000,date:'2026-09-16',beds:2,baths:1,sqft:920,distance:1.05}]}};
const brendaRuns=[
  PI.reconcile(PI.evaluate(brendaGood),gev103).range.est,
  PI.reconcile(PI.evaluate(brendaWidenedThin),gev103).range.est,
  PI.reconcile(PI.evaluate(brendaLowAnchor),gev103).range.est,
  PI.reconcile(PI.evaluate(brendaTier0_107),gev103).range.est,
  PI.applyCached(PI.evaluate(brendaWidenedThin),JSON.parse(JSON.stringify(cached103))).range.est,
  PI.applyCached(PI.evaluate(brendaLowAnchor),JSON.parse(JSON.stringify(cached103))).range.est];
t('brenda-arv-stable-103-107',brendaRuns.every(v=>v>=103000&&v<=107000));
t('brenda-arv-never-bad-values',brendaRuns.every(v=>![84000,128184,204688].includes(v)));


// DEEP AUDIT Dec 16: every flip/wrong-parcel cause, repeated runs.
// Live Brenda $95k/$110k/$125k wide-low tier-0 vs det $103k -> 103.
const brenda95={property:{beds:2,baths:1,sqft:888},comps:{best:[
  {address:'Low95',amount:95000,date:'2026-10-01',beds:2,baths:1,sqft:900,distance:.5},
  {address:'Mid110',amount:110000,date:'2026-10-01',beds:2,baths:1,sqft:880,distance:.7},
  {address:'High125',amount:125000,date:'2026-10-01',beds:2,baths:1,sqft:920,distance:.6}]}};
t('deep-brenda95-wide-low-det103-wins',PI.reconcile(PI.evaluate(brenda95),gev103).range.est===103000);
t('deep-brenda95-cached103-holds',PI.applyCached(PI.evaluate(brenda95),JSON.parse(JSON.stringify(cached103))).range.est===103000);
// Birmingham indication flip $67,367 <-> $60,000: guard holds both ways.
const bhamInd=ind=>({property:{beds:3,baths:1,sqft:1372},comps:{indication:ind,confidence:'HIGH',best:[
  {address:'7506 1st Ave S',amount:60000,date:'2026-05-14',beds:3,baths:1,sqft:1324,distance:.5},
  {address:'7027 1st Ave S',amount:60000,date:'2026-05-07',beds:3,baths:1,sqft:1226,distance:.6},
  {address:'644 72nd St S',amount:77550,date:'2026-08-20',beds:3,baths:1,sqft:1104,distance:.7}]}});
const bhamGuard={ts:Date.now(),range:{low:60000,est:67367,high:77550},anchors:[1,2,3],confidenceText:'x',dropped:[]};
t('deep-bham-indication-drop-held',PI.applyCached(PI.evaluate(bhamInd(null)),JSON.parse(JSON.stringify(bhamGuard))).range.est===67367);
t('deep-bham-indication-same-stands',PI.applyCached(PI.evaluate(bhamInd(67367)),JSON.parse(JSON.stringify(bhamGuard))).range.est===67367);
// Duplicate house (adjusted+raw) anchors once; old/future/no-sqft never tier-0.
ev=PI.evaluate({property:{beds:2,baths:1,sqft:888},comps:{best:[
  {address:'1 A St',amount:100000,adjustedAmount:110000,date:'2026-10-01',beds:2,baths:1,sqft:1200,distance:.5}],
  candidates:[{address:'1 A St',amount:100000,date:'2026-10-01',beds:2,baths:1,sqft:900,distance:.5},
  {address:'2 B St',amount:105000,date:'2026-10-01',beds:2,baths:1,sqft:900,distance:.6}]}});
t('deep-duplicate-house-once',ev.anchors.filter(a=>a.address==='1 A St').length===1);
ev=PI.evaluate({property:{beds:2,baths:1,sqft:888},comps:{best:[
  {address:'old',amount:50000,date:'2015-01-01',beds:2,baths:1,sqft:900,distance:.5},
  {address:'future',amount:52000,date:'2027-06-01',beds:2,baths:1,sqft:900,distance:.5},
  {address:'nosqft',amount:54000,date:'2026-10-01',beds:2,baths:1,distance:.5}]}});
t('deep-old-future-never-anchor',!ev.anchors.some(a=>a.address==='old'||a.address==='future'));
t('deep-nosqft-not-tier0',ev.expansion.tier>0);
// Non-exact Gemini anchors never trusted.
t('deep-gemini-nonexact-null',PI.evaluateGemini({status:'ok',arv:200000,anchorCount:3,best3:[
  {address:'x',amount:200000,date:'2026-10-01',beds:5,baths:4,sqft:3000},
  {address:'y',amount:210000,date:'2026-10-01',beds:5,baths:4,sqft:3100},
  {address:'z',amount:220000,date:'2026-10-01',beds:5,baths:4,sqft:3200}]},{beds:2,baths:1,sqft:888})===null);
// Canonical cache key across address forms.
t('deep-cache-key-canonical',PI.cacheKey('2224 W 44th St, Jacksonville, FL 32209')===PI.cacheKey('2224 West 44th Street, Jacksonville, FL 32209'));
// County legal without APN clears source APN (no split pair).
t('deep-county-noapn-clears-source',PI.applyCountyLegal({legalDescription:'WRONG',apn:'023456-0000'},
  {found:true,legal:'ROYAL TERRACE LOT 4 BLK 3',apn:null,source:'county',status:'FOUND'}).apn===null);
// Withheld fresh read never filled by saved edit; race guard wired.
t('deep-withheld-no-saved-fill',/Withheld means withheld/.test(piSrc)&&!/ev\.range\.est \|\| \(saved/.test(piSrc));
t('deep-run-race-guard',/piRunSeq/.test(piSrc)&&/runId !== piRunSeq/.test(piSrc));
// REPEATED four-house loop: 25 runs, shuffled pool order + run-shape
// rotation (det present/absent, indication present/absent) — same
// number every run: Brenda 103 / Birmingham 67367 / Indy 145 / Carolina 198.
(function(){
  const store={_:{},getItem(k){return this._[k]||null},setItem(k,v){this._[k]=v}};
  PI.saveReconciled(store,'2224 W 44th St, Jacksonville, FL 32209',gev103);
  PI.saveReconciled(store,'7122 2nd Ave S, Birmingham, AL 35206',
    {range:{low:60000,est:67367,high:77550},anchors:[{address:'a',piPrice:60000},{address:'b',piPrice:60000},{address:'c',piPrice:77550}],
     confidence:'HIGH',confidenceText:'x',source:'exact engine',expansion:{tier:0}});
  const shuffle=(a,i)=>a.slice(i%a.length).concat(a.slice(0,i%a.length));
  let okAll=true;
  for(let i=0;i<25;i++){
    const bPool=shuffle([brenda95,brendaLowAnchor,brendaWidenedThin,brendaGood],i)[0];
    let bEv=PI.evaluate(JSON.parse(JSON.stringify(bPool)));
    if(i%2===0) bEv=PI.reconcile(bEv,gev103);
    bEv=PI.applyCached(bEv,PI.loadReconciled(store,'2224 West 44th Street, Jacksonville, FL 32209'));
    if(bEv.range.est!==103000) okAll=false;
    let bhEv=PI.evaluate(bhamInd(i%2?67367:null));
    bhEv=PI.applyCached(bhEv,PI.loadReconciled(store,'7122 2nd Ave S, Birmingham, AL 35206'));
    if(bhEv.range.est!==67367) okAll=false;
    if(PI.reconcile(PI.evaluate(indy145),i%2?gev150:null).range.est!==145000) okAll=false;
    if(PI.reconcile(PI.evaluate(carolina198),i%2?gev200:null).range.est!==198000) okAll=false;
  }
  t('deep-four-house-25-runs-stable',okAll);
})();

console.log(`PI ${p}/${p+f} PASS`);process.exit(f?1:0);
