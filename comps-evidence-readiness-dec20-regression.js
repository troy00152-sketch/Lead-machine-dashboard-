/* Dec 20 NEXT BUILD 0032 evidence reliability + underwriting
   readiness (staged, NOT deployed): feed-failure safety, readiness
   gate before APPROVED, expanded accuracy, false-SOLID = 0. */
'use strict';
const assert = require('assert'), fs = require('fs');
const html = fs.readFileSync(__dirname + '/index.html', 'utf8');
let pass = 0, fail = 0;
const check = (n, f) => { try { f(); pass++; console.log('ok - ' + n); } catch (e) { fail++; console.log('FAIL - ' + n + ': ' + e.message); } };

check('stamp 0032 staged, Realie disconnected wording kept', () => {
  assert.ok(html.includes("window.CC_BUILD_STAMP = '2026-12-20.0032-evidence-readiness'"));
  assert.ok(!/fetch\([^)]*realie-comps/.test(html), 'zero Realie fetch');
});
/* Extract pure evaluators from shipped index.html */
const a = html.indexOf('var COMP_EVIDENCE_STALE_DAYS');
const b = html.indexOf('function compEvidenceState()');
assert.ok(a > 0 && b > a, 'evaluators present');
const { compEvidenceEvaluate, compReadinessEvaluate } =
  new Function(html.slice(a, b) + '; return { compEvidenceEvaluate, compReadinessEvaluate };')();
const NOW = '2026-12-20T12:00:00Z';
const okSrc = d => ({ status: 'ok', retrievedAt: d || '2026-12-20' });

check('feed failure: unavailable shows last success, blocks allCurrent', () => {
  const ev = compEvidenceEvaluate({ county: { status: 'unavailable', lastSuccessAt: '2026-12-18' }, listing: okSrc(), owned: okSrc() }, NOW);
  assert.strictEqual(ev.county.state, 'unavailable');
  assert.strictEqual(ev.county.lastSuccessAt, '2026-12-18');
  assert.strictEqual(ev.allCurrent, false);
  assert.strictEqual(ev.listing.state, 'current', 'sources independent');
});
check('feed failure: stale county/listing flagged, never current', () => {
  const ev = compEvidenceEvaluate({ county: okSrc('2026-10-01'), listing: okSrc('2026-12-01'), owned: okSrc() }, NOW);
  assert.strictEqual(ev.county.state, 'stale'); assert.strictEqual(ev.county.stale, true);
  assert.strictEqual(ev.listing.state, 'stale', 'listing stale >7d');
  assert.strictEqual(ev.owned.state, 'current');
});
check('feed failure: unchecked/no-date never current', () => {
  const ev = compEvidenceEvaluate({}, NOW);
  assert.strictEqual(ev.allCurrent, false);
  assert.strictEqual(ev.county.state, 'unchecked');
  assert.strictEqual(ev.county.lastSuccessAt, null);
});
const F = st => ({ beds:{status:st}, baths:{status:st}, sqft:{status:st}, propertyType:{status:st}, units:{status:st}, manufactured:{status:st} });
const full = () => ({ identity: true, fields: F('verified'), gateVerdict: 'PASS', solid: true, fallback: false,
  audit: { selected: 3, rejected: 5, complete: true }, listing: { checked: true, listed: false },
  condition: { known: true }, evidence: compEvidenceEvaluate({ county: okSrc(), listing: okSrc(), owned: okSrc() }, NOW) });
check('readiness: complete evidence = APPROVED-READY', () => {
  const r = compReadinessEvaluate(full());
  assert.strictEqual(r.ready, true, JSON.stringify(r.missing));
  assert.strictEqual(r.checks.length, 14);
});
for (const [name, mutate] of [
  ['identity missing', i => i.identity = false],
  ['assumed baths', i => i.fields.baths.status = 'assumed'],
  ['missing sqft', i => i.fields.sqft.status = 'missing'],
  ['type missing', i => i.fields.propertyType.status = 'missing'],
  ['units missing', i => i.fields.units.status = 'missing'],
  ['manufactured unknown', i => i.fields.manufactured.status = 'missing'],
  ['not SOLID', i => i.solid = false],
  ['fallback', i => i.fallback = true],
  ['no audit trail', i => i.audit = null],
  ['listing unchecked', i => i.listing.checked = false],
  ['listed', i => i.listing.listed = true],
  ['condition unknown', i => i.condition.known = false],
  ['county unavailable', i => i.evidence = compEvidenceEvaluate({ county:{status:'unavailable',lastSuccessAt:'2026-12-19'}, listing:okSrc(), owned:okSrc() }, NOW)],
  ['listing stale', i => i.evidence = compEvidenceEvaluate({ county:okSrc(), listing:okSrc('2026-12-01'), owned:okSrc() }, NOW)],
  ['owned unchecked', i => i.evidence = compEvidenceEvaluate({ county:okSrc(), listing:okSrc() }, NOW)],
]) check('readiness blocks APPROVED: ' + name, () => {
  const i = full(); mutate(i);
  const r = compReadinessEvaluate(i);
  assert.strictEqual(r.ready, false); assert.ok(r.missing.length >= 1);
});
check('readiness: conflicting sqft = QUARANTINE', () => {
  const i = full(); i.fields.sqft.status = 'conflicting';
  assert.strictEqual(compReadinessEvaluate(i).verdict, 'QUARANTINE');
});
check('labels: Screen vs Approved ARV/MAO distinct in shipped code', () => {
  assert.ok(html.includes("'Approved ARV'") && html.includes('Screen ARV (not approved)'));
  assert.ok(html.includes("'Approved MAO'") && html.includes('Screen MAO (not approved)'));
  assert.ok(html.includes('compUnderwritingReadiness(solid).ready'), 'approval gated on readiness');
  assert.ok(html.includes('STALE evidence, not current') && html.includes('last successful retrieval'));
});

/* Expanded accuracy across states/types via both engines.
   Fixture pools, not claimed sales. False-SOLID target ZERO. */
const R = require('./netlify/functions/realie-comps.js')._test;
const D = require('./netlify/functions/data-api.js')._test;
const recent = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
const sale = (a, amt, beds, baths, sf, type, units, dist) => ({ address: a, amount: amt, beds, baths, sqft: sf,
  distance: dist == null ? 0.3 : dist, date: recent, dateParts: null, ppsf: amt / sf, propertyType: type || 'Single Family', units: units != null ? units : null, arms: 'Y' });
const clean = (amt, beds, baths, sf, type, units) => [sale('a', amt, beds, baths, sf, type, units), sale('b', amt * 1.02, beds, baths, sf + 20, type, units), sale('c', amt * 0.98, beds, baths, sf - 20, type, units)];
const OPTS = { allowFallback: true, widened: true, radiusMi: 2, months: 18 };
const CASES = [
  ['IN clean SFR (active)', { beds:3,baths:1,sqft:1200,propertyType:'Single Family' }, clean(140000,3,1,1200), true],
  ['FL clean SFR (active)', { beds:3,baths:2,sqft:1800,propertyType:'Single Family' }, clean(487500,3,2,1800), true],
  ['NC clean SFR', { beds:3,baths:2,sqft:1600,propertyType:'Single Family' }, clean(198000,3,2,1600), true],
  ['AL clean SFR', { beds:3,baths:1.5,sqft:988,propertyType:'Single Family' }, clean(52000,3,1.5,988), true],
  ['CT clean SFR', { beds:4,baths:2,sqft:2000,propertyType:'Single Family' }, clean(300000,4,2,2000), true],
  ['OH clean SFR', { beds:3,baths:1,sqft:1100,propertyType:'Single Family' }, clean(120000,3,1,1100), true],
  ['manufactured w/ SFR comps', { beds:3,baths:2,sqft:1000,propertyType:'Manufactured Home' }, clean(150000,3,2,1000), false],
  ['manufactured w/ manufactured comps', { beds:3,baths:2,sqft:1000,propertyType:'Manufactured Home' }, clean(60000,3,2,1000,'Manufactured Home'), true],
  ['duplex w/ SFR comps', { beds:4,baths:2,sqft:1600,propertyType:'Duplex',units:2 }, clean(200000,4,2,1600), false],
  ['multi w/ SFR comps', { beds:6,baths:3,sqft:2400,propertyType:'Multi-unit',units:3 }, clean(300000,6,3,2400), false],
  ['condo w/ SFR comps', { beds:2,baths:2,sqft:1000,propertyType:'Condo' }, clean(200000,2,2,1000), false],
  ['missing beds/baths', { beds:null,baths:null,sqft:null,propertyType:'' }, clean(150000,3,1,1200), false],
  ['assumed baths', { beds:3,baths:null,sqft:1200,propertyType:'Single Family' }, clean(140000,3,1,1200), false],
  ['conflicting sqft', { beds:4,baths:2,sqft:754,propertyType:'Multi-unit',units:2,sqftAlternates:[{sqft:754},{sqft:518}] }, clean(138000,4,2,1272,'Multi-unit',2), false],
  ['distressed outlier in set', { beds:3,baths:1,sqft:1200,propertyType:'Single Family' }, [sale('a',40000,3,1,1200),sale('b',145000,3,1,1210),sale('c',142000,3,1,1190)], false],
  ['thin market 1 comp', { beds:3,baths:1,sqft:1200,propertyType:'Single Family' }, [sale('a',140000,3,1,1200)], false],
  ['thin market 2 comps', { beds:3,baths:1,sqft:1200,propertyType:'Single Family' }, clean(140000,3,1,1200).slice(0,2), false],
  ['far comps only', { beds:3,baths:1,sqft:1200,propertyType:'Single Family' }, clean(140000,3,1,1200).map(x => ({...x, distance: 5})), false],
  ['oversize comps only', { beds:3,baths:1,sqft:900,propertyType:'Single Family' }, clean(200000,3,1,2000), false],
];
let falseSolid = 0, solidCount = 0;
for (const [ename, analyze] of [['realie-engine', R.analyzeComps], ['data-api-engine', D.analyzeComps]]) {
  for (const [name, subj0, sales, expectSolid] of CASES) {
    check(ename + ' expanded: ' + name, () => {
      const subj = Object.assign({ address: name, factSource: 'county record (fixture)', retrievedAt: '2026-12-20' }, subj0);
      const r = analyze(subj, sales.map(x => Object.assign({}, x)), undefined, OPTS);
      if (r.accuracy.solid) solidCount++;
      if (r.accuracy.solid && !expectSolid) falseSolid++;
      assert.strictEqual(r.accuracy.solid, expectSolid, name + ' solid=' + r.accuracy.solid + ' verdict=' + r.accuracy.verdict);
      assert.ok(r.auditTrail && r.auditTrail.counts, 'audit trail present');
    });
  }
}
check('FALSE-SOLID = 0 across expanded suite', () => assert.strictEqual(falseSolid, 0, 'falseSolid=' + falseSolid));
console.log('\n' + pass + ' pass / ' + fail + ' fail · SOLID ' + solidCount + ' · FALSE-SOLID ' + falseSolid);
process.exit(fail ? 1 : 0);
