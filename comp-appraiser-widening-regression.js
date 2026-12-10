#!/usr/bin/env node
// Appraiser widening regression — Dec 9, 2026 (Troy: exact bed/bath
// always, widen radius/time like an appraiser, still give LOA).
'use strict';
const fs = require('fs');
const path = require('path');
const mod = require('./netlify/functions/realie-comps.js');
const T = mod._test;
let pass = 0, fail = 0;
function ok(cond, name) { if (cond) { pass++; } else { fail++; console.log('FAIL: ' + name); } }
const today = { y: 2026, mo: 12, d: 9 };
const subj = { beds: 3, baths: 1.5, sqft: 988, propertyType: 'SINGLE FAMILY' };
function comp(address, amount, beds, baths, sqft, dist, date) {
  return { address, amount, beds, baths, sqft, distance: dist, date,
    dateParts: { y: 2026, mo: 9, d: 1 }, ppsf: sqft ? amount / sqft : null, saleFlags: [] };
}
const exact = (n, amt, sqft, dist) => comp(n + ' Exact St', amt, 3, 1.5, sqft, dist, '2026-09-01');
const nonExact = (n, amt) => comp(n + ' Big St', amt, 4, 2, 1600, 0.3, '2026-09-01');

// 1. Normal pool >=3 exact: unchanged, no adjustment, no estimate label.
let r = T.analyzeComps(subj, [exact(1, 60000, 1000, .2), exact(2, 65000, 950, .3), exact(3, 70000, 1050, .4), nonExact(9, 150000)], today, { widened: false, radiusMi: 1, months: 18 });
ok(r.candidates.length === 3, 'normal: 3 exact candidates, non-exact excluded');
ok(r.appraiserEstimate === null, 'normal: no appraiser estimate');
ok(Math.round(r.indication) === 65000, 'normal: indication = plain mean 65000, got ' + r.indication);
ok(r.best.every(c => c.adjustedAmount == null), 'normal: no adjusted amounts');

// 2. Widened >=3 exact: sqft-adjusted indication, label, exact only.
r = T.analyzeComps(subj, [exact(1, 60000, 788, 1.4), exact(2, 65000, 988, 1.6), exact(3, 70000, 1188, 1.8), nonExact(9, 150000)], today, { widened: true, radiusMi: 2, months: 24 });
ok(r.candidates.length === 3, 'widened: non-exact never in math');
ok(!!r.appraiserEstimate, 'widened: estimate present');
ok(/Appraiser estimate/.test(r.confidenceText) && /2 mi \/ 24 months/.test(r.confidenceText) && /exact 3bd\/1\.5ba/.test(r.confidenceText), 'widened: label w/ params: ' + r.confidenceText);
ok(r.confidence === 'MEDIUM', 'widened step2 MEDIUM');
ok(r.best.every(c => c.adjustedAmount != null), 'widened: adjusted per comp');
// median ppsf of candidates ~65.79 -> rate ~32.9; adj: +200*32.9, 0, -200*32.9 -> mean stays ~65000
ok(Math.abs(r.indication - 65000) < 500, 'widened: adjusted indication ~65000, got ' + r.indication);
const small = r.best.find(c => c.sqft === 788), big = r.best.find(c => c.sqft === 1188);
ok(small.adjustedAmount > small.amount && big.adjustedAmount < big.amount, 'adjustment direction: smaller comp up, bigger down');

// 3. Widened step 3: LOW confidence.
r = T.analyzeComps(subj, [exact(1, 60000, 1000, 2.4), exact(2, 65000, 950, 2.6), exact(3, 70000, 1050, 2.8)], today, { widened: true, radiusMi: 3, months: 36 });
ok(r.confidence === 'LOW' && /3 mi \/ 36 months/.test(r.confidenceText), 'widened step3 LOW + params');

// 4. Still <3 exact after widening, no fallback allowed yet: shortfall named.
r = T.analyzeComps(subj, [exact(1, 60000, 1000, 2.4), nonExact(8, 90000), nonExact(9, 150000)], today, { widened: true, radiusMi: 3, months: 36 });
ok(r.bedBathMatch.shortfall === true && r.bedBathMatch.matched === 1, 'still thin: matched=1 shortfall');
ok(/widening the search to 3 mi \/ 36 months/.test(r.bedBathMatch.message), 'still thin: message names widening: ' + r.bedBathMatch.message);
ok(!r.appraiserEstimate, 'still thin: no widened-exact estimate');
// 4b. Dec 9 evening always-LOA: after full ladder, closest fallback prices LOW.
r = T.analyzeComps(subj, [exact(1, 60000, 1000, 2.4), nonExact(8, 90000), nonExact(9, 150000)], today, { widened: true, radiusMi: 15, months: 60, allowFallback: true });
ok(!!r.appraiserFallback && r.best.length === 3 && r.indication > 0 && r.confidence === 'LOW', 'always-LOA fallback: 3 picks + indication + LOW');

// 5. Steps + URL params are Realie's own.
ok(T.WIDEN_STEPS.length === 6 && T.WIDEN_STEPS[0].radius === 1 && T.WIDEN_STEPS[5].radius === 15 && T.WIDEN_STEPS[5].timeFrame === 60, 'widen steps to 15mi/60mo');
ok(/radius=2&timeFrame=24&maxResults=100/.test(T.buildCompsUrl(33.5, -86.8, T.WIDEN_STEPS[1])), 'step2 URL');
ok(/radius=1&timeFrame=18&maxResults=50/.test(T.buildCompsUrl(33.5, -86.8)), 'default URL unchanged');
ok(T.cacheKeyFor('825 18th Pl SW').startsWith('v10:'), 'cache v10 (Dec 10 fallback $/sqft outlier screen)');

// 6. Handler widening end-to-end (stubbed fetch): step1 0 exact -> step2 3 exact.
(async () => {
  process.env.REALIE_API_KEY = 'test-key';
  const subjectPayload = { property: {
    parcelId: 'P1', address: '825 18th Pl SW', city: 'Birmingham', state: 'AL', zipCode: '35211',
    roomInformation: { bedCount: 3, fullBathCount: 1, halfBathCount: 1 },
    buildingInformation: { buildings: [{ livingArea: 988, actualYearBuilt: 1973 }] },
    coordinates: { latitude: 33.49, longitude: -86.85 },
    propertyType: 'SINGLE FAMILY',
  } };
  function rawComp(addr, price, beds, baths, sqft, latOff) {
    return { address: addr, transferPrice: price, transferDateObject: '2026-09-01',
      totalBedrooms: beds, totalBathrooms: baths, realieSquareFootage: sqft,
      latitude: 33.49 + latOff, longitude: -86.85 };
  }
  const calls = [];
  global.fetch = async (url) => {
    calls.push(String(url));
    let data;
    if (String(url).includes('/property/address')) data = subjectPayload;
    else if (String(url).includes('radius=1&')) data = { comparables: [rawComp('1 Big St', 90000, 4, 2, 1600, .002), rawComp('2 Big St', 95000, 3, 1, 1100, .003), rawComp('3 Big St', 85000, 2, 1, 800, .004)] };
    else data = { comparables: [rawComp('4 Exact St', 60000, 3, 1.5, 900, .02), rawComp('5 Exact St', 65000, 3, 1.5, 1000, .025), rawComp('6 Exact St', 70000, 3, 1.5, 1100, .03)] };
    return { ok: true, status: 200, text: async () => JSON.stringify(data) };
  };
  T._clearMemCache();
  const res = await mod.handler({ httpMethod: 'GET', queryStringParameters: { address: '825 18th Pl SW, Birmingham, AL 35211' }, headers: {} });
  const body = JSON.parse(res.body);
  ok(res.statusCode === 200 && body.matched === true, 'handler: matched');
  ok(calls.filter(u => u.includes('comparables')).length === 2, 'handler: widened once (2 comps calls), got ' + calls.length);
  ok(body.comps.bedBathMatch.matched === 3 && body.comps.bedBathMatch.widened === true, 'handler: 3 exact after widening');
  ok(!!body.comps.appraiserEstimate && /2 mi \/ 24 months/.test(body.comps.appraiserEstimate.label), 'handler: estimate label');
  ok(body.comps.best.length === 3 && body.comps.best.every(c => c.beds === 3 && Number(c.baths) === 1.5), 'handler: best all exact 3/1.5');
  ok(body.tokensSpent === 3, 'handler: tokens 1 subject + 2 comps = 3, got ' + body.tokensSpent);

  // 7. UI wiring: adjusted math both surfaces.
  const idx = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const conv = fs.readFileSync(path.join(__dirname, 'conversations.html'), 'utf8');
  ok(idx.includes('r.adjustedAmount != null ? r.adjustedAmount : r.amount'), 'index: adjusted in pick avg');
  ok(idx.includes('Appraiser estimate — widened search'), 'index: widened banner');
  ok(conv.includes('r.adjustedAmount != null ? r.adjustedAmount : r.amount'), 'conversations: adjusted in Run Comps ARV');

  console.log('comp-appraiser-widening: ' + pass + ' pass, ' + fail + ' fail');
  process.exit(fail ? 1 : 0);
})();
