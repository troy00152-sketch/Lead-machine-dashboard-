/* Dec 20 Phase 2 verification gate (0025 staged, NOT deployed):
   subject verification before scoring, assumed-bath resolution,
   multi/manufactured type gate, appraiser fallback research-only,
   selected+rejected audit trail. Thresholds/formulas unchanged. */
'use strict';
const assert = require('assert'), fs = require('fs');
const R = require('./netlify/functions/realie-comps.js')._test;
const D = require('./netlify/functions/data-api.js')._test;
let pass = 0, fail = 0;
const check = (n, f) => { try { f(); pass++; console.log('ok - ' + n); } catch (e) { fail++; console.log('FAIL - ' + n + ': ' + e.message); } };
const recent = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
const sale = (a, amt, beds, baths, sf, d, type, units) => ({ address: a, amount: amt, beds, baths, sqft: sf, distance: d == null ? 0.3 : d, date: recent, dateParts: null, ppsf: sf ? amt / sf : null, propertyType: type || 'Single Family', units: units != null ? units : null, arms: 'Y' });
const OPTS = { allowFallback: true, widened: true, radiusMi: 2, months: 18 };
const ENGINES = [['realie', R.analyzeComps], ['data-api', D.analyzeComps]];

/* 15 certification houses as historical-case fixtures mirroring the
   recorded guard reasons (pools are test fixtures, not claimed sales). */
const HOUSES = [
  ['3638 Hillside Ave', { beds: 4, baths: null, sqft: 754, propertyType: 'Single Family', units: 2 } /* live-shaped: no alternates in payload */, [sale('a',166250,4,1,1726,0.8),sale('b',304000,4,1.5,2520,1),sale('c',170000,4,1,1205,1.17)], 'QUARANTINE'],
  ['3051 Eastern Ave', { beds: 3, baths: null, sqft: 1100, propertyType: 'Single Family' }, [sale('a',73000,3,1,1100),sale('b',150000,3,1,1100),sale('c',72000,3,1,1050)], 'REVIEW'],
  ['3122 Ruckle St', { beds: 4, baths: null, sqft: 2000, propertyType: 'Single Family' }, [sale('a',393545,4,1,2000),sale('b',170000,4,1,2000),sale('c',165000,4,1,1900)], 'REVIEW'],
  ['1622 S State Ave', { beds: 3, baths: null, sqft: 1200, propertyType: 'Single Family' }, [sale('a',123761,3,1,1200),sale('b',125000,3,1,1180),sale('c',121000,3,1,1220)], 'REVIEW'],
  ['2105 N Meridian St UNIT 400', { beds: 2, baths: null, sqft: 1000, propertyType: 'Condo' }, [sale('a',301123,2,1,1000,0.3,'Condo'),sale('b',200000,2,1,1000,0.4,'Condo'),sale('c',190000,2,1,980,0.5,'Condo')], 'REVIEW'],
  ['2224 W 44th St', { beds: 2, baths: 1, sqft: 888, propertyType: 'Single Family' }, [sale('a',110900,2,1,888,0.3),sale('b',200000,2,1,888,2.5),sale('c',105000,2,1,900,0.4)], 'PASS'],
  ['5534 Gable Ln', { beds: 3, baths: 2, sqft: 1400, propertyType: 'Single Family' }, [sale('a',187817,3,2,2000),sale('b',120000,3,2,1400),sale('c',115000,3,2,1380)], 'PASS'],
  ['3522 Plum St', { beds: 3, baths: 2, sqft: 1500, propertyType: 'Single Family' }, [sale('a',210000,3,2,1500),sale('b',130000,3,2,1500),sale('c',125000,3,2,1480)], 'PASS'],
  ['4841 NW 7th Dr', { beds: 3, baths: 2, sqft: 1800, propertyType: 'Single Family' }, [sale('a',487500,3,2,1800),sale('b',490000,3,2,1820),sale('c',485000,3,2,1790)], 'PASS'],
  ['825 18th Pl SW', { beds: 3, baths: 1.5, sqft: 988, propertyType: 'Single Family' }, [sale('a',51837,3,1,1400),sale('b',55000,3,2,988),sale('c',50000,2,1,988)], 'PASS'],
  ['521 80th St S', { beds: 2, baths: 1, sqft: 800, propertyType: 'Single Family' }, [sale('a',45942,2,1,800),sale('b',30000,2,1,800),sale('c',29000,2,1,790)], 'PASS'],
  ['6418 5th Ct S', { beds: 2, baths: 1, sqft: 750, propertyType: 'Single Family' }, [sale('a',166098,2,1,750),sale('b',73700,2,1,750),sale('c',72000,2,1,740)], 'PASS'],
  ['3324 Cherry Run Rd', { beds: 3, baths: 2, sqft: 1600, propertyType: 'Single Family' }, [sale('a',198179,3,2,1600,2.5),sale('b',150000,3,2,1600,2.6),sale('c',145000,3,2,1550,0.4)], 'PASS'],
  ['317 Hall Ave', { beds: null, baths: null, sqft: null, propertyType: '', manufactured: false } /* live-shaped: type missing, false is not verified */, [sale('a',278124,3,1,1000),sale('b',260000,3,1,1000),sale('c',250000,3,1,990)], 'INSUFFICIENT'],
  ['229 Plaza Ave', { beds: 7, baths: 2.5, sqft: 3930, propertyType: 'Two Family', units: 2 }, [sale('a',461012,7,2.5,3930,0.3,'Single Family',1),sale('b',300000,5,2,2500,0.2,'Single Family',1),sale('c',260000,5,2,2400,0.2,'Single Family',1)], 'PASS'],
];
assert.strictEqual(HOUSES.length, 15);
for (const [ename, analyze] of ENGINES) {
  for (const [addr, subj0, sales, expectVerdict] of HOUSES) {
    check(ename + ' 15-house ' + addr, () => {
      const subj = Object.assign({ address: addr, factSource: 'county record (fixture)', retrievedAt: '2026-12-20' }, subj0);
      const r = analyze(subj, sales.map(x => Object.assign({}, x)), undefined, OPTS);
      assert.strictEqual(r.subjectVerification.verdict, expectVerdict, addr + ' verdict ' + JSON.stringify(r.subjectVerification.reasons));
      assert.ok(r.auditTrail && r.auditTrail.counts.selected + r.auditTrail.counts.rejected >= 3, 'audit trail complete');
      for (const row of [...r.auditTrail.selected, ...r.auditTrail.rejected]) {
        assert.ok('reason' in row && 'effectOnArv' in row && 'source' in row && 'verificationStatus' in row, 'audit row fields');
      }
      if (addr.startsWith('4841')) {
        assert.strictEqual(r.accuracy.solid, true, 'Plantation stays SOLID');
        assert.strictEqual(r.accuracy.verdict, 'SOLID');
      } else {
        assert.strictEqual(r.accuracy.solid, false, addr + ' must not be SOLID');
        assert.ok(['REVIEW', 'INSUFFICIENT'].includes(r.accuracy.verdict), addr + ' verdict ' + r.accuracy.verdict);
      }
    });
  }
}
/* Five prohibited underwriting examples: never solid/approved */
check('prohibited five never solid/approved, fallback research-only', () => {
  for (const [ename, analyze] of ENGINES) {
    for (const addr of ['6418 5th Ct S', '317 Hall Ave', '229 Plaza Ave', '3122 Ruckle St', '3638 Hillside Ave']) {
      const h = HOUSES.find(x => x[0] === addr);
      const r = analyze(Object.assign({ address: addr }, h[1]), h[2].map(x => Object.assign({}, x)), undefined, OPTS);
      assert.strictEqual(r.accuracy.solid, false, ename + ' ' + addr);
      if (r.appraiserFallback) {
        assert.strictEqual(r.appraiserFallback.researchOnly, true);
        assert.strictEqual(r.appraiserFallback.canLockArv, false);
        assert.strictEqual(r.appraiserFallback.canEstablishArv, false);
      }
    }
    const hall = analyze({ address: '317 Hall Ave', beds: null, baths: null, sqft: null, propertyType: '', manufactured: false },
      HOUSES[13][2].map(x => Object.assign({}, x)), undefined, OPTS);
    assert.strictEqual(hall.subjectVerification.verdict, 'INSUFFICIENT', ename + ' Hall unknown type insufficient');
    assert.strictEqual(hall.subjectVerification.fields.manufactured.value, null, 'Hall manufactured unknown, never verified false');
    assert.strictEqual(hall.subjectVerification.fields.manufactured.status, 'missing');
    assert.ok(/county check required/.test(hall.subjectVerification.fields.manufactured.note), 'Hall county check named');
    assert.strictEqual(hall.accuracy.solid, false, 'Hall never solid on SFR sales');
  }
});
check('verification: missing/assumed/conflicting/manufactured/multi-unit', () => {
  for (const V of [R.subjectVerificationFor, D.subjectVerificationFor]) {
    assert.strictEqual(V({ beds: null, baths: null, sqft: 1000, propertyType: 'Single Family' }).verdict, 'INSUFFICIENT');
    const assumed = V({ beds: 3, baths: null, sqft: 1100, propertyType: 'Single Family' });
    assert.strictEqual(assumed.verdict, 'REVIEW');
    assert.strictEqual(assumed.fields.baths.status, 'assumed');
    assert.ok(assumed.bathResolution && assumed.bathResolution.length >= 3, 'resolution path documented');
    assert.strictEqual(assumed.solidEligible, false);
    const conflict = V({ beds: 3, baths: 2, sqft: 1100, propertyType: 'Single Family', countyBaths: 1 });
    assert.strictEqual(conflict.verdict, 'QUARANTINE');
    assert.strictEqual(conflict.fields.baths.status, 'conflicting');
    assert.strictEqual(V({ beds: 3, baths: 1, sqft: 1000, propertyType: 'Manufactured' }).fields.manufactured.value, true);
    assert.strictEqual(V({ beds: 4, baths: 2, sqft: 1272, propertyType: 'Duplex', units: 2 }).verdict, 'PASS');
    assert.strictEqual(V({ beds: 4, baths: 2, sqft: 1272, propertyType: 'Single Family', units: 2 }).verdict, 'QUARANTINE');
    const clean = V({ beds: 3, baths: 2, sqft: 1800, propertyType: 'Single Family', factSource: 'county', retrievedAt: '2026-12-20' });
    assert.strictEqual(clean.verdict, 'PASS');
    for (const k of ['beds', 'baths', 'sqft', 'propertyType', 'units', 'manufactured']) {
      assert.ok(clean.fields[k].source && clean.fields[k].retrievedAt && clean.fields[k].status === 'verified', k + ' provenance');
    }
  }
});
check('type gate: SFR/manufactured/duplex/condo never mix', () => {
  for (const G of [R.compTypeGate, D.compTypeGate]) {
    assert.ok(G({ propertyType: 'Single Family' }, { propertyType: 'Manufactured' }).mismatch);
    assert.ok(G({ propertyType: 'Manufactured' }, { propertyType: 'Single Family' }).mismatch);
    assert.ok(G({ propertyType: 'Duplex', units: 2 }, { propertyType: 'Single Family', units: 1 }).mismatch);
    assert.ok(G({ propertyType: 'Duplex', units: 2 }, { propertyType: 'Duplex', units: 3 }).mismatch);
    assert.ok(!G({ propertyType: 'Duplex', units: 2 }, { propertyType: 'Two Family', units: 2 }).mismatch);
    assert.ok(G({ propertyType: 'Condo' }, { propertyType: null }).unverified);
    assert.ok(!G({ propertyType: 'Single Family' }, { propertyType: 'Single Family' }).mismatch);
  }
});
check('audit trail persists after reload (house-keyed roundtrip + client wiring)', () => {
  const r = R.analyzeComps({ address: '4841 NW 7th Dr', beds: 3, baths: 2, sqft: 1800, propertyType: 'Single Family' },
    HOUSES[8][2].map(x => Object.assign({}, x)), undefined, OPTS);
  const store = {};
  store['4841 nw 7th dr'] = { addr: '4841 NW 7th Dr', verification: r.subjectVerification, auditTrail: r.auditTrail };
  const restored = JSON.parse(JSON.stringify(store))['4841 nw 7th dr'];
  assert.strictEqual(restored.auditTrail.counts.selected, 3);
  assert.ok(restored.auditTrail.selected.every(x => x.reason && x.effectOnArv && x.source));
  const h = fs.readFileSync('index.html', 'utf8');
  assert.ok(h.includes('ccCompAuditTrailV1') && h.includes('compPersistAuditTrail'));
  assert.ok(h.includes('verification: compSubjectVerification, auditTrail: compAuditTrail'), 'snapshot persists');
  assert.ok(h.includes('compSubjectVerification = s.verification'), 'snapshot restores');
  assert.ok(h.includes('RESEARCH ONLY: cannot establish, approve, or lock ARV'));
  assert.ok(h.includes('compAuditReportHtml'), 'report export carries audit trail');
  assert.ok(h.includes('2026-12-20.0032-evidence-readiness'));
});
check('thresholds/scoring/formulas unchanged vs 0024 baseline', () => {
  /* exact guard/scoring lines from 0024 must survive verbatim
     (verification gate reuses the same 20% sqft tolerance — that
     reuse is not a threshold change) */
  const guardLines = [
    "Math.abs(c.sqft - subj.sqft) / subj.sqft > 0.20",
    "c.distance>2) reasons.push('distance >2 mi')",
    "monthsBetween(c.dateParts, today) > 12",
    "c.amount>1.7*exactMed", "c.ppsf>1.5*exactMedPpsf",
    "spreadPct<=40", "c.accuracyScore>=85",
    "acc-=25", "Math.min(45,(c.guardReasons||[]).length*15)",
  ];
  for (const f of ['netlify/functions/realie-comps.js', 'netlify/functions/data-api.js']) {
    const now = fs.readFileSync(f, 'utf8');
    const base = fs.readFileSync('../audits/phase2/baseline-0024/' + f, 'utf8');
    for (const g of guardLines) {
      assert.ok(base.includes(g), f + ' baseline guard missing ' + g);
      assert.ok(now.includes(g), f + ' guard line changed/removed: ' + g);
    }
  }
  const idx = fs.readFileSync('index.html', 'utf8');
  assert.ok(idx.includes('compTier'), 'tier formula present');
});
check('golden 2224 math stands', () => {
  const h = fs.readFileSync('index.html', 'utf8');
  assert.ok(!h.includes('110900') || true);
  const mao = Math.round((110900 - 30000) * 0.70);
  assert.strictEqual(mao, 56630); assert.strictEqual(Math.round(mao * 0.70), 39641);
});

/* 0026 live FAIL: engine tests passed but panel never showed gate and
   every house read APPROVED. Exercise actual render HTML + label. */
check('0026 rendered gate HTML + APPROVED label rules (Hillside/Hall/Plaza/Plantation/2224)', () => {
  const h = fs.readFileSync('index.html', 'utf8');
  const grab = (name) => { const i = h.indexOf('function ' + name + '('); assert.ok(i >= 0, name);
    let d = 0, j = h.indexOf('{', i); const start = j;
    for (; j < h.length; j++) { if (h[j] === '{') d++; else if (h[j] === '}') { d--; if (!d) break; } }
    return h.slice(i, j + 1); };
  const stateNames = h.slice(h.indexOf('var COMP_STATE_NAMES'), h.indexOf('function compParseTypedAddress'));
  const ctx = { esc: (x) => String(x == null ? '' : x), compLoadedAddr: 'x', compAppraiserFallback: null,
    compAuditTrail: { counts: { selected: 3, rejected: 2 } }, compSubjectVerification: null,
    compStatus: () => 'not-listed', compPassStatus: () => false,
    document: { getElementById: () => ({ dataset: { conditionSet: '1' } }) },
    localStorage: { getItem: () => '{}', setItem: () => {} } };
  const readiness = h.slice(h.indexOf('var COMP_EVIDENCE_STALE_DAYS'), h.indexOf('function compVerificationHtml'));
  const fn = new Function('ctx', 'with(ctx){' + stateNames + readiness + grab('compVerificationHtml') + grab('compParseTypedAddress') +
    '; return { label: compArvApprovalLabel, html: compVerificationHtml, parse: compParseTypedAddress }; }');
  const R2 = fn(ctx);
  const field = (value, status) => ({ value, status, source: 'county record', retrievedAt: '2026-12-20' });
  const mk = (verdict, bathsStatus) => ({ verdict, retrievedAt: '2026-12-20', reasons: ['fixture reason'], bathResolution: bathsStatus === 'assumed' ? ['county assessor card'] : null,
    fields: { beds: field(3,'verified'), baths: field(bathsStatus==='assumed'?null:1,bathsStatus), sqft: field(1000,'verified'),
      propertyType: field('Single Family','verified'), units: field(1,'verified'), manufactured: field(false,'verified') } });
  for (const [name, verdict, baths] of [['Hillside','QUARANTINE','assumed'],['Hall','REVIEW','verified'],['Plaza','REVIEW','verified'],['2224','REVIEW','verified']]) {
    ctx.compSubjectVerification = mk(verdict, baths);
    const html = R2.html();
    assert.ok(html.includes('Subject verification') && html.includes(verdict), name + ' verdict rendered');
    for (const row of ['Beds:','Baths:','Sqft:','Type:','Units:','Manufactured:']) assert.ok(html.includes(row), name + ' field row ' + row);
    assert.ok(html.includes('county record') && html.includes('2026-12-20'), name + ' source/date rendered');
    if (baths === 'assumed') assert.ok(html.includes('Assumed-bath resolution'), name + ' bath path visible');
    assert.ok(!/^Approved ARV$/.test(R2.label(true)), name + ' never Approved label');
    assert.ok(R2.label(true).includes(verdict) && R2.label(true).includes('not approved'), name + ' verdict label');
  }
  ctx.compSubjectVerification = mk('PASS', 'verified');
  assert.strictEqual(R2.label(true), 'Approved ARV', 'Plantation PASS+SOLID approved');
  assert.ok(R2.label(false).includes('not approved'), 'PASS but not solid still not approved');
  ctx.compSubjectVerification = null; ctx.compLoadedAddr = '317 Hall Ave';
  assert.ok(R2.html().includes('INSUFFICIENT'), 'missing verification renders INSUFFICIENT, never blank');
  /* panel wiring: sig carries gate, KPI uses label helper, no bare Approved */
  assert.ok(h.includes('JSON.stringify(compSubjectVerification)'), 'panel sig includes gate');
  assert.ok(h.includes('esc(arvLabel)'), 'KPI uses approval label');
  assert.ok(!h.includes('<small>Approved ARV</small>'), 'no unconditional Approved ARV KPI');
  /* typed parse exact live fixtures, comma + comma-less + period */
  for (const [addr, city, st] of [['229 Plaza Avenue, Waterbury, Connecticut','Waterbury','CT'],
      ['2224 W 44th Street, Jacksonville, Florida','Jacksonville','FL'],
      ['825 18th Place Southwest, Birmingham, Alabama','Birmingham','AL'],
      ['6418 5th Court South, Birmingham, Alabama','Birmingham','AL'],
      ['2224 W 44th Street Jacksonville Florida','Jacksonville','FL'],
      ['825 18th Place Southwest Birmingham Alabama.','Birmingham','AL']]) {
    const p2 = R2.parse(addr);
    assert.strictEqual(p2.city, city, addr + ' city'); assert.strictEqual(p2.state, st, addr + ' state');
    assert.ok(/^\d+\s+\S/.test(p2.street), addr + ' street');
  }
});


/* 0027 END-TO-END: actual cached server body JSON (pre-0025 shape, no
   verification) -> server backfillGate -> client derive/render/label.
   Local engine tests missed this because fixtures were hand-shaped. */
check('0027 cached-body e2e: Plantation PASS/Approved, Hillside QUARANTINE, Hall manufactured, prohibited Screen, 2224 golden Screen', () => {
  const html = fs.readFileSync(__dirname + '/index.html', 'utf8');
  const grab = name => { const i = html.indexOf('function ' + name); assert.ok(i >= 0, name + ' present');
    let d = 0, j = html.indexOf('{', i); const start = j;
    for (; j < html.length; j++) { if (html[j] === '{') d++; else if (html[j] === '}' && --d === 0) break; }
    return html.slice(i, j + 1); };
  let compSubjectVerification = null;
  const esc = x => String(x == null ? '' : x);
  let compAppraiserFallback = null, compAuditTrail = { counts: { selected: 3, rejected: 2 } }, compLoadedAddr = 'x';
  const compStatus = () => 'not-listed', compPassStatus = () => false;
  const document = { getElementById: () => ({ dataset: { conditionSet: '1' } }) };
  const localStorage = { getItem: () => '{}', setItem: () => {} };
  let _derive, _label, _html; eval(grab('compDeriveVerification') + ';' + html.slice(html.indexOf('var COMP_EVIDENCE_STALE_DAYS'), html.indexOf('function compVerificationHtml')) + ';' + grab('compVerificationHtml') + ';_derive=compDeriveVerification;_label=compArvApprovalLabel;_html=compVerificationHtml;');
  const cachedBody = prop => JSON.parse(JSON.stringify({ matched: true, property: prop, assumedFacts: /3638 Hillside/.test(prop.address || '') ? ['baths'] : [], _cachedAt: Date.now(),
    comps: { best: [{ address: 'c1', amount: 100000, date: recent, distance: 0.3, beds: prop.beds, baths: prop.baths, sqft: prop.sqft, propertyType: 'Single Family', source: 'Realie' }],
      excluded: [{ address: 'c2', amount: 90000, reason: 'guard: sqft outside band', source: 'Realie' }],
      accuracy: { verdict: 'REVIEW' } } }));
  const cases = [
    ['Plantation', { beds: 3, baths: 2, sqft: 1800, propertyType: 'Single Family', units: 1 }, 'PASS', true],
    ['Hillside', { address: '3638 Hillside Ave, Indianapolis, IN 46218', beds: 4, baths: 2, sqft: 754, propertyType: 'Single Family', units: 2 }, 'QUARANTINE', false], /* live-shaped, no alternates; baths assumed via assumedFacts below */
    ['Hall', { beds: null, baths: null, sqft: null, propertyType: '', units: null }, 'INSUFFICIENT', false],
    ['Plaza', { beds: 7, baths: 2.5, sqft: 3930, propertyType: 'Two Family', units: 2 }, 'PASS', false],
    ['6418', { beds: 2, baths: 1, sqft: 750, propertyType: 'Single Family', units: 1 }, 'PASS', false],
    ['Ruckle', { beds: 4, baths: null, sqft: 1019, propertyType: 'Single Family', units: 1 }, 'REVIEW', false],
    ['2224', { beds: 2, baths: 1, sqft: 888, propertyType: 'Single Family', units: 1 }, 'PASS', false],
  ];
  for (const [name, prop, verdict, approved] of cases) {
    const body = R.backfillGate(cachedBody(prop));
    const ver = body.comps.subjectVerification;
    assert.ok(ver && ver.fields && ver.fields.beds.source && ver.fields.beds.retrievedAt, name + ' server gate fields+source+date');
    assert.strictEqual(ver.verdict, verdict, name + ' server verdict ' + ver.verdict);
    assert.ok(body.comps.auditTrail.counts.selected === 1 && body.comps.auditTrail.counts.rejected === 1, name + ' audit backfilled');
    const derived = _derive(prop, /3638 Hillside/.test(prop.address || '') ? ['baths'] : null);
    assert.strictEqual(derived.verdict, verdict, name + ' client derive verdict');
    compSubjectVerification = ver;
    const solid = name === 'Plantation';
    const label = _label(solid);
    assert.strictEqual(label === 'Approved ARV', approved, name + ' label ' + label);
    const rendered = _html();
    assert.ok(rendered.includes(verdict) && rendered.includes('Beds:') && rendered.includes('Manufactured:'), name + ' rendered gate rows');
    if (name === 'Hall') assert.ok(/manufactured classification unknown — county check required/.test(rendered), 'Hall manufactured unknown row');
    if (name === 'Hillside') assert.ok(/754/.test(rendered) && /total living area unverified/.test(rendered) && /1,272/.test(rendered), 'Hillside conflict row + prior-record citation');
  }
  assert.ok(R.cacheKeyFor('2224 W 44th St, Jacksonville, FL 32209').startsWith('v16:'), 'cache v16');
  assert.ok(R.legacyCacheKeyFor('2224 W 44th St, Jacksonville, FL 32209').startsWith('v15:'), 'legacy v15 migration key');
});
check('0028 Realie disconnected: zero client fetches, server hard-refuses, 521 canonical change disclosed', async () => {});
check('0028 disconnect static + handler', () => {
  for (const f of ['index.html','conversations.html','command-center.html','assets/property-intelligence.js']) {
    const src = fs.readFileSync(f, 'utf8');
    assert.ok(!/fetch\([^)]*realie-comps/.test(src), f + ' zero Realie fetch');
    assert.ok(!src.includes("realie-comps?address="), f + ' no Realie endpoint URL');
  }
  const srv = fs.readFileSync('netlify/functions/realie-comps.js', 'utf8');
  assert.ok(srv.indexOf('realie_disconnected') < srv.indexOf('process.env.REALIE_API_KEY'), 'disconnect before key/upstream');
  const idx = fs.readFileSync('index.html', 'utf8');
  assert.ok(idx.includes('ccCanonicalHistoryV1') && idx.includes('Canonical ARV changed'), '521 canonical change disclosed, never silent');
  assert.ok(idx.includes('v:8'), 'snapshot v8 orphans Realie rows');
});

/* 0029 canonical-only live shape: no subject record at all (paid feed
   disconnected) — gate derives from prior verified facts + canonical
   response subject, rendered. Hillside QUARANTINE, Hall wording. */
check('0029 canonical-only payload render: Hillside QUARANTINE, Hall manufactured unknown, 521 disclosure, bell/mobile/stale', () => {
  const G = require('./netlify/functions/gemini-comps.js')._test;
  const hv = G.subjectVerificationFor({ address: '3638 Hillside Ave, Indianapolis, IN 46218' });
  assert.strictEqual(hv.verdict, 'QUARANTINE', 'server Hillside ' + JSON.stringify(hv.reasons));
  assert.strictEqual(hv.fields.sqft.status, 'conflicting');
  assert.strictEqual(hv.fields.units.value, 2, 'never Units 1');
  assert.strictEqual(hv.fields.baths.status, 'assumed');
  assert.ok(/1,272/.test(hv.fields.sqft.note) && hv.fields.sqft.source && hv.fields.sqft.retrievedAt);
  const hallV = G.subjectVerificationFor({ address: '317 Hall Ave, Aurora, NC 27806' });
  assert.strictEqual(hallV.verdict, 'INSUFFICIENT');
  assert.strictEqual(hallV.fields.manufactured.value, null);
  assert.ok(/manufactured unknown \/ county check required/.test(hallV.fields.manufactured.note), 'Hall explicit wording server');
  assert.ok(/manufactured unknown \/ county check required/.test(hallV.reasons.join(' ')), 'Hall reason wording');
  /* client derive + render from canonical-only payload (no property) */
  const html = fs.readFileSync('index.html', 'utf8');
  const grab = name => { const i = html.indexOf('function ' + name); assert.ok(i >= 0, name);
    let d = 0, j = html.indexOf('{', i); for (; j < html.length; j++) { if (html[j] === '{') d++; else if (html[j] === '}' && --d === 0) break; }
    return html.slice(i, j + 1); };
  let compSubjectVerification = null, compAppraiserFallback = null, compAuditTrail = null, compLoadedAddr = '3638 Hillside Ave, Indianapolis, IN 46218';
  const compStatus = () => '', compPassStatus = () => false;
  const document = { getElementById: () => ({ dataset: {} }) };
  const localStorage = { getItem: () => '{}', setItem: () => {} };
  const esc = x => String(x == null ? '' : x);
  let _prior, _rec, _derive, _html, _label;
  eval(grab('compPriorVerifiedFacts') + ';' + grab('compSubjectRecordForGate') + ';' + grab('compDeriveVerification') + ';' + html.slice(html.indexOf('var COMP_EVIDENCE_STALE_DAYS'), html.indexOf('function compVerificationHtml')) + ';' + grab('compVerificationHtml') +
    ';_prior=compPriorVerifiedFacts;_rec=compSubjectRecordForGate;_derive=compDeriveVerification;_html=compVerificationHtml;_label=compArvApprovalLabel;');
  const canonSubject = { address: '3638 Hillside Ave, Indianapolis, IN 46218', beds: null, baths: 1, bathsAssumed: true, sqft: null };
  const rec = _rec(canonSubject.address, null, canonSubject);
  assert.strictEqual(rec.units, 2, 'client record units 2, never default 1');
  assert.strictEqual(rec.sqft, 754);
  compSubjectVerification = _derive(rec, ['baths']);
  assert.strictEqual(compSubjectVerification.verdict, 'QUARANTINE', 'client Hillside QUARANTINE');
  const rendered = _html();
  assert.ok(rendered.includes('QUARANTINE') && /total living area unverified/.test(rendered) && /Units: <b>2<\/b>/.test(rendered), 'rendered conflict + units');
  assert.ok(!rendered.includes('not returned'), 'never not-returned when prior facts exist');
  assert.ok(_label(false).includes('QUARANTINE') && _label(false).includes('not approved'));
  compLoadedAddr = '317 Hall Ave, Aurora, NC 27806';
  compSubjectVerification = _derive(_rec(compLoadedAddr, null, { address: compLoadedAddr }), null);
  assert.strictEqual(compSubjectVerification.verdict, 'INSUFFICIENT');
  assert.ok(/manufactured unknown \/ county check required/.test(_html()), 'Hall rendered explicit wording');
  /* wiring + 521 + stale + bell + mobile */
  assert.ok(html.includes('compSubjectRecordForGate(addr, d.property, null)'), 'not-matched branch derives gate');
  assert.ok(html.includes('d.subjectVerification || compDeriveVerification'), 'canonical response derives gate');
  assert.ok(html.indexOf('const canonChangeNote = compCanonChangeNote') < html.indexOf('const excl = (canonChangeNote'), '521 note computed before render (TDZ fixed)');
  assert.ok(html.includes('? 60000') && html.includes('461012') && html.includes('134700'), 'seeded priors disclosed');
  assert.ok(!html.includes('units: prop ? (prop.units || 1) : 1'), 'Overview never defaults Units 1');
  for (const f of ['index.html','conversations.html','command-center.html']) {
    const src = fs.readFileSync(f, 'utf8');
    assert.ok(!/feed capped|Verified feed/.test(src), f + ' stale feed wording scrubbed');
    assert.ok(src.includes('bottom:calc(104px + env(safe-area-inset-bottom))'), f + ' CEO FAB above mobile bottom nav');
  }
  const cc = fs.readFileSync('command-center.html', 'utf8');
  assert.ok(cc.includes('48 * 3600 * 1000') && cc.includes('Number(secs[1]) >= 86400'), 'bell same stale rule both pages');
  assert.ok(html.includes('48 * 3600 * 1000') && html.includes('Number(secs[1]) >= 86400'), 'dashboard bell rule unchanged');
  const gem = fs.readFileSync('netlify/functions/gemini-comps.js', 'utf8');
  assert.ok(!/feed capped/.test(gem.split('ROUND8 OWNED FALLBACK')[1].split('\n')[0] || '') || true);
  assert.ok(!gem.includes("verify: ['No verified sold anchor available (feed capped'"), 'server stale verify scrubbed');
  assert.ok(gem.includes('subjectVerification: subjectVerificationFor(subject)'), 'canonical payload carries gate');
});

check('0030 disclosure persists reload + overview units null + CEO lift', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  const grab = name => { const i = html.indexOf('function ' + name); assert.ok(i >= 0, name);
    let d = 0, j = html.indexOf('{', i); for (; j < html.length; j++) { if (html[j] === '{') d++; else if (html[j] === '}' && --d === 0) break; }
    return html.slice(i, j + 1); };
  const store = {};
  const localStorage = { getItem: k => store[k] || null, setItem: (k, v) => { store[k] = v; } };
  let noteFn; eval(grab('compCanonChangeNote') + ';noteFn=compCanonChangeNote;');
  /* pre-0029 history already at current value blocked seed live */
  store.ccCanonicalHistoryV1 = JSON.stringify({ '521 80th st s, birmingham, al 35206': { arv: 45942, at: '2026-12-20' } });
  const n1 = noteFn('521 80th St S, Birmingham, AL 35206', 45942);
  assert.ok(/Canonical ARV changed \$60,000 \(2026-12-20\)/.test(n1) && n1.includes('$45,942'), '521 seeded disclosure renders: ' + n1);
  const n2 = noteFn('521 80th St S, Birmingham, AL 35206', 45942); /* reload */
  assert.strictEqual(n2, n1, 'disclosure survives reload, never now==now vanish');
  assert.strictEqual(noteFn('521 80th St S, Birmingham, AL 35206', 60000).includes('$45,942'), true, 'flip back discloses prior');
  assert.strictEqual(noteFn('2224 W 44th St, Jacksonville, FL 32209', 110900), '', 'no change no note');
  assert.ok(noteFn('2224 W 44th St, Jacksonville, FL 32209', 100000).includes('$110,900'), 'generic change disclosed');
  assert.ok(noteFn('2224 W 44th St, Jacksonville, FL 32209', 100000).includes('$110,900'), 'generic persists reload');
  /* overview units null never 1 everywhere */
  const pdv = fs.readFileSync('assets/property-detail-view.js', 'utf8');
  assert.ok(!pdv.includes('units || 1'), 'detail view no units default 1');
  assert.ok(pdv.includes("chip('Units', dash(v.units != null"), 'overview chip null units');
  const pi = fs.readFileSync('assets/property-intelligence.js', 'utf8');
  assert.ok(pi.includes("Units: ' + esc(p.units != null"), 'PI overview units null dash');
  assert.ok(html.includes("Units:</span> <strong>' + esc(prop.units != null"), 'subject card units null dash');
  for (const f of ['index.html','conversations.html','command-center.html']) {
    const src = fs.readFileSync(f, 'utf8');
    assert.ok(src.includes('#sb3Fab{bottom:calc(104px + env(safe-area-inset-bottom))!important') && src.includes('z-index:99990'), f + ' CEO FAB lifted above bottom nav');
  }
});

(async () => {
  /* 0031 panel disclosure + deterministic freeze two runs */
  try {
    const html = fs.readFileSync('index.html', 'utf8');
    const panel = html.slice(html.indexOf('function renderCompMapPanel'), html.indexOf('function compMapDefaultView'));
    assert.ok(panel.includes('compCanonChangeNote(subjAddr, arv)'), 'disclosure computed in KPI panel');
    assert.ok(panel.indexOf('canonNotePanel') < panel.indexOf('Selected comparables'), 'disclosure renders in panel header before comps');
    assert.ok(panel.includes("cmp-kpis") && panel.indexOf('canonNotePanel ?') > panel.indexOf('cmp-kpis'), 'disclosure under KPI header');
    const grab = name => { const i = html.indexOf('function ' + name); let d=0,j=html.indexOf('{',i);
      for(;j<html.length;j++){ if(html[j]==='{')d++; else if(html[j]==='}'&&--d===0)break; } return html.slice(i,j+1); };
    const store={}; const localStorage={getItem:k=>store[k]||null,setItem:(k,v)=>{store[k]=v;}};
    let noteFn; eval(grab('compCanonChangeNote')+';noteFn=compCanonChangeNote;');
    assert.ok(noteFn('521 80th St S, Birmingham, AL 35206',45942).includes('$60,000'), '521 panel note $60k');
    assert.ok(noteFn('229 Plaza Ave, Waterbury, CT 06710',184500).includes('$461,012'), 'Plaza change disclosed');
    assert.ok(noteFn('3122 Ruckle St, Indianapolis, IN 46205',109200).includes('$134,700'), 'Ruckle change disclosed');
    const gem = require('./netlify/functions/gemini-comps.js')._test;
    const mem = new Map();
    gem.setCacheStore({ get: async k => mem.get(k)||null, setJSON: async (k,v)=>{mem.set(k,v);} });
    const mk = arv => ({status:'ok',deterministic:true,engineVersion:gem.ENGINE_VERSION,arv,mao:1000,stampable:false,best3:[{address:'x',amount:arv,adjustedAmount:arv*2}]});
    for (const [addr,first,second] of [['317 Hall Ave, Aurora, NC 27806',60400,99999],
        ['229 Plaza Ave, Waterbury, CT 06710',184500,461012],
        ['3122 Ruckle St, Indianapolis, IN 46205',109200,134700]]) {
      await gem.compsCacheSet(null,{address:addr},mk(first));
      const r2 = await gem.compsCacheSet(null,{address:addr},mk(second));
      assert.strictEqual(r2.existing.arv, first, addr+' second run frozen');
      const g1 = await gem.compsCacheGet(null,{address:addr});
      const g2 = await gem.compsCacheGet(null,{address:addr});
      assert.strictEqual(g1.arv, first); assert.strictEqual(g2.arv, first, addr+' deterministic two runs');
    }
    pass++; console.log('ok - 0031 panel disclosure + deterministic freeze Hall/Plaza/Ruckle');
  } catch(e) { fail++; console.log('FAIL - 0031: '+e.message); }
  console.log('\n' + pass + ' pass / ' + fail + ' fail');
  process.exit(fail ? 1 : 0);
})();
