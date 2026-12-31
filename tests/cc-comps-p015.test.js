'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

process.env.GATE_SECRET = 'p0-15-unit-test-secret';
const ROOT = path.resolve(__dirname, '..');
const gemini = require(path.join(ROOT, 'netlify/functions/gemini-comps.js'));
const T = gemini._test;

function makeAuthCookie() {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const sig = crypto.createHmac('sha256', process.env.GATE_SECRET).update(String(exp)).digest('hex');
  return 'lm_auth=' + exp + '.' + sig;
}

function makeMemStore() {
  const mem = new Map();
  return {
    mem,
    async get(k) { return mem.has(k) ? JSON.parse(mem.get(k)) : null; },
    async setJSON(k, v) { mem.set(k, JSON.stringify(v)); },
    async delete(k) { mem.delete(k); },
    async list(o) {
      const p = (o && o.prefix) || '';
      return { blobs: [...mem.keys()].filter(k => k.startsWith(p)).map(key => ({ key })) };
    }
  };
}

test('Bug 1: cc-county-evidence cache key is versioned to ev9-p0-15', () => {
  const evSrc = fs.readFileSync(path.join(ROOT, 'netlify/functions/cc-county-evidence.js'), 'utf8');
  assert.match(evSrc, /const EVIDENCE_CACHE_VERSION = 'ev10-p0-23'/);
  assert.doesNotMatch(evSrc, /return 'ev8-density2:'/);
});

test('Bug 1: 2017 sale (1613 1st Ct W) and bed/bath mismatches cannot be selected through widened/ultra fallback', () => {
  const bhamSubject = {
    address: '1309 1st Ct W, Birmingham, AL 35208',
    apn: '29 00 04 2 035 003.000',
    county: 'Jefferson County, AL',
    beds: 4, baths: 1, sqft: 1056, yearBuilt: 1930
  };
  // Pool of sales outside T0-T4 (>24mo): 2017 3bd/1ba (1613 1st Ct W), 2023 3bd/1ba (bed mismatch), 2017 4bd/1ba (stale >60mo), 2021 4bd/2ba (bath mismatch)
  const staleAndMismatchedPool = [
    { address: '1613 1ST CT W, Birmingham, AL 35208', amount: 130000, date: '2017-09-06', beds: 3, baths: 1, sqft: 1188, distance: 0.27, source: 'Jefferson County AL CAPture deed record', sourceRef: 'parcel-1613', soldStatus: 'recorded sale', verified: true },
    { address: '1321 2ND AVE W, Birmingham, AL 35208', amount: 99500, date: '2023-11-06', beds: 3, baths: 1, sqft: 1154, distance: 0.07, source: 'Jefferson County AL CAPture deed record', sourceRef: 'parcel-1321', soldStatus: 'recorded sale', verified: true },
    { address: '1510 1ST CT W, Birmingham, AL 35208', amount: 70200, date: '2019-03-18', beds: 4, baths: 2, sqft: 1730, distance: 0.18, source: 'Jefferson County AL CAPture deed record', sourceRef: 'parcel-1510', soldStatus: 'recorded sale', verified: true },
    { address: '1620 1ST CT W, Birmingham, AL 35208', amount: 175000, date: '2021-12-10', beds: 4, baths: 2, sqft: 2565, distance: 0.29, source: 'Jefferson County AL CAPture deed record', sourceRef: 'parcel-1620', soldStatus: 'recorded sale', verified: true },
    { address: '1699 1ST CT W, Birmingham, AL 35208', amount: 120000, date: '2017-05-01', beds: 4, baths: 1, sqft: 1080, distance: 0.25, source: 'Jefferson County AL CAPture deed record', sourceRef: 'parcel-1699', soldStatus: 'recorded sale', verified: true },
  ];
  const det = T.deterministicComps(bhamSubject, staleAndMismatchedPool, null);
  assert.equal(det.best3.length, 0, 'stale 2017 sales and bed/bath mismatches must not be selected');
  assert.equal(det.arv, null);

  const with1305 = staleAndMismatchedPool.concat([
    { address: '1305 4TH AVE W, Birmingham, AL 35208', amount: 72000, date: '2024-06-04', beds: null, baths: 1, sqft: 992, distance: 0.27, source: 'Jefferson County AL CAPture deed record', sourceRef: 'parcel-1305', soldStatus: 'recorded sale', verified: true }
  ]);
  const det2 = T.deterministicComps(bhamSubject, with1305, null);
  assert.ok(det2.best3.some(b => /1305 4TH AVE W/i.test(b.address)), '1305 4TH AVE W should be selected');
  assert.ok(!det2.best3.some(b => /1613 1ST CT W/i.test(b.address)), '1613 1ST CT W must never be selected');
});

test('Bug 2: server cachedSubjectMatches blocks Dayton cache bleed into Greenville via APN keys', async () => {
  assert.equal(T.cachedSubjectMatches(
    { address: '1329 Lamar St, Dayton, OH 45404' },
    { address: '2110 E 3rd St, Greenville, NC 27858' }
  ), false);
  assert.equal(T.cachedSubjectMatches(
    { address: '2110 E 3rd St, Greenville, NC 27858' },
    { address: '2110 East 3rd Street, Greenville, NC 27858' }
  ), true);

  const store = makeMemStore();
  T.setCacheStore(store);

  const daytonPayload = {
    status: 'ok', deterministic: true, engineVersion: 'p0-15',
    arv: 140900, arvLow: 128000, arvHigh: 150000, mao: 88720, lao: 62104,
    stampable: true, approved: true,
    subject: { address: '1329 Lamar St, Dayton, OH 45404', apn: 'R72 05204 0092', county: 'Montgomery County, OH', beds: 2, baths: 1, sqft: 896 },
    best3: [
      { address: '417 Brandt St, Dayton, OH 45404', amount: 128000, adjustedAmount: 128000, date: '2026-12-15', beds: 2, baths: 1, sqft: 886, distance: 0.72, source: 'Montgomery County OH', sourceRef: 'p1', soldStatus: 'recorded sale' },
      { address: '2120 Bickmore Ave, Dayton, OH 45404', amount: 140900, adjustedAmount: 140900, date: '2026-11-30', beds: 2, baths: 1, sqft: 912, distance: 0.76, source: 'Montgomery County OH', sourceRef: 'p2', soldStatus: 'recorded sale' },
      { address: '435 Grove Ave, Dayton, OH 45404', amount: 150000, adjustedAmount: 150000, date: '2026-03-12', beds: 2, baths: 1, sqft: 812, distance: 0.14, source: 'Montgomery County OH', sourceRef: 'p3', soldStatus: 'recorded sale' }
    ]
  };
  const apnSuffix = 'apn-r72052040092-montgomery-oh';
  await store.setJSON('canonical-freeze:p0-15:' + apnSuffix, daytonPayload);
  await store.setJSON('screen-fallback:p0-15:' + apnSuffix, Object.assign({ v: 1, cachedAt: Date.now() }, daytonPayload));
  await store.setJSON('headline:p0-15:' + apnSuffix, { arv: 140900, subjectAddress: '1329 Lamar St, Dayton, OH 45404', source: 'exact3' });
  await store.setJSON('anchors:p0-15:' + apnSuffix, { anchors: daytonPayload.best3, subjectAddress: '1329 Lamar St, Dayton, OH 45404', cachedAt: Date.now() });

  const r = await gemini.handler({
    httpMethod: 'POST',
    headers: { cookie: makeAuthCookie() },
    body: JSON.stringify({
      subject: { address: '2110 E 3rd St, Greenville, NC 27858', apn: 'R72 05204 0092', county: 'Montgomery County, OH' },
      sales: [], repairs: 30000, budgetMs: 100
    })
  });
  const d = JSON.parse(r.body);
  assert.notEqual(d.arv, 140900, 'Greenville must never inherit Dayton ARV $140,900');
  assert.ok(!(d.best3 || []).some(b => /Dayton|Brandt|Bickmore|Grove/i.test(b.address)), 'Greenville must never return Dayton comps');
});

test('Bug 2: client index.html subject guards and inline script syntax', () => {
  for (const file of ['index.html', 'conversations.html']) {
    const html = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const re = /<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi;
    let m, count = 0;
    while ((m = re.exec(html))) {
      if (!m[1].trim()) continue;
      new vm.Script(m[1], { filename: file + '#script' + count });
      count++;
    }
    assert.ok(count > 0, file + ' should have inline scripts');
  }
  const idxHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.match(idxHtml, /function compPayloadMatchesAddr\(/);
  assert.match(idxHtml, /ccScreenCacheV2:p0-15:/);
  assert.match(idxHtml, /s\.v !== 10/);
  assert.match(idxHtml, /c\.d\.engineVersion !== 'p0-15'/);

  const fnSame = idxHtml.match(/function compAddrSameHouse\([\s\S]*?\n\}/)[0];
  const fnMatch = idxHtml.match(/function compPayloadMatchesAddr\([\s\S]*?\n\}/)[0];
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(fnSame + '\n' + fnMatch, ctx);
  assert.equal(ctx.compPayloadMatchesAddr({ subject: { address: '1329 Lamar St, Dayton, OH 45404' } }, '2110 E 3rd St, Greenville, NC 27858'), false);
  assert.equal(ctx.compPayloadMatchesAddr({ subject: { address: '2110 E 3rd St, Greenville, NC 27858' } }, '2110 E 3rd St, Greenville, NC 27858'), true);
});

test('Control: Dayton deterministic comps stay ARV $140,900 / MAO $88,720 / LAO $62,104', () => {
  const daytonSubj = { address: '1329 Lamar St, Dayton, OH 45404', beds: 2, baths: 1, sqft: 896, yearBuilt: 1920 };
  const daytonSales = [
    { address: '417 BRANDT ST, Dayton, OH 45404', amount: 128000, date: '2026-12-15', beds: 2, baths: 1, sqft: 886, distance: 0.72, source: 'Montgomery County OH', sourceRef: 'r1', soldStatus: 'recorded sale', verified: true },
    { address: '2120 BICKMORE AVE, Dayton, OH 45404', amount: 140900, date: '2026-11-30', beds: 2, baths: 1, sqft: 912, distance: 0.76, source: 'Montgomery County OH', sourceRef: 'r2', soldStatus: 'recorded sale', verified: true },
    { address: '435 GROVE AVE, Dayton, OH 45404', amount: 150000, date: '2026-03-12', beds: 2, baths: 1, sqft: 812, distance: 0.14, source: 'Montgomery County OH', sourceRef: 'r3', soldStatus: 'recorded sale', verified: true }
  ];
  const det = T.deterministicComps(daytonSubj, daytonSales, null);
  assert.equal(det.arv, 140900);
  const mao = Math.round((det.arv - 30000) * 0.80);
  const lao = Math.round(mao * 0.7);
  assert.equal(mao, 88720);
  assert.equal(lao, 62104);
});
