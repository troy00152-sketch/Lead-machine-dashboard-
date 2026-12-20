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
  assert.ok(h.includes('2026-12-19.2324-accuracy-rootfix'));
  assert.ok(h.includes('compAccuracyHtml') && h.includes('ccCompAccuracyMonitorV1') && h.includes('ccCompAccuracyLearningV1'));
  assert.ok(h.includes('formulas never auto-change'));
  assert.ok(h.includes('compMapShowMobileSheet'));
});

/* Dec 19 live root-fix: accuracy 55 both houses + solid 0 */
check('rootfix: realie cache v13 orphans pre-accuracy v12 bodies', () => {
  const r = require('./netlify/functions/realie-comps.js')._test;
  assert.ok(r.cacheKeyFor('3638 Hillside Ave').startsWith('v13:'));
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
  assert.ok(h.includes('s.v !== 2'));
});

console.log(pass + ' pass, ' + fail + ' fail');
process.exit(fail ? 1 : 0);
