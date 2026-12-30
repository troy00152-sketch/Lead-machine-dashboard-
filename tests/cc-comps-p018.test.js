'use strict';
/* p0-18 comprehensive comps tests:
   1. Birmingham parity (Analyze Property vs Quick Offer share one pipeline; spec-less 2025 new-build cache rejected; selected-vs-context label & off-by-one date fixed)
   2. Greenville (Pitt County) bounded queries finish well within budget and return real comps ($175,183)
   3. Dayton (Montgomery County) bounded GIS + mcrealestate.org cap finishes well within budget ($140,900)
   4. Sidebar build stamp synced to 2026-12-29.p0-19-comps-unified
   5. Non-disclosure state exclusion untouched
*/
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

process.env.GATE_SECRET = 'p0-18-unit-test-secret';
const ROOT = path.resolve(__dirname, '..');
const gemini = require(path.join(ROOT, 'netlify/functions/gemini-comps.js'));
const ev = require(path.join(ROOT, 'netlify/functions/cc-county-evidence.js'));
const T = gemini._test;
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const piJs = fs.readFileSync(path.join(ROOT, 'assets/property-intelligence.js'), 'utf8');

function cookie() {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return 'lm_auth=' + exp + '.' + crypto.createHmac('sha256', process.env.GATE_SECRET).update(String(exp)).digest('hex');
}
function memStore() {
  const mem = new Map();
  return { mem,
    async get(k) { return mem.has(k) ? JSON.parse(mem.get(k)) : null; },
    async setJSON(k, v) { mem.set(k, JSON.stringify(v)); },
    async delete(k) { mem.delete(k); },
    async list() { return { blobs: [] }; } };
}
async function callGemini(body) {
  const r = await gemini.handler({ httpMethod: 'POST', headers: { cookie: cookie() }, body: JSON.stringify(body) });
  return JSON.parse(r.body);
}

test('p0-18: Birmingham parity — Analyze Property and Quick Offer return identical ARV/MAO/LAO ($74,323 / $31,026 / $21,718) and reject spec-less 2025 new-build cache', async () => {
  const store = memStore();
  T.setCacheStore(store);
  // Plant a poisoned spec-less 2025 new-build freeze ($116,935 = $179,900 * 0.65)
  const poisoned = {
    status: 'ok', deterministic: true, engineVersion: 'p0-15', arv: 116935, mao: 60854, lao: 42598,
    subject: { address: '1309 1st Ct W, Birmingham, AL 35208', beds: null, baths: null, sqft: null, yearBuilt: null },
    best3: [
      { address: '1308 1ST CT W, Birmingham, AL 35208', amount: 179900, adjustedAmount: 116935, date: '2026-08-27', beds: 3, baths: 2, sqft: 1178, yearBuilt: 2025, source: 'Jefferson County AL CAPture assessor deed record', sourceRef: 'p1', soldStatus: 'recorded sale', verified: true },
      { address: '1312 1ST CT W, Birmingham, AL 35208', amount: 177000, adjustedAmount: 115050, date: '2026-03-16', beds: 3, baths: 2, sqft: 1182, yearBuilt: 2025, source: 'Jefferson County AL CAPture assessor deed record', sourceRef: 'p2', soldStatus: 'recorded sale', verified: true },
      { address: '1330 1ST CT W, Birmingham, AL 35208', amount: 182500, adjustedAmount: 118625, date: '2025-04-29', beds: 3, baths: 2, sqft: 1178, yearBuilt: 2025, source: 'Jefferson County AL CAPture assessor deed record', sourceRef: 'p3', soldStatus: 'recorded sale', verified: true },
    ]
  };
  for (const k of T.canonicalFreezeKeys({ address: '1309 1st Ct W, Birmingham, AL 35208' })) await store.setJSON(k, poisoned);

  const quickOfferReq = { subject: { address: '1309 1st Ct W, Birmingham, AL 35208' }, sales: [], repairs: 30000, budgetMs: 14000 };
  const analyzeReq = { subject: { address: '1309 1st Ct W, Birmingham, AL 35208', beds: null, baths: null, sqft: null, county: null, apn: null }, sales: [], repairs: 30000, budgetMs: 14000 };

  const t0 = Date.now();
  const rQuick = await callGemini(quickOfferReq);
  const dtQuick = Date.now() - t0;
  const rAnalyze = await callGemini(analyzeReq);

  assert.equal(rQuick.arv, rAnalyze.arv, 'Quick Offer and Analyze Property ARV must match');
  assert.equal(rQuick.mao, rAnalyze.mao, 'Quick Offer and Analyze Property MAO must match');
  assert.equal(rQuick.lao, rAnalyze.lao, 'Quick Offer and Analyze Property LAO must match');
  assert.equal(rQuick.arv, 74323, 'Birmingham 1930 house must not price off 2025 new-builds ($116,935)');
  assert.equal(rQuick.mao, 31026);
  assert.equal(rQuick.lao, 21718);
  assert.ok(dtQuick < 15000, 'Birmingham finished in ' + dtQuick + 'ms');
  assert.ok(!(rQuick.best3 || []).some(c => /1613 1ST CT W/i.test(c.address)), '2017 stale sale excluded');
  assert.ok(!(rQuick.best3 || []).some(c => /1308 1ST CT W/i.test(c.address)), '2025 new-build excluded for 1930 subject');
});

test('p0-18: Greenville (Pitt County NC) finishes well within budget (<15s) and returns verified comps', async () => {
  T.setCacheStore(memStore());
  const t0 = Date.now();
  const d = await callGemini({ subject: { address: '2110 E 3rd St, Greenville, NC 27858' }, sales: [], repairs: 30000, budgetMs: 14000 });
  const dt = Date.now() - t0;
  assert.ok(dt < 15000, 'Greenville took ' + dt + 'ms (must be <15s)');
  assert.equal(d.status, 'ok');
  assert.ok(d.arv > 0, 'Greenville must produce an ARV, got ' + d.arv + ' (' + d.insufficientReason + ')');
  assert.ok(Array.isArray(d.best3) && d.best3.length >= 1, 'Greenville must return verified comps');
  assert.ok(d.compAi && (d.compAi.outcome === 'pass' || d.compAi.outcome === 'fixed'), 'compAi=' + (d.compAi && d.compAi.outcome));
});

test('p0-18: Dayton (Montgomery County OH) finishes well within budget (<15s) with ARV $140,900 / MAO $88,720 / LAO $62,104', async () => {
  T.setCacheStore(memStore());
  const t0 = Date.now();
  const d = await callGemini({ subject: { address: '1329 Lamar St, Dayton, OH 45404' }, sales: [], repairs: 30000, budgetMs: 14000 });
  const dt = Date.now() - t0;
  assert.ok(dt < 15000, 'Dayton took ' + dt + 'ms (must be <15s)');
  assert.equal(d.status, 'ok');
  assert.equal(d.arv, 140900);
  assert.equal(d.mao, 88720);
  assert.equal(d.lao, 62104);
  assert.ok(d.compAi && (d.compAi.outcome === 'pass' || d.compAi.outcome === 'fixed'), 'compAi=' + (d.compAi && d.compAi.outcome));
});

test('p0-18: UI fixes — sidebar build stamp p0-18, no contradictory context-only label, fmtDate no UTC-5 day shift, bounded retry, PI parity, non-disclosure intact', async () => {
  // Sidebar build label
  assert.match(html, /window.CC_BUILD_STAMP = '2026-12-29.p0-19-comps-unified';/);
  assert.match(html, /id="ccBuildStamp"[^>]*>Build 2026-12-29.p0-19-comps-unified</);
  assert.doesNotMatch(html, /final-elite-r21-hangup-wrap/);
  // Contradictory context-only label removed from mergeCanonicalAnchorsToMap
  assert.doesNotMatch(html, /canonical anchor — context only, not a selected comp/);
  // Slow double-retry guard
  assert.ok(html.includes('const _fastEnough = () => (Date.now() - askT0) < 12000;'));
  // PI uses same budgetMs: 14000
  assert.match(piJs, /repairs: 30000, budgetMs: 14000,/);
  // fmtDate parses YYYY-MM-DD at local noon (no 1-day-earlier shift in UTC-5)
  const fnMatch = html.match(/function fmtDate\(iso\)\{[^\n]+\}/);
  assert.ok(fnMatch, 'fmtDate missing');
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(fnMatch[0], ctx);
  assert.match(ctx.fmtDate('2026-08-27'), /27/, '2026-08-27 must render day 27, not 26');
  // Non-disclosure exclusion intact
  const tx = await ev.evidenceFor({ address: '100 Main St, Austin, TX 78701', state: 'TX' }, null, null, { bypassCache: true });
  assert.equal(tx.excluded, true);
});
