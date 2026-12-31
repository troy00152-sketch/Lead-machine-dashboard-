/* p0-19: Unified client request builder, version-stamped caches, Comp AI new-build
   & Quick Offer visibility, Greenville fast path, Dayton side-panel fix, and full
   3-city parity across Analyze Property and Quick Offer. */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

process.env.GATE_SECRET = process.env.GATE_SECRET || 'p0-19-unit-test-secret';

const CompAI = require('../assets/comp-ai.js');
const geminiComps = require('../netlify/functions/gemini-comps.js');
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

async function invokeHandler(body) {
  const res = await geminiComps.handler({
    httpMethod: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookie() },
    body: JSON.stringify(body),
  });
  assert.equal(res.statusCode, 200, 'HTTP 200 expected, got ' + res.statusCode + ': ' + String(res.body || '').slice(0, 200));
  return JSON.parse(res.body);
}

test('p0-19: ONE shared request builder (CompAI.buildCompsRequest) normalizes Quick Offer & Analyze Property identically', () => {
  const cases = [
    ['1309 1st Ct W, Birmingham, AL 35208', '1309 1st Ct W, Birmingham, AL, 35208'],
    ['2110 E 3rd St, Greenville, NC 27858', '2110 E 3rd St,  Greenville, NC, 27858'],
    ['1329 Lamar St, Dayton, OH 45404', '1329 Lamar St, Dayton, OH, 45404'],
  ];
  for (const [qoAddr, apAddr] of cases) {
    assert.equal(CompAI.normalizeAddress(qoAddr), CompAI.normalizeAddress(apAddr));
    const r1 = CompAI.buildCompsRequest(qoAddr, { repairs: 30000 });
    const r2 = CompAI.buildCompsRequest(apAddr, { repairs: 30000 });
    assert.equal(r1.subject.address, r2.subject.address, 'normalized subject.address must match');
    assert.equal(r1.repairs, r2.repairs);
    assert.equal(r1.budgetMs, r2.budgetMs);
    assert.deepEqual(r1, r2, 'Quick Offer and Analyze Property requests must be byte-for-byte identical');
  }
  assert.equal(CompAI.CACHE_REV, 'p0-20');
  assert.match(indexHtml, /CompAI\.buildCompsRequest/);
  assert.match(piJs, /CompAI\.buildCompsRequest/);
});

test('p0-19: Comp AI flags 2025 new-build comps for 1930 subject (Birmingham $116,935 poison) & county-appraised reconciliation', () => {
  const poisoned = {
    engineVersion: 'p0-15',
    arv: 116935,
    mao: 60854,
    lao: 42598,
    subject: {
      address: '1309 1st Ct W, Birmingham, AL 35208',
      city: 'Birmingham',
      state: 'AL',
      zip: '35208',
      beds: 4,
      baths: 1,
      sqft: 1056,
      yearBuilt: 1930,
    },
    comps: [
      { address: '1308 1ST CT W', price: 182500, date: '2026-06-15', beds: 3, baths: 2, sqft: 1180, yearBuilt: 2025, distMi: 0.05 },
      { address: '1312 1ST CT W', price: 179900, date: '2026-06-10', beds: 3, baths: 2, sqft: 1178, yearBuilt: 2025, distMi: 0.06 },
      { address: '1330 1ST CT W', price: 177000, date: '2026-05-28', beds: 3, baths: 2, sqft: 1182, yearBuilt: 2025, distMi: 0.08 },
    ],
    best3: [
      { address: '1308 1ST CT W', price: 182500, date: '2026-06-15', beds: 3, baths: 2, sqft: 1180, yearBuilt: 2025, distMi: 0.05 },
      { address: '1312 1ST CT W', price: 179900, date: '2026-06-10', beds: 3, baths: 2, sqft: 1178, yearBuilt: 2025, distMi: 0.06 },
      { address: '1330 1ST CT W', price: 177000, date: '2026-05-28', beds: 3, baths: 2, sqft: 1182, yearBuilt: 2025, distMi: 0.08 },
    ],
    basis: 'pool-adjusted to subject (county-appraised reconciliation)',
    countyEvidence: { county: 'Jefferson County, AL', state: 'AL' },
  };
  const v = CompAI.validate(poisoned, { address: '1309 1st Ct W, Birmingham, AL 35208', expectedEngine: 'p0-15' });
  assert.equal(v.verdict, 'flag', 'Comp AI must flag 2025 new-build comps for 1930 subject');
  assert.ok(v.flags.some((f) => f.code === 'new_build' || /new-build|reconciliation/i.test(f.message)), 'flag must cite new-build/reconciliation: ' + JSON.stringify(v.flags));
});

test('p0-19: unified server cache validator rejects old epoch, county-appraised reconciliation, and poisoned screen-fallback entries', async () => {
  assert.match(geminiSrc, /const CACHE_EPOCH = 'p0-23';/, 'CACHE_EPOCH must be bumped to p0-23');
  assert.match(geminiSrc, /function serverCacheEntryValid\(/, 'unified serverCacheEntryValid must exist');
  assert.ok(geminiSrc.includes('serverCacheEntryValid'), 'serverCacheEntryValid wired in gemini-comps.js');
  // Client localStorage caches stamped with p0-23 and validated with CompAI
  assert.match(indexHtml, /const COMP_SCREEN_CACHE_REV = 'p0-23';/);
  assert.match(indexHtml, /c\.rev!==COMP_SCREEN_CACHE_REV/);

  // Runtime test: plant poisoned pre-p0-19 AND p0-19 freeze/screen-fallback entries for Birmingham
  const store = memStore();
  T.setCacheStore(store);
  const bhamSubj = { address: '1309 1st Ct W, Birmingham, AL 35208' };
  const poisonedPayload = {
    engineVersion: 'p0-15',
    arv: 116935,
    mao: 60854,
    lao: 42598,
    basis: 'pool-adjusted to subject (county-appraised reconciliation)',
    subject: { address: '1309 1st Ct W, Birmingham, AL 35208', city: 'Birmingham', state: 'AL', zip: '35208', beds: 4, baths: 1, sqft: 1056, yearBuilt: 1930 },
    best3: [
      { address: '1308 1ST CT W', price: 182500, date: '2026-06-15', beds: 3, baths: 2, sqft: 1180, yearBuilt: 2025 },
      { address: '1312 1ST CT W', price: 179900, date: '2026-06-10', beds: 3, baths: 2, sqft: 1178, yearBuilt: 2025 },
      { address: '1330 1ST CT W', price: 177000, date: '2026-05-28', beds: 3, baths: 2, sqft: 1182, yearBuilt: 2025 },
    ],
    comps: [
      { address: '1308 1ST CT W', price: 182500, date: '2026-06-15', beds: 3, baths: 2, sqft: 1180, yearBuilt: 2025 },
    ],
  };
  for (const k of T.canonicalFreezeKeys(bhamSubj)) await store.setJSON(k, poisonedPayload);
  for (const k of T.screenFallbackKeys(bhamSubj)) await store.setJSON(k, { payload: poisonedPayload, cachedDate: '2026-12-28' });
  // Also plant old pre-p0-19 key directly
  await store.setJSON('canonical-freeze:p0-15:13091stctw-birmingham-al-35208', poisonedPayload);
  await store.setJSON('screen-fallback:p0-15:13091stctw-birmingham-al-35208', { payload: poisonedPayload, cachedDate: '2026-12-28' });

  const freezeHit = await T.canonicalFreezeGet({}, bhamSubj);
  const fbHit = await T.screenFallbackGet({}, bhamSubj);
  assert.equal(freezeHit, null, 'poisoned canonical freeze must be rejected');
  assert.equal(fbHit, null, 'poisoned screen-fallback must be rejected');
  T.setCacheStore(null);
});

test('p0-19: Dayton side panel count & badge fix + Comp AI visibly rendered on Quick Offer', () => {
  assert.match(indexHtml, /const _selectedCount = _isCompAiBlocked \? \(\(_dPanel\.best3 \|\| \[\]\)\.length\) : \(\(_auditSel != null && _auditSel > 0\) \? _auditSel/);
  assert.match(indexHtml, /const isPicked = compPicks\.indexOf\(r\.address\) >= 0 \|\| r\.starred === true \|\| r\.kind === 'best';/);
  const matches = indexHtml.match(/compAiPanelHtml\(\)/g) || [];
  assert.ok(matches.length >= 4, 'compAiPanelHtml() must be rendered across Quick Offer branches + geminiCompsBox, got ' + matches.length);
  assert.match(indexHtml, /window\.CC_BUILD_STAMP = '2026-12-31\.p0-23-comps-det';/);
});

test('p0-19: FULL 3-CITY PARITY — Analyze Property and Quick Offer produce identical ARV, MAO, LAO, and comps within budget', { timeout: 90000 }, async () => {
  const cities = [
    {
      name: 'Birmingham',
      qoAddr: '1309 1st Ct W, Birmingham, AL 35208',
      apAddr: '1309 1st Ct W, Birmingham, AL, 35208',
      expectArv: 74323,
      expectMao: 31026,
      expectLao: 21718,
      maxMs: 15000,
    },
    {
      name: 'Greenville',
      qoAddr: '2110 E 3rd St, Greenville, NC 27858',
      apAddr: '2110 E 3rd St, Greenville, NC, 27858',
      expectArv: 135000,
      expectMao: 84000,
      expectLao: 58800,
      maxMs: 15000,
    },
    {
      name: 'Dayton',
      qoAddr: '1329 Lamar St, Dayton, OH 45404',
      apAddr: '1329 Lamar St, Dayton, OH, 45404',
      expectArv: 140900,
      expectMao: 88720,
      expectLao: 62104,
      maxMs: 15000,
    },
  ];

  for (const c of cities) {
    // Fresh empty store per run so neither path rides on the other's cache
    const qoStore = memStore();
    T.setCacheStore(qoStore);
    const qoBody = CompAI.buildCompsRequest(c.qoAddr, { repairs: 30000 });
    const t0 = Date.now();
    const qoRes = await invokeHandler(qoBody);
    const qoMs = Date.now() - t0;

    const apStore = memStore();
    T.setCacheStore(apStore);
    const apBody = CompAI.buildCompsRequest(c.apAddr, { repairs: 30000 });
    const t1 = Date.now();
    const apRes = await invokeHandler(apBody);
    const apMs = Date.now() - t1;

    console.log(
      `[p0-19 parity] ${c.name}: QO=$${qoRes.arv}/$${qoRes.mao}/$${qoRes.lao} (${qoMs}ms, ${(qoRes.best3 || []).length} best3) | AP=$${apRes.arv}/$${apRes.mao}/$${apRes.lao} (${apMs}ms, ${(apRes.best3 || []).length} best3)`
    );

    assert.equal(qoRes.arv, apRes.arv, c.name + ' ARV parity');
    assert.equal(qoRes.mao, apRes.mao, c.name + ' MAO parity');
    assert.equal(qoRes.lao, apRes.lao, c.name + ' LAO parity');
    assert.deepEqual(
      (qoRes.best3 || []).map((x) => x.address),
      (apRes.best3 || []).map((x) => x.address),
      c.name + ' best3 comps parity'
    );

    assert.equal(qoRes.arv, c.expectArv, c.name + ' expected ARV');
    assert.equal(qoRes.mao, c.expectMao, c.name + ' expected MAO');
    assert.equal(qoRes.lao, c.expectLao, c.name + ' expected LAO');

    assert.ok(qoMs < c.maxMs, `${c.name} Quick Offer took ${qoMs}ms (budget <${c.maxMs}ms)`);
    assert.ok(apMs < c.maxMs, `${c.name} Analyze Property took ${apMs}ms (budget <${c.maxMs}ms)`);

    const vQo = CompAI.validate(qoRes, { address: c.qoAddr, expectedEngine: 'p0-15' });
    const vAp = CompAI.validate(apRes, { address: c.apAddr, expectedEngine: 'p0-15' });
    assert.equal(vQo.verdict, 'pass', c.name + ' Comp AI QO flags: ' + JSON.stringify(vQo.flags));
    assert.equal(vAp.verdict, 'pass', c.name + ' Comp AI AP flags: ' + JSON.stringify(vAp.flags));
  }
  T.setCacheStore(null);
});
