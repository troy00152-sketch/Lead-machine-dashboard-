/* Dec 19 night: permanent accuracy engine — 15 houses, multiple markets,
   both engines, county cross-check, rejection gates, monitor/learning.
   Deterministic fixtures (no credits, no paid pulls, no invented county
   records): county fields are test inputs proving the mismatch gate. */
'use strict';
const assert = require('assert'), fs = require('fs');
const dataApi = require('./netlify/functions/data-api.js')._test;
const realie = require('./netlify/functions/realie-comps.js')._test;
let pass = 0, fail = 0;
const check = (n, f) => { try { f(); pass++; console.log('ok - ' + n); } catch (e) { fail++; console.log('FAIL - ' + n + ': ' + e.message); } };
const recent = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
const old = new Date(Date.now() - 800 * 864e5).toISOString().slice(0, 10);

/* 15 houses: market, beds, baths, sqft, base price, county mode */
const HOUSES = [
  ['Indianapolis IN Hillside-type', 4, 1, 1200, 150000, 'match'],
  ['Jacksonville FL 2224-type', 3, 1, 1050, 110000, 'match'],
  ['Washington NC', 3, 2, 1400, 180000, 'match'],
  ['Birmingham AL', 3, 1, 1100, 90000, 'match'],
  ['Cleveland OH', 3, 1, 1250, 100000, 'match'],
  ['Middletown CT', 4, 2, 1800, 320000, 'match'],
  ['Kansas City MO', 3, 2, 1350, 170000, 'match'],
  ['Indianapolis IN small', 2, 1, 800, 95000, 'match'],
  ['Jacksonville FL large', 4, 2, 1900, 240000, 'match'],
  ['Greenville NC', 3, 2, 1500, 200000, 'match'],
  ['Birmingham AL county-sqft-mismatch', 3, 1, 1100, 90000, 'countySqft'],
  ['Cleveland OH county-beds-mismatch', 3, 1, 1250, 100000, 'countyBeds'],
  ['Indianapolis IN sqft-discrepancy', 4, 1, 754, 150000, 'discrepancy'],
  ['Jacksonville FL assumed-baths', 3, null, 1050, 110000, 'assumedBaths'],
  ['Middletown CT county-baths-mismatch', 4, 2, 1800, 320000, 'countyBaths'],
];
assert.strictEqual(HOUSES.length, 15);

function fixture(h) {
  const [label, beds, baths, sqft, base, mode] = h;
  const subj = { address: label, beds, baths, sqft, propertyType: 'Single Family' };
  if (mode === 'match') { subj.countySqft = sqft; subj.countyBeds = beds; subj.countyBaths = baths; }
  if (mode === 'countySqft') subj.countySqft = Math.round(sqft * 1.6);
  if (mode === 'countyBeds') subj.countyBeds = beds + 1;
  if (mode === 'countyBaths') subj.countyBaths = baths + 1;
  if (mode === 'discrepancy') subj.sqftDiscrepancy = 'sqft sources disagree: 754 vs 1,272';
  const b = baths || 1;
  const sale = (a, amt, sf, d, dt) => ({ address: a, amount: amt, beds, baths: b, sqft: sf, distance: d, date: dt || recent, dateParts: null, ppsf: amt / sf, arms: 'Y' });
  const sales = [
    sale('1 Solid', base, sqft, 0.2), sale('2 Solid', Math.round(base * 1.03), Math.round(sqft * 1.02), 0.3),
    sale('3 Solid', Math.round(base * 0.97), Math.round(sqft * 0.98), 0.4),
    sale('4 Outlier', base * 2.1, sqft, 0.2), sale('5 Old', base, sqft, 0.2, old),
    sale('6 Oversize', Math.round(base * 1.1), Math.round(sqft * 1.7), 0.2),
    sale('7 Far', base, sqft, 3.5), sale('8 Solid', Math.round(base * 1.01), sqft, 0.5),
  ];
  return { subj, sales, mode };
}

for (const [name, analyze] of [['data-api', dataApi.analyzeComps], ['realie', realie.analyzeComps]]) {
  for (const h of HOUSES) {
    check(name + ' 15-house: ' + h[0], () => {
      const { subj, sales, mode } = fixture(h);
      const r = analyze(subj, sales, undefined, { allowFallback: true, widened: true, radiusMi: 2, months: 18 });
      assert.ok(r.accuracy && r.accuracy.version === 'accuracy-v1-dec19', 'accuracy block');
      assert.ok(r.accuracy.gates && r.accuracy.rejectionSummary, 'gates+rejections');
      assert.ok(r.accuracy.monitor && r.accuracy.learning && r.accuracy.learning.requiresApproval, 'monitor+learning');
      assert.ok(!r.best.some(c => /Outlier|Old|Oversize|Far/.test(c.address)), 'bad comp picked: ' + r.best.map(c => c.address));
      if (mode === 'match') {
        assert.ok(r.best.every(c => c.solidExact), 'best not solid: ' + r.best.map(c => c.address + ':' + (c.guardReasons || [])));
        assert.strictEqual(r.accuracy.solid, true);
        assert.ok(r.accuracy.score >= 85, 'score ' + r.accuracy.score);
        assert.strictEqual(r.accuracy.monitor.alert, false);
      } else {
        assert.strictEqual(r.accuracy.solid, false, mode + ' must not be solid');
        assert.strictEqual(r.confidence, 'LOW', mode + ' confidence ' + r.confidenceText);
        assert.strictEqual(r.accuracy.monitor.alert, true);
        if (/county|discrepancy/.test(mode)) assert.strictEqual(r.accuracy.gates.countyFacts, false);
      }
    });
  }
}
check('index accuracy panel + monitor + learning + stamp', () => {
  const h = fs.readFileSync('index.html', 'utf8');
  assert.ok(h.includes('2026-12-19.2358-live15-accuracy2'));
  assert.ok(h.includes('compAccuracyHtml') && h.includes('ccCompAccuracyMonitorV1') && h.includes('ccCompAccuracyLearningV1'));
  assert.ok(h.includes('formulas never auto-change'));
  assert.ok(h.includes('compMapShowMobileSheet'));
});

/* Dec 19 live root-fix: accuracy 55 both houses + solid 0 */
check('live15: realie cache v15 orphans pre-fix v14 bodies', () => {
  const r = require('./netlify/functions/realie-comps.js')._test;
  assert.ok(r.cacheKeyFor('3638 Hillside Ave, Indianapolis, IN 46218').startsWith('v15:'));
  const src = fs.readFileSync('netlify/functions/realie-comps.js', 'utf8');
  assert.ok(!/thin set: no 30d cache[\s\S]{0,80}cacheWrite/.test(src));
});
check('rootfix: data-api radius-verified distance can be solid (no false distance-unknown)', () => {
  const subj = { address: 'x', beds: 3, baths: 1, sqft: 1000, propertyType: 'Single Family' };
  const mk = a => ({ address: a, amount: 100000, beds: 3, baths: 1, sqft: 1000, distance: null, distanceVerifiedRadiusMi: 2, date: recent, dateParts: null, ppsf: 100, arms: 'Y' });
  const r = dataApi.analyzeComps(subj, [mk('1 A'), mk('2 B'), mk('3 C')], undefined);
  assert.ok(r.best.every(c => c.solidExact), JSON.stringify(r.best.map(c => c.guardReasons)));
  assert.ok(r.accuracy.score >= 85 && r.accuracy.solid);
});
check('rootfix: excluded/fallback comps are scored, never null (no invented 55)', () => {
  for (const analyze of [dataApi.analyzeComps, realie.analyzeComps]) {
    const subj = { address: 'x', beds: 4, baths: null, sqft: 754, propertyType: 'Single Family' };
    const sales = [1,2,3].map(i => ({ address: i + ' Big', amount: 150000, beds: 4, baths: 2, sqft: 1700, distance: 0.5, date: recent, dateParts: null, ppsf: 88, arms: 'Y' }));
    const r = analyze(subj, sales, undefined, { allowFallback: true, widened: true, radiusMi: 2, months: 18 });
    const all = [...r.candidates, ...r.excluded.map(e => e.comp), ...r.best];
    assert.ok(all.length && all.every(c => c.accuracyScore != null && Array.isArray(c.guardReasons)), 'unscored comp');
    assert.ok(r.best.every(c => c.guardReasons.some(g => /assumed 1/.test(g))), 'assumed baths named');
    assert.strictEqual(r.accuracy.solid, false);
  }
});
check('rootfix: realie multi-unit sqft = total living area, no false discrepancy (Hillside 754+518=1272)', () => {
  const r = require('./netlify/functions/realie-comps.js')._test;
  const m = r.mapRealieSubject({
    buildingInformation: { buildings: [{ livingArea: 754 }, { livingArea: 518 }] },
    roomInformation: { bedCount: 4 }, generalInformation: { numberOfUnits: 2 },
    propertyLocation: { addressFull: '3638 Hillside Ave, Indianapolis, IN 46218' },
  }, {}, '3638 Hillside Ave');
  assert.strictEqual(m.subject.sqft, 1272);
  assert.strictEqual(m.subject.sqftDiscrepancy, null);
  assert.strictEqual(m.subject.units, 2);
});
check('rootfix: index never invents 55/92/40 scores; unscored = stale label', () => {
  const h = fs.readFileSync('index.html', 'utf8');
  assert.ok(!h.includes('r.exactMatch?55:40'));
  assert.ok(h.includes('NOT SCORED — stale pre-accuracy comp set'));
  assert.ok(h.includes('compCountyCrossCheck') && h.includes('Why not solid:'));
  assert.ok(h.includes('s.v !== 4'));
});

/* Dec 19 live-15 failures: wrong parcel x4, 6418 outlier indication,
   address/ZIP forms, NOT SOLID without reasons. */
check('live15: all 15 real address forms parse (zip/no-zip/comma-zip/post-directional)', () => {
  const forms = [
    ['3638 Hillside Ave, Indianapolis, IN 46218','3638 Hillside Ave','Indianapolis','IN','46218'],
    ['3051 Eastern Ave Indianapolis IN 46218','3051 Eastern Ave','Indianapolis','IN','46218'],
    ['3122 Ruckle St, Indianapolis, IN','3122 Ruckle St','Indianapolis','IN',''],
    ['1622 S State Ave, Indianapolis, IN','1622 S State Ave','Indianapolis','IN',''],
    ['2105 N Meridian St #100, Indianapolis, IN 46202','2105 N Meridian St #100','Indianapolis','IN','46202'],
    ['2224 W 44th St, Jacksonville, FL','2224 W 44th St','Jacksonville','FL',''],
    ['5534 Gable Ln Jacksonville FL','5534 Gable Ln','Jacksonville','FL',''],
    ['3522 Plum St, Jacksonville, FL, 32206','3522 Plum St','Jacksonville','FL','32206'],
    ['4841 NW 7th Dr, Plantation, FL 33317','4841 NW 7th Dr','Plantation','FL','33317'],
    ['825 18th Pl SW Birmingham AL','825 18th Pl SW','Birmingham','AL',''],
    ['521 80th St S, Birmingham, AL, 35206','521 80th St S','Birmingham','AL','35206'],
    ['6418 5th Ct S Birmingham AL 35212','6418 5th Ct S','Birmingham','AL','35212'],
    ['3324 Cherry Run Rd, Washington, NC','3324 Cherry Run Rd','Washington','NC',''],
    ['317 Hall Ave Aurora NC 27806','317 Hall Ave','Aurora','NC','27806'],
    ['229 Plaza Ave, Waterbury, CT','229 Plaza Ave','Waterbury','CT',''],
  ];
  assert.strictEqual(forms.length, 15);
  for (const [input, street, city, state, zip] of forms) {
    const p = realie.parseAddress(realie.normalizeAddress(input));
    assert.deepStrictEqual([p.street, p.city, p.state, p.zip], [street, city, state, zip], input + ' -> ' + JSON.stringify(p));
    const d = dataApi.parseAddress(input);
    assert.strictEqual(d.city, city, 'data-api city ' + input + ' ' + JSON.stringify(d));
    assert.strictEqual(d.state, state, 'data-api state ' + input);
  }
  /* one house, every ZIP form, one cache identity */
  const k = realie.cacheKeyFor('6418 5th Ct S, Birmingham, AL, 35212');
  assert.strictEqual(k, realie.cacheKeyFor('6418 5th Ct S Birmingham AL'));
  assert.strictEqual(k, realie.cacheKeyFor('6418 5th Ct S, Birmingham, AL 35212'));
});
check('live15: wrong-parcel gate — zip/unit/directional-omission tolerated, city/directional conflict rejected', () => {
  const m = (prop, a) => realie.subjectMatchDetail(prop, realie.parseAddress(realie.normalizeAddress(a)));
  assert.ok(m({address:'6418 5TH COURT S',city:'Birmingham',state:'AL',zipCode:'35212'},'6418 5th Ct S, Birmingham, AL, 35212').ok);
  const zipOff = m({address:'6418 5th Ct',city:'Birmingham',state:'AL',zipCode:'35228'},'6418 5th Ct S, Birmingham, AL 35212');
  assert.ok(zipOff.ok && zipOff.zipMismatch, 'zip mismatch flagged, not fatal');
  assert.ok(!m({address:'6418 5th Ct N',city:'Birmingham',state:'AL',zipCode:'35212'},'6418 5th Ct S, Birmingham, AL 35212').ok, 'directional conflict rejects');
  assert.ok(m({address:'2105 N Meridian St',city:'Indianapolis',state:'IN',zipCode:'46202'},'2105 N Meridian St #100, Indianapolis, IN 46202').ok, 'unit omission same parcel');
  const wrongCity = m({address:'317 Hall Ave',city:'Greenville',state:'NC',zipCode:'27834'},'317 Hall Ave, Aurora, NC 27806');
  assert.ok(!wrongCity.ok && /city/.test(wrongCity.reasons.join(' ')), 'wrong city rejects with reason');
  const src = fs.readFileSync('netlify/functions/realie-comps.js','utf8');
  assert.ok(src.includes('subject retry variant=') && src.includes('wrong_parcel_rejected'), 'city-qualified retry before reject');
});
check('live15: 6418 outlier indication — median screen, outlier guard fires on 3-exact pool, reasons named', () => {
  for (const analyze of [dataApi.analyzeComps, realie.analyzeComps]) {
    const subj = { address:'6418 5th Ct S', beds:2, baths:1, sqft:750, propertyType:'Single Family' };
    const sale=(a,amt)=>({address:a,amount:amt,beds:2,baths:1,sqft:750,distance:0.3,date:recent,dateParts:null,ppsf:amt/750,arms:'Y',distanceVerifiedRadiusMi:2});
    const r = analyze(subj,[sale('1 A',90000),sale('2 B',95000),sale('3 C',180000),sale('4 D',190000),sale('5 Outlier',333600)],undefined,{allowFallback:true,widened:true,radiusMi:2,months:18});
    assert.strictEqual(r.indicationMethod,'median-outlier-screen', JSON.stringify(r.best.map(c=>c.amount)));
    assert.strictEqual(Math.round(r.indication),190000,'outlier may not drag indication by mean (mean would be 234533)');
    assert.ok(r.best.some(c=>(c.guardReasons||[]).some(g=>/outlier/.test(g))),'outlier guard named on 3-exact pool');
    assert.strictEqual(r.accuracy.solid,false);
    assert.ok(r.accuracy.solidReasons.length && /outlier|spread/.test(r.accuracy.solidReasons.join(' ')),'solid reasons: '+r.accuracy.solidReasons);
  }
});
check('live15: NOT SOLID always carries solidReasons (thin + fallback + spread)', () => {
  for (const analyze of [dataApi.analyzeComps, realie.analyzeComps]) {
    const subj={address:'x',beds:3,baths:1,sqft:1000,propertyType:'Single Family'};
    const sale=(a,amt,beds)=>({address:a,amount:amt,beds:beds||3,baths:1,sqft:1000,distance:0.3,date:recent,dateParts:null,ppsf:amt/1000,arms:'Y',distanceVerifiedRadiusMi:2});
    const thin=analyze(subj,[sale('1 A',100000)],undefined,{allowFallback:true,widened:true,radiusMi:2,months:18});
    assert.ok(thin.accuracy.solidReasons.some(x=>/only 1|need 3/.test(x)),JSON.stringify(thin.accuracy.solidReasons));
    const h=fs.readFileSync('index.html','utf8');
    assert.ok(h.includes('whyNotSolid') && h.includes('picked price spread') && h.includes('appraiser fallback set — not exact'));
  }
});

check('live15-2: stale panel cross-house ARV cleared; canonical same-house only', () => {
  const h=fs.readFileSync('index.html','utf8');
  assert.ok(h.includes('compLoadedIsCurrentHouse') && h.includes('previous house numbers cleared'));
  assert.ok(/function compCanonicalArvValue\(\)\{[\s\S]{0,300}if\(!compLoadedIsCurrentHouse\(\)\) return 0;/.test(h));
});
check('live15-2: no-ZIP street+city+state loads; ZIP optional', () => {
  const h=fs.readFileSync('index.html','utf8');
  assert.ok(h.includes('_hasCS') && h.includes('ZIP optional') && h.includes('parcel identity gate still applies'));
  assert.ok(!h.includes('Add the ZIP to search'));
});
check('live15-2: 2224 stale unscored — anchors never picks, snapshot v4 rejects unscored', () => {
  const h=fs.readFileSync('index.html','utf8');
  assert.ok(h.includes('unscored rows NEVER become picks') && h.includes('s.v !== 4') && h.includes('unscored picks never restore'));
  assert.ok(!/mergeCanonicalAnchorsToMap[\s\S]{0,900}compPicks\.push/.test(h));
});
check('live15-2: solid ARV reconciles to selected average/median, never withheld (521/Plum/Plantation)', () => {
  const h=fs.readFileSync('index.html','utf8');
  assert.ok(h.includes('function compSolidArv()') && h.includes('solid selected-set average') && h.includes('ARV basis:'));
  assert.ok(h.includes('solid set never withheld (Plantation)'));
  assert.ok(h.includes('Selected adjusted average'));
});
check('live15-2: condo sel0 — unit sqft not building sum, same-type screen both engines', () => {
  const m=realie.mapRealieSubject({propertyClassification:{condo:true},buildingInformation:{buildings:[{livingArea:900},{livingArea:900},{livingArea:900}]},roomInformation:{bedCount:2,fullBathCount:2},generalInformation:{numberOfUnits:24},propertyLocation:{addressFull:'1 Condo Way, Plantation, FL'}},{},'1 Condo Way');
  assert.strictEqual(m.subject.sqft,900,'condo unit sqft, not 2700 building sum');
  assert.strictEqual(m.subject.propertyType,'Condo');
  for(const analyze of [dataApi.analyzeComps,realie.analyzeComps]){
    const subj={address:'condo',beds:2,baths:2,sqft:900,propertyType:'Condo'};
    const sale=(a,amt,type)=>({address:a,amount:amt,beds:2,baths:2,sqft:900,distance:0.2,date:recent,dateParts:null,ppsf:amt/900,arms:'Y',propertyType:type,distanceVerifiedRadiusMi:2});
    const r=analyze(subj,[sale('1 C',150000,'Condo'),sale('2 C',152000,'Condo'),sale('3 C',148000,'Condo'),sale('4 House',300000,'Single Family')],undefined,{allowFallback:true,widened:true,radiusMi:2,months:18});
    assert.strictEqual(r.best.length,3,'condo best selected, not sel0');
    assert.ok(r.best.every(c=>c.propertyType==='Condo'&&c.solidExact),JSON.stringify(r.best.map(c=>[c.address,c.guardReasons])));
    assert.ok(r.excluded.some(e=>/property type mismatch/.test(e.reason)),'SFR excluded named');
  }
});

console.log(pass + ' pass, ' + fail + ' fail');
process.exit(fail ? 1 : 0);
