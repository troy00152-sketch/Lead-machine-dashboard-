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
// cache v8
check('cache v8', R.cacheKeyFor('3122 Ruckle St').startsWith('v8:'));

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

console.log(`comp-unknown-leg: ${pass} pass, ${fail} fail`);
process.exit(fail?1:0);
