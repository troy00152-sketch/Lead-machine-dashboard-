/* Dec 19 night: Hillside exact bed/bath != solid. Size/outlier/old/
   distance guards, sqft source discrepancy, mobile sheet. */
'use strict';
const assert=require('assert'),fs=require('fs');
const dataApi=require('./netlify/functions/data-api.js')._test;
const realie=require('./netlify/functions/realie-comps.js')._test;
let pass=0,fail=0;const check=(n,f)=>{try{f();pass++;console.log('ok - '+n)}catch(e){fail++;console.log('FAIL - '+n+': '+e.message)}};
const recent=new Date(Date.now()-60*864e5).toISOString().slice(0,10);
const old=new Date(Date.now()-800*864e5).toISOString().slice(0,10);
const sale=(a,amt,sqft,d,dt)=>({address:a,amount:amt,beds:4,baths:1,sqft,distance:d,date:dt||recent,dateParts:null,ppsf:amt/sqft,arms:'Y'});
for(const [name,analyze] of [['data-api',dataApi.analyzeComps],['realie',realie.analyzeComps]]){
 check(name+' solid exact passes, outlier/old/far/oversize not solid and not picked over solid',()=>{
  const subj={address:'3638 Hillside Ave',beds:4,baths:1,sqft:1200,propertyType:'Single Family'};
  const sales=[sale('1 Solid',150000,1180,.2),sale('2 Solid',155000,1210,.3),sale('3 Solid',160000,1190,.4),
   sale('4 Outlier',304000,1200,.2),sale('5 Old',152000,1200,.2,old),sale('6 Far',152000,1200,3),sale('7 Big',170000,1900,.2),sale('8 Solid',158000,1220,.5)];
  const r=analyze(subj,sales,undefined,{allowFallback:true,widened:true,radiusMi:2,months:18});
  assert.ok(r.best.every(c=>c.solidExact),'best '+r.best.map(c=>c.address+':'+(c.guardReasons||[])));
  assert.ok(!r.best.some(c=>/Outlier|Old|Far|Big/.test(c.address)));
  assert.ok(['HIGH','MEDIUM'].includes(r.confidence),r.confidenceText);
 });
 check(name+' Hillside 754 vs 1150 exact-bed = NOT solid, LOW',()=>{
  const subj={address:'3638 Hillside Ave',beds:4,baths:null,sqft:754,propertyType:'Single Family'};
  const sales=[sale('3601 Hillside',150000,1180,1.2),sale('3610 Hillside',145000,1150,1.3),sale('3650 Hillside',152000,1160,1.25)];
  const r=analyze(subj,sales,undefined,{allowFallback:true,widened:true,radiusMi:2,months:18});
  assert.strictEqual(r.solidExactCount,0);
  assert.strictEqual(r.confidence,'LOW');
  assert.ok(/NOT solid|assumed|fallback/i.test(r.confidenceText),r.confidenceText);
  assert.ok(r.best.every(c=>!c.solidExact));
 });
}
check('data-api sqft source discrepancy named',()=>{
 const s=dataApi.parseSubject({address:'x',squareFeet:754,livingSquareFeet:1272,bedrooms:4},undefined);
 assert.strictEqual(s.sqft,754);assert.ok(/754/.test(s.sqftDiscrepancy)&&/1,272/.test(s.sqftDiscrepancy),s.sqftDiscrepancy);
});
check('index mobile bottom sheet + solid labels + stamp',()=>{
 const h=fs.readFileSync('index.html','utf8');
 assert.ok(h.includes('2026-12-20.0022-searched-abbr-feed-county'));
 assert.ok(h.includes('compMapShowMobileSheet')&&h.includes('cpm-sheet-close')&&h.includes('max-height:calc(100% - 16px)'));
 assert.ok(h.includes('Exact bed/bath only — NOT solid')&&h.includes('Solid exact:'));
 assert.ok(h.includes('sqftDiscrepancy'));
});
console.log(pass+' pass, '+fail+' fail');process.exit(fail?1:0);
