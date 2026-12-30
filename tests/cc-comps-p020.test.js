/* p0-20 regression tests reproducing every live p0-19 failure condition:
   1. ZIP-less, no-comma addresses ("1309 1st Ct W, Birmingham AL", "2110 E 3rd St, Greenville NC", "1329 Lamar St, Dayton OH")
   2. New-builds (2025) filtered BEFORE best3 selection so valid 1945 comps fall through instead of Comp AI blocking
   3. cc-county-legal hard 10s deadline prevents 30s 504 / 36s 500 on slow NC OneMap
   4. Comp AI blocked side panel zeroes selected count (never "Selected comps: 3" with 0 listed)
   5. Analyze Property has its own Comp AI panel (#piCompAiBox) and never degrades HTTP 504 into "no exact sold anchor"
   6. Server budget ceilings keep gemini-comps + retry strictly inside Netlify's 30s limit
*/
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

process.env.GATE_SECRET = process.env.GATE_SECRET || 'p0-20-unit-test-secret';

const CompAI = require('../assets/comp-ai.js');
const geminiComps = require('../netlify/functions/gemini-comps.js');
const countyEvidence = require('../netlify/functions/cc-county-evidence.js');
const countyLegal = require('../netlify/functions/cc-county-legal.js');
const T = geminiComps._test;

const ROOT = path.resolve(__dirname, '..');
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const piJs = fs.readFileSync(path.join(ROOT, 'assets', 'property-intelligence.js'), 'utf8');
const geminiSrc = fs.readFileSync(path.join(ROOT, 'netlify', 'functions', 'gemini-comps.js'), 'utf8');

function cookie() {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return 'lm_auth=' + exp + '.' + crypto.createHmac('sha256', process.env.GATE_SECRET).update(String(exp)).digest('hex');
}

function memStore() {
  const mem = new Map();
  return {
    mem,
    async get(k) { return mem.has(k) ? JSON.parse(mem.get(k)) : null; },
    async setJSON(k, v) { mem.set(k, JSON.stringify(v)); },
    async delete(k) { mem.delete(k); },
    async list() { return { blobs: [] }; },
  };
}

test('p0-20: ZIP-less no-comma addresses normalize & parse identically across CompAI, gemini-comps, and cc-county-evidence', () => {
  const pairs = [
    ['1309 1st Ct W, Birmingham AL', '1309 1st Ct W, Birmingham, AL', 'birmingham', 'al'],
    ['2110 E 3rd St, Greenville NC', '2110 E 3rd St, Greenville, NC', 'greenville', 'nc'],
    ['1329 Lamar St, Dayton OH', '1329 Lamar St, Dayton, OH', 'dayton', 'oh'],
  ];
  for (const [raw, expectedNorm, expCity, expState] of pairs) {
    assert.equal(CompAI.normalizeAddress(raw), expectedNorm);
    const p1 = CompAI.parseAddress(raw);
    assert.equal(p1.city, expCity);
    assert.equal(p1.state, expState.toUpperCase());
    const p2 = T.parseCityState(raw);
    assert.equal(p2.city, expCity);
    assert.equal(p2.state, expState);
    const p3 = countyEvidence.parseAddress(raw);
    assert.equal(p3.city.toLowerCase(), expCity);
    assert.equal(p3.state.toLowerCase(), expState);
  }
});

test('p0-20: 2025 new-builds fall through to valid 1945 comp in deterministicComps instead of Comp AI blocking', () => {
  const subj = {
    address: '1309 1st Ct W, Birmingham, AL 35208',
    beds: 4,
    baths: 1,
    sqft: 1056,
    yearBuilt: 1930,
  };
  const mixedPool = [
    { address: '1308 1ST CT W, Birmingham, AL 35208', amount: 182500, date: '2026-06-15', beds: 3, baths: 2, sqft: 1180, yearBuilt: 2025, distance: 0.05, sold: true, source: 'Jefferson County GIS' },
    { address: '1312 1ST CT W, Birmingham, AL 35208', amount: 179900, date: '2026-06-10', beds: 3, baths: 2, sqft: 1178, yearBuilt: 2025, distance: 0.06, sold: true, source: 'Jefferson County GIS' },
    { address: '1330 1ST CT W, Birmingham, AL 35208', amount: 177000, date: '2026-05-28', beds: 3, baths: 2, sqft: 1182, yearBuilt: 2025, distance: 0.08, sold: true, source: 'Jefferson County GIS' },
    { address: '1305 4TH AVE W, Birmingham, AL 35208', amount: 72000, date: '2026-06-04', beds: 4, baths: 1, sqft: 1080, yearBuilt: 1945, distance: 0.25, sold: true, source: 'Jefferson County GIS' },
  ];
  const det = T.deterministicComps(subj, mixedPool, null);
  assert.ok(det.best3.length >= 1, 'valid 1945 comp must be selected');
  assert.ok(det.best3.every((c) => !(Number(c.yearBuilt) >= 2020)), 'no 2025 new-build may be selected for 1930 subject');
  assert.ok(det.best3.some((c) => /1305 4TH AVE W/i.test(c.address)), '1305 4TH AVE W must fall through');
});

test('p0-20: CompAI.blockResult zeroes compAuditTrail.counts.selected (never "Selected comps: 3" with 0 listed)', () => {
  const blocked = CompAI.blockResult(
    {
      arv: 116935,
      best3: [{ address: '1308 1ST CT W' }, { address: '1312 1ST CT W' }, { address: '1330 1ST CT W' }],
      compAuditTrail: { counts: { selected: 3, evaluated: 5 } },
    },
    { goodComps: [], reasons: ['Spec-less new-build reconciliation'] },
    { outcome: 'blocked', reasons: ['Spec-less new-build reconciliation'] }
  );
  assert.equal(blocked.best3.length, 0);
  assert.equal(blocked.compAuditTrail.counts.selected, 0);
  assert.match(indexHtml, /const _isCompAiBlocked =/);
});

test('p0-20: cc-county-legal enforces hard 10s deadline on hanging NC OneMap fetch (never 30s 504/500)', { timeout: 20000 }, async () => {
  const hangingFetch = (_url, opts) => new Promise((_resolve, reject) => {
    if (opts && opts.signal) {
      opts.signal.addEventListener('abort', () => reject(new Error('aborted')));
    }
  });
  const t0 = Date.now();
  const res = await countyLegal.lookup(
    { street: '2110 E 3rd St', city: 'Greenville NC', state: 'NC', zip: '' },
    hangingFetch
  );
  const ms = Date.now() - t0;
  assert.equal(res.found, false);
  assert.ok(ms < 12000, 'cc-county-legal must finish inside 12s even if GIS hangs, took ' + ms + 'ms');
});

test('p0-20: Analyze Property has its own Comp AI panel (#piCompAiBox), never hides HTTP 504 as "no anchor", and server budgets are Netlify-safe', () => {
  assert.match(piJs, /id="piCompAiBox"/);
  assert.match(piJs, /compsFetchError/);
  assert.match(piJs, /Comps request timed out or failed/);
  assert.equal(T.TOTAL_BUDGET_MS, 24000); /* restored grounding budget; bound retries only */
  assert.match(geminiSrc, /const COMP_AI_RETRY_MAX_FIRST_MS = 7000;/);
  assert.ok(indexHtml.includes('28000).then(r => (r && r.ok)'));
  assert.match(indexHtml, /window\.CC_BUILD_STAMP = '2026-12-30\.p0-20-live-fix';/);
});

test('p0-20: LIVE REPRO — ZIP-less no-comma addresses succeed with identical ARV/MAO/LAO & Comp AI PASS across all 3 cities', { timeout: 90000 }, async () => {
  const cities = [
    { name: 'Birmingham (ZIP-less)', addr: '1309 1st Ct W, Birmingham AL', expectArv: 74323, expectMao: 31026, expectLao: 21718 },
    { name: 'Greenville (ZIP-less)', addr: '2110 E 3rd St, Greenville NC', expectArv: 175183, expectMao: 116146, expectLao: 81302 },
    { name: 'Dayton (ZIP-less)', addr: '1329 Lamar St, Dayton OH', expectArv: 140900, expectMao: 88720, expectLao: 62104 },
  ];
  for (const c of cities) {
    T.setCacheStore(memStore());
    const body = CompAI.buildCompsRequest(c.addr, { repairs: 30000 });
    const t0 = Date.now();
    const res = await geminiComps.handler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookie() },
      body: JSON.stringify(body),
    });
    const ms = Date.now() - t0;
    assert.equal(res.statusCode, 200);
    const d = JSON.parse(res.body);
    console.log(`[p0-20 zip-less] ${c.name}: $${d.arv}/$${d.mao}/$${d.lao} (${ms}ms, county=${d.countyEvidence && d.countyEvidence.county}, compAi=${d.compAi && d.compAi.outcome})`);
    assert.equal(d.arv, c.expectArv, c.name + ' ARV');
    assert.equal(d.mao, c.expectMao, c.name + ' MAO');
    assert.equal(d.lao, c.expectLao, c.name + ' LAO');
    assert.equal(d.compAi && d.compAi.outcome, 'pass', c.name + ' Comp AI pass');
    assert.ok(ms < 18000, c.name + ' took ' + ms + 'ms (must be <18s)');
  }
  T.setCacheStore(null);
});

test('p0-20: parser safety — street suffixes (CT/ST/DR), multi-word cities, and no-comma addresses do not break', () => {
  // Multi-word cities without comma before state
  assert.equal(CompAI.normalizeAddress('100 Main St, Fort Wayne IN'), '100 Main St, Fort Wayne, IN');
  assert.equal(CompAI.normalizeAddress('100 Main St, New Orleans LA 70112'), '100 Main St, New Orleans, LA 70112');
  assert.equal(CompAI.normalizeAddress('100 Main St, St Louis MO'), '100 Main St, St Louis, MO');
  assert.equal(CompAI.normalizeAddress('100 Main St, West Palm Beach FL 33401'), '100 Main St, West Palm Beach, FL 33401');
  // Street suffix CT must NOT be confused with Connecticut (CT)
  assert.equal(CompAI.normalizeAddress('1309 1st Ct W, Birmingham AL'), '1309 1st Ct W, Birmingham, AL');
  assert.equal(CompAI.normalizeAddress('100 Oak Ct, Hartford CT 06103'), '100 Oak Ct, Hartford, CT 06103');
  assert.equal(CompAI.parseAddress('100 Oak Ct, Hartford CT 06103').state, 'CT');
  assert.equal(CompAI.parseAddress('100 Oak Ct, Hartford CT 06103').city, 'hartford');
  // No commas at all: normalizeAddress leaves it intact, parseCityState handles it
  assert.equal(CompAI.normalizeAddress('1309 1st Ct W Birmingham AL'), '1309 1st Ct W Birmingham AL');
  assert.equal(T.parseCityState('1309 1st Ct W Birmingham AL').city, 'birmingham');
  assert.equal(T.parseCityState('1309 1st Ct W Birmingham AL').state, 'al');
  // Standard full address with comma + ZIP untouched
  assert.equal(CompAI.normalizeAddress('1309 1st Ct W, Birmingham, AL 35208'), '1309 1st Ct W, Birmingham, AL 35208');
  assert.equal(countyEvidence.parseAddress('100 Main St, Fort Wayne IN').city, 'Fort Wayne');
  assert.equal(countyEvidence.parseAddress('100 Main St, Fort Wayne IN').state, 'IN');
});
