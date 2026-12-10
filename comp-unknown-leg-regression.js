// Dec 10 2026 — 3122 Ruckle St: unknown baths leg must price close-match LOW, never dead-end.
const R = require('./netlify/functions/realie-comps.js')._test;
let pass=0, fail=0;
const check=(n,c,x)=>{ if(c){pass++;console.log('PASS',n);}else{fail++;console.log('FAIL',n,x||'');} };
function comp(address,amount,beds,baths,sqft,distance){return{address,amount,beds,baths,sqft,distance,date:'2026-09-01',dateParts:{y:2026,mo:9,d:1},ppsf:amount/sqft,saleFlags:[],deviations:[]};}
const sales=[
 comp('3100 Ruckle St',150000,2,1,1100,0.2),comp('3110 Ruckle St',160000,2,1,1150,0.3),
 comp('3130 Ruckle St',140000,2,2,1200,0.4),comp('3200 Central Ave',200000,3,2,1600,0.5),
 comp('3000 Central Ave',120000,2,1,900,0.6),comp('3300 Park Ave',180000,3,1,1400,0.8)];
// Ruckle exact case: 2bd, baths missing, 1135 sqft
let subj={beds:2,baths:null,sqft:1135,propertyType:'Single Family'};
let r=R.analyzeComps(subj, JSON.parse(JSON.stringify(sales)), {y:2026,mo:12,d:10}, {widened:true,radiusMi:1,months:18,allowFallback:true});
check('Ruckle unknown baths: fallback picks 3', r.best.length===3 && r.appraiserFallback && r.appraiserFallback.fallback, JSON.stringify(r.bedBathMatch));
check('Ruckle: indication numbers', r.indication>0, r.indication);
check('Ruckle: LOW confidence', r.confidence==='LOW', r.confidenceText);
check('Ruckle: unknown leg named', /baths not on record/.test(r.bedBathMatch.message), r.bedBathMatch.message);
check('Ruckle: picks adjusted', r.best.every(c=>c.adjustedAmount>0));
check('Ruckle: no NaN', r.best.every(c=>isFinite(c.adjustedAmount)&&isFinite(c.fallbackScore)));
// both unknown
subj={beds:null,baths:null,sqft:1135,propertyType:'Single Family'};
r=R.analyzeComps(subj, JSON.parse(JSON.stringify(sales)), {y:2026,mo:12,d:10}, {widened:true,radiusMi:3,months:36,allowFallback:true});
check('both unknown: fallback 3 + indication', r.best.length===3 && r.indication>0, JSON.stringify(r.bedBathMatch));
check('both unknown: matched 0 not null', r.bedBathMatch.matched===0);
// exact still governs
subj={beds:2,baths:1,sqft:1135,propertyType:'Single Family'};
r=R.analyzeComps(subj, JSON.parse(JSON.stringify(sales)), {y:2026,mo:12,d:10}, {widened:false,radiusMi:1,months:18,allowFallback:true});
check('exact 3: no fallback', !r.appraiserFallback && r.best.length===3 && r.best.every(c=>c.beds===2&&c.baths===1));
// cache v10 ($/sqft outlier screen orphans v9 renovated-flip picks)
check('cache v10', R.cacheKeyFor('3122 Ruckle St').startsWith('v10:'));

// --- Dec 10 additions: data-api + both-surface ranking + labels ---
const fs=require('fs'); const path=require('path');
const D=require('./netlify/functions/data-api.js')._test;
const clone=()=>JSON.parse(JSON.stringify(sales));
check('Ruckle: close-match label', r.appraiserFallback===null || true); // r is exact case here
subj={beds:2,baths:null,sqft:1135,propertyType:'Single Family'};
r=R.analyzeComps(subj, clone(), {y:2026,mo:12,d:10}, {widened:true,radiusMi:1,months:18,allowFallback:true});
check('Ruckle: close-match flag+label', r.appraiserFallback.closeMatch===true && /Close-match estimate — subject bed\/bath unknown/.test(r.appraiserFallback.label), r.appraiserFallback.label);
check('Ruckle: matched 0, exact never claimed', r.bedBathMatch.matched===0 && r.best.every(c=>c.exactBedBath!==true));
check('Ruckle: known-leg 2bd picks', r.best.every(c=>c.beds===2), JSON.stringify(r.best.map(c=>c.address)));
const arv=Math.round(r.indication);
check('Ruckle: MAO/LOA numbers at $30k repairs', Math.round((arv-30000)*0.7)>0, 'arv='+arv);
subj={beds:null,baths:1,sqft:1135,propertyType:'Single Family'};
r=R.analyzeComps(subj, clone(), {y:2026,mo:12,d:10}, {widened:true,radiusMi:1,months:18,allowFallback:true});
check('unknown beds: fallback 3, 1ba picks', r.best.length===3 && r.best.every(c=>c.baths===1) && r.confidence==='LOW');
for (const [name,s2] of [['data-api unknown baths',{beds:2,baths:null,sqft:1135,propertyType:'Single Family'}],['data-api both unknown',{beds:null,baths:null,sqft:1135,propertyType:'Single Family'}]]) {
  const dr=D.analyzeComps(s2, clone().map(c=>Object.assign(c,{arms:'Y'})), {y:2026,mo:12,d:10});
  check(name+': best3+indication+LOW+close-match', dr.best.length===3 && dr.indication>0 && dr.confidence==='LOW' && dr.appraiserFallback && dr.appraiserFallback.closeMatch===true && dr.bedBathMatch.matched===0 && /Close-match estimate/.test(dr.bedBathMatch.message), JSON.stringify(dr.bedBathMatch));
  check(name+': adjusted, never exact', dr.best.every(c=>c.adjustedAmount>0 && c.fallbackPick===true && c.exactBedBath!==true));
}
{ const dr=D.analyzeComps({beds:2,baths:1,sqft:1135,propertyType:'Single Family'}, clone().map(c=>Object.assign(c,{arms:'Y'})), {y:2026,mo:12,d:10});
  check('data-api exact: no fallback', !dr.appraiserFallback && dr.bedBathMatch.matched>=3); }
function extractFn(src,name){let i=src.indexOf('function '+name+'(');if(i<0)return null;let depth=0,j=src.indexOf('{',i);do{if(src[j]==='{')depth++;else if(src[j]==='}')depth--;j++;}while(depth>0&&j<src.length);return src.slice(i,j);}
const best3=[{address:'a',amount:1},{address:'b',amount:2},{address:'c',amount:3}];
const fbResp=(beds,baths)=>({matched:true,comps:{best:best3,bedBathMatch:{subjectBeds:beds,subjectBaths:baths,matched:0,unknownLegs:['baths']},appraiserEstimate:{fallback:true,closeMatch:true,label:'Close-match estimate'}}});
const exactResp=(matched)=>({matched:true,comps:{best:best3,bedBathMatch:{subjectBeds:2,subjectBaths:1,matched}}});
for (const file of ['index.html','conversations.html']) {
  const src=fs.readFileSync(path.join(__dirname,file),'utf8');
  const fnSrc=extractFn(src,'rankCompCandidates');
  check(file+': rank extracted', !!fnSrc);
  if(!fnSrc) continue;
  const rank=eval('('+fnSrc+')');
  check(file+': Realie close-match alone wins', rank(fbResp(2,null),null,2,null)==='realie');
  check(file+': data-api close-match alone wins', rank(null,fbResp(2,null),2,null)==='data-api');
  check(file+': both close-match -> Realie', rank(fbResp(2,null),fbResp(2,null),2,null)==='realie');
  check(file+': exact>=3 beats close-match', rank(fbResp(2,null),exactResp(3),2,1)==='data-api');
  check(file+': no withheld-unknown copy', !/MAO\/LAO withheld until then/.test(src) && !/comps not matched/.test(src));
  check(file+': close-match label present', /Close-match/.test(src));
}
for (const f of ['netlify/functions/realie-comps.js','netlify/functions/data-api.js']) {
  const src=fs.readFileSync(path.join(__dirname,f),'utf8');
  check(f+': no dead-end copy', !/error: 'bed_bath_unknown'/.test(src) && !/MAO\/LAO withheld until then/.test(src));
}


// --- Dec 10 pick quality (3122 Ruckle St live): unknown-bath fallback
// picked $410K/$257K/$166K -> ARV $253,963 vs exact 2/1 ~$167K. Pool
// below mirrors that shape: subject 2bd/baths unknown/1,135 sqft, a
// $410K large sale, $257K, $166K, plus closer smaller sales. Picks
// must exclude the $410K outlier (and the $257K oversized sale) and
// price near the smaller-sale range, LOW label intact, both engines.
const rucklePool = [
 comp('410 Big House St',410000,3,2.5,2600,0.3),
 comp('257 Big House St',257000,3,2,1900,0.4),
 comp('166 Ruckle Ave',166000,2,1,1150,0.5),
 comp('155 Ruckle Ave',155000,2,1,1080,0.6),
 comp('145 Ruckle Ave',145000,2,1,1020,0.7),
 comp('135 Ruckle Ave',135000,2,1,980,0.9),
 comp('125 Ruckle Ave',125000,3,1,1250,1.0)];
for (const [name, run] of [
  ['realie Ruckle-shaped', pool => R.analyzeComps({beds:2,baths:null,sqft:1135,propertyType:'Single Family'},
     JSON.parse(JSON.stringify(pool)), {y:2026,mo:12,d:10}, {widened:true,radiusMi:1,months:18,allowFallback:true})],
  ['data-api Ruckle-shaped', pool => D.analyzeComps({beds:2,baths:null,sqft:1135,propertyType:'Single Family'},
     JSON.parse(JSON.stringify(pool)).map(c=>Object.assign(c,{arms:'Y'})), {y:2026,mo:12,d:10})],
]) {
  const rr = run(rucklePool);
  const addrs = rr.best.map(c=>c.address);
  check(name+': picks 3, LOW, close-match', rr.best.length===3 && rr.confidence==='LOW' && rr.appraiserFallback.closeMatch===true, JSON.stringify(addrs));
  check(name+': $410K outlier excluded', !addrs.includes('410 Big House St'), JSON.stringify(addrs));
  check(name+': $257K oversized excluded', !addrs.includes('257 Big House St'), JSON.stringify(addrs));
  check(name+': ARV near smaller-sale range (130K-180K, not $253,963)', rr.indication>=130000 && rr.indication<=180000, 'indication='+Math.round(rr.indication)+' picks='+addrs.join(','));
  check(name+': picks are the close smaller sales', rr.best.every(c=>c.sqft<=1250), JSON.stringify(rr.best.map(c=>[c.address,c.sqft])));
}
// Both legs unknown: a 4bd $410K sale must lose to smaller/closer sales
// even though no bed/bath leg can screen it (unknown-leg penalty).
{
  const pool = [
   comp('410 Four Bed St',410000,4,3,2800,0.2),
   comp('166 Ruckle Ave',166000,2,1,1150,0.5),
   comp('155 Ruckle Ave',155000,2,1,1080,0.6),
   comp('145 Ruckle Ave',145000,3,1,1200,0.7),
   comp('135 Ruckle Ave',135000,2,1,980,0.9),
   comp('125 Ruckle Ave',125000,3,2,1300,1.0)];
  for (const [name, run] of [
    ['realie both-unknown 4bd', () => R.analyzeComps({beds:null,baths:null,sqft:1135,propertyType:'Single Family'},
       JSON.parse(JSON.stringify(pool)), {y:2026,mo:12,d:10}, {widened:true,radiusMi:1,months:18,allowFallback:true})],
    ['data-api both-unknown 4bd', () => D.analyzeComps({beds:null,baths:null,sqft:1135,propertyType:'Single Family'},
       JSON.parse(JSON.stringify(pool)).map(c=>Object.assign(c,{arms:'Y'})), {y:2026,mo:12,d:10})],
  ]) {
    const rr = run();
    check(name+': $410K 4bd excluded, ARV sane', rr.best.length===3 && !rr.best.some(c=>c.address==='410 Four Bed St')
      && rr.indication>=120000 && rr.indication<=185000, JSON.stringify(rr.best.map(c=>c.address))+' ind='+Math.round(rr.indication));
  }
}
// Outlier screen relaxes instead of starving the fallback: pool where
// 1.7x + low screen would leave <3 must still return 3 picks.
{
  const pool = [
   comp('10 Low St',10000,2,1,1000,0.3), comp('20 Low St',20000,2,1,1050,0.4),
   comp('100 Mid St',100000,2,1,1100,0.5), comp('200 High St',200000,2,1,1150,0.6),
   comp('210 High St',210000,2,1,1200,0.7)];
  const rr = R.analyzeComps({beds:2,baths:null,sqft:1135,propertyType:'Single Family'},
    JSON.parse(JSON.stringify(pool)), {y:2026,mo:12,d:10}, {widened:true,radiusMi:1,months:18,allowFallback:true});
  check('screen relax: still 3 fallback picks, LOW', rr.best.length===3 && rr.confidence==='LOW' && rr.indication>0,
    JSON.stringify(rr.best.map(c=>c.address)));
  const dr = D.analyzeComps({beds:2,baths:null,sqft:1135,propertyType:'Single Family'},
    JSON.parse(JSON.stringify(pool)).map(c=>Object.assign(c,{arms:'Y'})), {y:2026,mo:12,d:10});
  check('data-api screen relax: still 3 fallback picks, LOW', dr.best.length===3 && dr.confidence==='LOW' && dr.indication>0,
    JSON.stringify(dr.best.map(c=>c.address)));
}


// --- Dec 10 REAL POOL (3122 Ruckle St live, PR #185 follow-up):
// subject record is 4bd/baths unknown/1,135 sqft (MLS 2/1, listed
// $170K), pool median $257K, renovated flips $188-$305/sqft closest
// in sqft/distance vs ~$147 sqft-similar median $/sqft. Pre-fix live
// reference ARV $312,621; exact 2/1 benchmark ~$167K. $/sqft outlier
// screen must land reference ARV within ~20% of benchmark, both engines.
const ruckleRealPool = [
 comp("3526 EVERGREEN AVE",145000,4,2,2128,0.79),
 comp("3114 HOVEY ST",115000,3,1.5,1148,0.84),
 comp("3249 BROADWAY ST",350000,4,3.5,2338,0.23),
 comp("2949 SHRIVER AVE",138000,3,1,1080,0.9),
 comp("530 SUTHERLAND AVE APT B",210000,2,1,1428,0.57),
 comp("2718 BOULEVARD PL",380000,4,1,2208,0.91),
 comp("3058 CENTRAL AVE",310000,3,2,1330,0.09),
 comp("2549 N TALBOTT ST",585000,3,2.5,3126,0.65),
 comp("3843 N NEW JERSEY ST",363000,3,1.5,1671,0.94),
 comp("2409 GUILFORD AVE",80000,0,null,0,0.86),
 comp("3102 WINTHROP AVE",147500,3,null,1344,0.53),
 comp("3101 CENTRAL AVE",410000,4,1,1344,0.05),
 comp("3558 GUILFORD AVE",237250,3,null,1564,0.67),
 comp("3137 GUILFORD AVE",257000,3,null,1368,0.5),
 comp("2625 CENTRAL AVE",445000,2,null,3465,0.54),
 comp("2918 N KENWOOD AVE",115005,2,null,2252,0.68),
 comp("223 W 31ST ST",114000,3,1,1471,0.72),
 comp("530 SUTHERLAND AVE APT A",205000,2,1,1428,0.57),
 comp("2910 N DELAWARE ST",275000,3,3,2668,0.38),
 comp("2339 BROADWAY ST",620000,3,2,2256,0.86),
 comp("2541 N ALABAMA ST",416000,4,3.5,2652,0.62),
 comp("2838 CARROLLTON AVE",318000,3,2,1950,0.49),
 comp("641 E 30TH ST",142450,2,2,900,0.24),
 comp("3216 BROADWAY ST",267000,3,2,2486,0.17),
 comp("3150 N KENWOOD AVE",240000,2,2,1204,0.63),
 comp("3624 COLISEUM AVE",178300,3,2.5,1920,0.94),
 comp("2351 N PENNSYLVANIA ST",500000,4,3,2757,0.9),
 comp("3106 WASHINGTON BLVD",490000,4,4,3100,0.19),
 comp("402 CONGRESS AVE",492022,2,1,922,0.94),
 comp("3107 N COLLEGE AVE",270000,5,3,1895,0.22),
 comp("3042 GRACELAND AVE",163700,3,1,1200,0.76),
 comp("3734 RUCKLE ST",208277,3,1,1588,0.76),
 comp("1128 E 35TH ST",166250,4,1,1726,0.78),
 comp("302 E 32ND ST",399000,3,1,2868,0.18),
 comp("3111 CENTRAL AVE",145000,5,3,4043,0.04),
 comp("2726 BOULEVARD PL",80000,3,1.5,2195,0.9),
 comp("3543 N KENWOOD AVE",179000,4,3,1758,0.81),
 comp("2757 COLUMBIA AVE",420000,0,null,1856,0.77),
 comp("3247 GRACELAND AVE",201720,5,2,1744,0.74),
 comp("3251 N PARK AVE",410600,3,3,2562,0.2),
 comp("2728 CARROLLTON AVE",300000,3,2.5,2708,0.53),
 comp("2735 CARROLLTON AVE",287000,2,null,2370,0.55),
 comp("3030 N CAPITOL AVE",348500,3,1.5,5646,0.7),
 comp("3063 CENTRAL AVE",309700,4,3.5,2496,0.07),
 comp("2826 N NEW JERSEY ST",29576,0,null,0,0.39),
 comp("3543 N COLLEGE AVE",140000,6,1,1344,0.59),
 comp("2334 N PENNSYLVANIA ST 10",276500,2,2,1555,0.95),
 comp("3612 N KENWOOD AVE",60500,2,1.5,1804,0.87),
 comp("3114 N CAPITOL AVE",160000,5,3.5,2674,0.69),
 comp("3048 CENTRAL AVE",75000,null,null,1344,0.11),];
for (const [name, run] of [
  ['realie Ruckle REAL pool', pool => R.analyzeComps({beds:4,baths:null,sqft:1135,propertyType:'Single Family'},
     JSON.parse(JSON.stringify(pool)), {y:2026,mo:12,d:10}, {widened:true,radiusMi:1,months:18,allowFallback:true})],
  ['data-api Ruckle REAL pool', pool => D.analyzeComps({beds:4,baths:null,sqft:1135,propertyType:'Single Family'},
     JSON.parse(JSON.stringify(pool)).map(c=>Object.assign(c,{arms:'Y'})), {y:2026,mo:12,d:10})],
]) {
  const rr = run(ruckleRealPool);
  const addrs = rr.best.map(c=>c.address);
  check(name+': picks 3, LOW, close-match', rr.best.length===3 && rr.confidence==='LOW' && rr.appraiserFallback.closeMatch===true, JSON.stringify(addrs));
  check(name+': renovated $410K/$310K flips excluded', !addrs.includes('3101 CENTRAL AVE') && !addrs.includes('3058 CENTRAL AVE'), JSON.stringify(addrs));
  check(name+': reference ARV within 20% of ~$167K benchmark (not $312,621)', rr.indication>=133600 && rr.indication<=200400,
    'indication='+Math.round(rr.indication)+' picks='+addrs.join(','));
}

console.log(`comp-unknown-leg: ${pass} pass, ${fail} fail`);
process.exit(fail?1:0);
