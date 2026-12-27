// Regression tests for nationwide comps validation gates (local dev)
// Tests all 4 validation rules across gemini-comps.js, cc-comps-deterministic.js,
// realie-comps.js, property-intelligence.js, and comps-validation-gates.js,
// including the 3638 Hillside Ave, Indianapolis fixture.
// $0, no network, no deploy.
'use strict';
process.env.GATE_SECRET = process.env.GATE_SECRET || 'r13-comps-test-secret';
process.env.CC_COUNTY_LEGAL_OFF = '1';
process.env.CC_COUNTY_EVIDENCE_OFF = '1';
const __AUTH_EXP = String(Math.floor(Date.now() / 1000) + 3600);
const __AUTH = { cookie: 'lm_auth=' + __AUTH_EXP + '.' + require('crypto').createHmac('sha256', process.env.GATE_SECRET).update(__AUTH_EXP).digest('hex') };

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const gates = require('./netlify/functions/comps-validation-gates.js');
const gemini = require('./netlify/functions/gemini-comps.js');
const ccDet = require('./netlify/functions/cc-comps-deterministic.js');
const realie = require('./netlify/functions/realie-comps.js');

const G = gemini._test;
const R = realie._test;

// Load assets/property-intelligence.js in a minimal browser sandbox
function loadPI() {
  const code = fs.readFileSync(path.join(__dirname, 'assets/property-intelligence.js'), 'utf8');
  const win = { location: { href: 'http://localhost/' }, addEventListener: () => {} };
  const doc = { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {} };
  const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  const ctx = vm.createContext({ window: win, document: doc, localStorage: storage, sessionStorage: storage, console, Date, Math, Number, String, Array, Object, RegExp, JSON, isFinite, parseFloat, parseInt, setTimeout, clearTimeout });
  vm.runInContext(code, ctx);
  return win.PropertyIntelligence;
}
const PI = loadPI();

let passed = 0, failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('  ok  ' + name);
  } catch (err) {
    failed++;
    console.log('FAIL  ' + name + ' — ' + (err && err.message ? err.message : err));
  }
}

async function testAsync(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok  ' + name);
  } catch (err) {
    failed++;
    console.log('FAIL  ' + name + ' — ' + (err && err.message ? err.message : err));
  }
}

const RECENT_DATE = '2026-11-15';
const TODAY = { y: 2026, m: 12, d: 27 };

// Known Hillside fixture: 3638 Hillside Ave, Indianapolis, IN 46218
const HILLSIDE_SUBJECT = {
  address: '3638 Hillside Ave, Indianapolis, IN 46218',
  beds: 4,
  baths: 2,
  bathsAssumed: true,
  sqft: 754,
  countySqft: 1272,
  sqftAlternates: [
    { source: 'largest building', sqft: 754 },
    { source: 'total buildings (754 + 518)', sqft: 1272 },
  ],
  units: 2,
  propertyType: 'Multi-unit (2 units)',
};

const HILLSIDE_SALES = [
  {
    address: '3510 Hillside Ave, Indianapolis, IN 46218',
    amount: 67500,
    date: '2026-10-10',
    beds: 3,
    baths: 1,
    sqft: 950,
    distance: 0.3,
    sold: true,
    soldStatus: 'sold',
    source: 'Marion County Assessor',
    sourceUrl: 'https://example.test/sale1',
    propertyType: 'Single Family',
  },
  {
    address: '3542 Hillside Ave, Indianapolis, IN 46218',
    amount: 96000,
    date: '2026-11-01',
    beds: 3,
    baths: 1,
    sqft: 1000,
    distance: 0.4,
    sold: true,
    soldStatus: 'sold',
    source: 'Marion County Assessor',
    sourceUrl: 'https://example.test/sale2',
    propertyType: 'Single Family',
  },
  {
    address: '3601 Hillside Ave, Indianapolis, IN 46218',
    amount: 3000000,
    date: '2026-11-10',
    beds: 3,
    baths: 1,
    sqft: 1000,
    distance: 0.2,
    sold: true,
    soldStatus: 'sold',
    source: 'Marion County Assessor',
    sourceUrl: 'https://example.test/sale3',
    propertyType: 'Single Family',
  },
];

// Clean non-quarantined residential subject for testing comp-level gates & canonical math
const CLEAN_SUBJECT = {
  address: '100 Clean Oak St, Indianapolis, IN 46218',
  beds: 3,
  baths: 1,
  sqft: 1000,
  yearBuilt: 1965,
  propertyType: 'Single Family',
};

const CLEAN_SALES = [
  {
    address: '104 Clean Oak St, Indianapolis, IN 46218',
    amount: 90000,
    date: RECENT_DATE,
    beds: 3,
    baths: 1,
    sqft: 980,
    yearBuilt: 1964,
    distance: 0.2,
    sold: true,
    soldStatus: 'sold',
    source: 'County Deed',
    sourceUrl: 'https://example.test/c1',
    propertyType: 'Single Family',
  },
  {
    address: '112 Clean Oak St, Indianapolis, IN 46218',
    amount: 96000,
    date: RECENT_DATE,
    beds: 3,
    baths: 1,
    sqft: 1000,
    yearBuilt: 1966,
    distance: 0.3,
    sold: true,
    soldStatus: 'sold',
    source: 'County Deed',
    sourceUrl: 'https://example.test/c2',
    propertyType: 'Single Family',
  },
  {
    address: '120 Clean Oak St, Indianapolis, IN 46218',
    amount: 102000,
    date: RECENT_DATE,
    beds: 3,
    baths: 1,
    sqft: 1020,
    yearBuilt: 1965,
    distance: 0.4,
    sold: true,
    soldStatus: 'sold',
    source: 'County Deed',
    sourceUrl: 'https://example.test/c3',
    propertyType: 'Single Family',
  },
];

(async () => {
  console.log('=== Rule 1: Quarantined properties produce NO ARV ===');

  test('Hillside (gemini deterministicComps): QUARANTINE produces arv=null, quarantineHold=true, never guesses', () => {
    const det = G.deterministicComps(HILLSIDE_SUBJECT, HILLSIDE_SALES, 138187);
    assert.strictEqual(det.subjectVerification.verdict, 'QUARANTINE');
    assert.strictEqual(det.arv, null, 'Quarantined property must produce null ARV');
    assert.strictEqual(det.arvLow, null);
    assert.strictEqual(det.arvHigh, null);
    assert.strictEqual(det.quarantined, true);
    assert.strictEqual(det.quarantineHold, true);
    assert.strictEqual(det.stampable, false);
    assert.strictEqual(det.doNotStamp, true);
    assert.strictEqual(det.best3.length, 0);
  });

  test('Hillside (cc-comps-deterministic): QUARANTINE / sqft conflict produces arv=null, mao=null', () => {
    const res = ccDet.deterministicRefactor(HILLSIDE_SUBJECT, HILLSIDE_SALES, { now: Date.parse('2026-12-27T12:00:00Z') });
    assert.strictEqual(res.quarantined, true);
    assert.strictEqual(res.arv, null);
    assert.strictEqual(res.mao, null);
    assert.strictEqual(res.approvedEligible, false);
    assert.strictEqual(res.manualReviewOnly, true);
  });

  test('Hillside (realie analyzeComps): QUARANTINE produces indication=null, best=[]', () => {
    const res = R.analyzeComps(HILLSIDE_SUBJECT, HILLSIDE_SALES.map(c => Object.assign({}, c, { ppsf: c.amount / c.sqft })), TODAY);
    assert.strictEqual(res.subjectVerification.verdict, 'QUARANTINE');
    assert.strictEqual(res.quarantined, true);
    assert.strictEqual(res.indication, null);
    assert.strictEqual(res.best.length, 0);
  });

  test('Hillside (property-intelligence evaluate): QUARANTINE produces range=null, anchors=[]', () => {
    const ev = PI.evaluate({
      property: HILLSIDE_SUBJECT,
      comps: {
        subjectVerification: { verdict: 'QUARANTINE', reasons: ['conflicting sqft 754 vs 1272'] },
        indication: 138187,
        best: HILLSIDE_SALES,
      },
    });
    assert.strictEqual(ev.quarantined, true);
    assert.strictEqual(ev.range, null);
    assert.strictEqual(ev.anchors.length, 0);
  });

  await testAsync('Hillside (gemini exports.handler): returns arv=null, mao=null, lao=null, quarantined=true', async () => {
    G.setCacheStore({ get: async () => null, set: async () => {} });
    const oldKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    const resp = await gemini.handler({
      httpMethod: 'POST',
      headers: __AUTH,
      body: JSON.stringify({
        subject: HILLSIDE_SUBJECT,
        sales: HILLSIDE_SALES,
        systemArv: 138187,
      }),
    });
    assert.strictEqual(resp.statusCode, 200);
    const body = JSON.parse(resp.body);
    assert.strictEqual(body.subjectVerification.verdict, 'QUARANTINE');
    assert.strictEqual(body.arv, null, 'Handler must return null ARV for quarantined property');
    assert.strictEqual(body.mao, null);
    assert.strictEqual(body.lao, null);
    assert.strictEqual(body.quarantineHold, true);
    assert.strictEqual(body.stampable, false);
    if (oldKey) process.env.GEMINI_API_KEY = oldKey;
  });

  console.log('\n=== Rule 2: Square footage conflicts — largest discrepancy kills comp or forces manual review, no averaging ===');

  test('evaluateSqftConflict: Hillside 754 vs 1,272 detects 518 sqft (69%) conflict, never averages to 1,013', () => {
    const c = gates.evaluateSqftConflict(HILLSIDE_SUBJECT);
    assert.strictEqual(c.hasConflict, true);
    assert.strictEqual(c.minSqft, 754);
    assert.strictEqual(c.maxSqft, 1272);
    assert.strictEqual(c.largestDiscrepancySqft, 518);
    assert.ok(c.largestDiscrepancyPct > 0.68 && c.largestDiscrepancyPct < 0.69);
    assert.ok(/no averaging/i.test(c.reason));
  });

  test('Subject sqft conflict (general SFR, 800 vs 1,300 sqft): forces QUARANTINE / manual review, no ARV, no averaging', () => {
    const conflictSubj = Object.assign({}, CLEAN_SUBJECT, { sqft: 800, countySqft: 1300 });
    const det = G.deterministicComps(conflictSubj, CLEAN_SALES);
    assert.strictEqual(det.subjectVerification.verdict, 'QUARANTINE');
    assert.strictEqual(det.subjectVerification.fields.sqft.status, 'conflicting');
    assert.strictEqual(det.arv, null);
    assert.strictEqual(det.manualReviewRequired, true);
  });

  test('Comp sqft conflict (comp has 754 vs 1,272 sqft): kills the comp in gemini compQualification, cc-comps-deterministic, and realie analyzeComps', () => {
    const badComp = Object.assign({}, CLEAN_SALES[0], {
      address: '199 Conflict Sqft Ln, Indianapolis, IN 46218',
      sqft: 754,
      countySqft: 1272,
    });
    const qual = G.compQualification(CLEAN_SUBJECT, badComp);
    assert.strictEqual(qual.status, 'rejected');
    assert.ok(qual.reasons.some(r => /sqft conflict/i.test(r)));

    const detR = ccDet.deterministicRefactor(CLEAN_SUBJECT, [badComp].concat(CLEAN_SALES), { now: Date.parse('2026-12-27T12:00:00Z') });
    assert.ok(detR.rejected.some(r => r.address === badComp.address && r.reasons.some(x => /sqft conflict/i.test(x))));
    assert.ok(!detR.surviving.some(r => r.address === badComp.address));

    const realieRes = R.analyzeComps(CLEAN_SUBJECT, [badComp].concat(CLEAN_SALES).map(c => Object.assign({}, c, { ppsf: c.amount / c.sqft })), TODAY);
    assert.ok(realieRes.excluded.some(e => e.comp.address === badComp.address && /sqft conflict/i.test(e.reason)));
    assert.ok(!realieRes.best.some(b => b.address === badComp.address));
  });

  console.log('\n=== Rule 3: Price-per-square-foot sanity band rejects outlier comps before ARV math ===');

  test('Hillside $3,000,000 comp next to $67,500 and $96,000: rejected by ppsfSanityBand before ARV math', () => {
    const band = gates.ppsfSanityBand(HILLSIDE_SALES);
    assert.strictEqual(band.rejected.length, 1);
    assert.strictEqual(band.rejected[0].comp.amount, 3000000);
    assert.strictEqual(band.kept.length, 2);
    assert.deepStrictEqual(band.kept.map(c => c.amount).sort((a, b) => a - b), [67500, 96000]);
  });

  test('Relative PPSF outlier ($1,000/sqft next to $67.50 & $96/sqft): rejected even when under absolute ceiling', () => {
    const mixed = [
      { address: 'A', amount: 67500, sqft: 1000 },
      { address: 'B', amount: 96000, sqft: 1000 },
      { address: 'C', amount: 1000000, sqft: 1000 }, // $1,000/sqft
    ];
    const band = gates.ppsfSanityBand(mixed);
    assert.strictEqual(band.rejected.length, 1);
    assert.strictEqual(band.rejected[0].comp.address, 'C');
    assert.strictEqual(band.kept.length, 2);
  });

  test('$3,000,000 outlier rejected in gemini deterministicComps BEFORE ARV math (never inflates ARV)', () => {
    const poolWithOutlier = CLEAN_SALES.concat([HILLSIDE_SALES[2]]);
    const detClean = G.deterministicComps(CLEAN_SUBJECT, CLEAN_SALES);
    const detWithOutlier = G.deterministicComps(CLEAN_SUBJECT, poolWithOutlier);
    assert.strictEqual(detWithOutlier.arv, detClean.arv, '$3M outlier must not alter ARV');
    assert.ok(!detWithOutlier.best3.some(b => b.amount === 3000000));
  });

  test('$3,000,000 outlier rejected in cc-comps-deterministic BEFORE bimodal distress floor (normal $67.5k/$96k comps survive)', () => {
    const poolWith3M = [
      Object.assign({}, HILLSIDE_SALES[0], { yearBuilt: 1965 }),
      Object.assign({}, HILLSIDE_SALES[1], { yearBuilt: 1965 }),
      Object.assign({}, HILLSIDE_SALES[2], { yearBuilt: 1965 }),
    ];
    const res = ccDet.deterministicRefactor(CLEAN_SUBJECT, poolWith3M, { now: Date.parse('2026-12-27T12:00:00Z') });
    assert.ok(!res.surviving.some(r => r.amount === 3000000), '$3M comp must be rejected');
    assert.strictEqual(res.surviving.length, 2, 'Both $67.5k and $96k comps must survive');
    assert.ok(res.arv > 60000 && res.arv < 110000, 'ARV must stay in $60k-$110k neighborhood band, got ' + res.arv);
  });

  test('$3,000,000 outlier rejected in realie analyzeComps BEFORE ARV math', () => {
    const poolWith3M = CLEAN_SALES.concat([HILLSIDE_SALES[2]]).map(c => Object.assign({}, c, { ppsf: c.amount / c.sqft }));
    const res = R.analyzeComps(CLEAN_SUBJECT, poolWith3M, TODAY);
    assert.ok(res.excluded.some(e => e.comp.amount === 3000000 && /PPSF sanity band/i.test(e.reason)));
    assert.ok(!res.best.some(b => b.amount === 3000000));
    assert.ok(res.indication > 85000 && res.indication < 105000, 'Realie indication unaffected by $3M outlier, got ' + res.indication);
  });

  console.log('\n=== Rule 4: Assumed fields like baths come from county records or are marked unknown, never inferred ===');

  test('Missing baths without county record: marked unknown (null) in gemini, realie, and property-intelligence (never inferred as 1)', () => {
    const noBathSubj = { address: '200 No Bath St, Indianapolis, IN 46218', beds: 3, baths: null, sqft: 1100, propertyType: 'Single Family' };
    const san = gates.sanitizeAssumedFields(noBathSubj);
    assert.strictEqual(san.baths, null);
    assert.strictEqual(san.bathsAssumed, false);
    assert.strictEqual(san.bathsUnknown, true);

    const gVer = G.subjectVerificationFor(noBathSubj);
    assert.strictEqual(gVer.fields.baths.value, null);
    assert.strictEqual(gVer.fields.baths.status, 'unknown');

    const rVer = R.subjectVerificationFor(noBathSubj, TODAY);
    assert.strictEqual(rVer.fields.baths.value, null);
    assert.strictEqual(rVer.fields.baths.status, 'unknown');

    const piEv = PI.evaluate({ property: noBathSubj, comps: { best: [] } });
    assert.strictEqual(piEv.subject.baths, null);
    assert.strictEqual(piEv.subject.bathsAssumed, false);
    assert.strictEqual(piEv.subject.bathsUnknown, true);
  });

  test('Assumed baths (bathsAssumed: true, e.g. Hillside): stripped to unknown (null) unless county record provides it', () => {
    const gVer = G.subjectVerificationFor(HILLSIDE_SUBJECT);
    assert.strictEqual(gVer.fields.baths.value, null);
    assert.strictEqual(gVer.fields.baths.status, 'unknown');

    const withCounty = Object.assign({}, { address: '200 County Bath St, Indianapolis, IN 46218', beds: 3, baths: null, countyBaths: 2, sqft: 1100, propertyType: 'Single Family' });
    const gVerCounty = G.subjectVerificationFor(withCounty);
    assert.strictEqual(gVerCounty.fields.baths.value, 2);
    assert.strictEqual(gVerCounty.fields.baths.status, 'verified');
  });

  console.log('\n=== Canonical Comps Math & Local Edit Preservation ===');

  test('Canonical offerMath / tierFor untouched (golden 2224 & Hillside formulas)', () => {
    assert.strictEqual(G.tierFor(110900), 0.70);
    assert.deepStrictEqual([G.offerMath(110900, 30000).mao, G.offerMath(110900, 30000).lao], [56630, 39641]);
    assert.strictEqual(G.tierFor(138187), 0.80);
    assert.deepStrictEqual([G.offerMath(138187, 30000).mao, G.offerMath(138187, 30000).lao], [86550, 60585]);
  });

  test('Clean non-quarantined property with 3 valid comps still computes canonical ARV/MAO/LAO normally', () => {
    const det = G.deterministicComps(CLEAN_SUBJECT, CLEAN_SALES);
    assert.strictEqual(det.subjectVerification.verdict, 'PASS');
    assert.ok(det.arv > 90000 && det.arv <= 102000, 'Expected canonical ARV in $90k-$102k, got ' + det.arv);
    assert.strictEqual(det.best3.length, 3);
    assert.strictEqual(det.quarantined, undefined);
  });

  test('closing-tracker.html local edit (Title order is off for test deals.) is preserved', () => {
    const html = fs.readFileSync(path.join(__dirname, 'closing-tracker.html'), 'utf8');
    assert.ok(html.includes('Title order is off for test deals.'), 'closing-tracker.html local edit missing!');
  });

  console.log('\ncomps-validation-gates-regression: ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed > 0 ? 1 : 0);
})();
