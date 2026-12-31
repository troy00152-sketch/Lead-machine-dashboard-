'use strict';
/* Dayton live regression (Dec 31, 4249548): when gis.mcohio.org fails, is blocked,
   or is slow, Dayton came back "subject parcel not found" / 0 anchors, REVIEW,
   dollars withheld. A failed read must be reported as source unavailable, and a
   previously verified county record (last-good) may be shown as SCREEN/REVIEW
   only — never Approved, never invented. */
const test = require('node:test');
const assert = require('node:assert/strict');
const ce = require('../netlify/functions/cc-county-evidence.js');
const gc = require('../netlify/functions/gemini-comps.js');

const Q = { street: '1329 Lamar St', city: 'Dayton', state: 'OH', zip: '45404' };
function memStore() {
  const m = new Map();
  return { m, async get(k) { return m.has(k) ? JSON.parse(m.get(k)) : null; }, async setJSON(k, v) { m.set(k, JSON.stringify(v)); } };
}
function withFetch(mode, delay, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    const u = String(url && url.url ? url.url : url);
    if (/mcohio|mcrealestate/i.test(u)) {
      if (mode === 'fail') throw new TypeError('fetch failed');
      if (mode === '403') return new Response('blocked', { status: 403 });
      if (mode === 'slow') await new Promise(r => setTimeout(r, delay));
      if (mode === 'slow-gis' && /mcohio/i.test(u)) await new Promise(r => setTimeout(r, delay));
    }
    return real(url, opts);
  };
  return Promise.resolve().then(fn).finally(() => { globalThis.fetch = real; });
}

test('dayton: healthy Montgomery source still returns the verified Dayton record', { timeout: 60000 }, async () => {
  const st = memStore(); ce.setEvidenceStoreForTest(st);
  try {
    const r = await ce.evidenceFor(Q, null, {}, { bypassCache: true, deadlineMs: 18000 });
    assert.ok(r.subjectFacts && r.subjectFacts.apn === 'R72 05204 0092', 'subject APN');
    assert.ok(r.verifiedAnchorCount >= 3, 'verified anchors ' + r.verifiedAnchorCount);
    assert.ok(!r.sourceUnavailable);
    const lg = [...st.m.keys()].filter(k => k.startsWith('lastgood:'));
    assert.equal(lg.length, 1, 'last-good written: ' + [...st.m.keys()].join(','));
    assert.ok(!/ev\d/.test(lg[0]), 'last-good key is not tied to evidence version');
  } finally { ce.setEvidenceStoreForTest(null); }
});

for (const mode of ['fail', '403']) {
  test('dayton: Montgomery source ' + mode + ' -> source unavailable, last-good served as REVIEW only', { timeout: 60000 }, async () => {
    const st = memStore(); ce.setEvidenceStoreForTest(st);
    try {
      await ce.evidenceFor(Q, null, {}, { bypassCache: true, deadlineMs: 18000 });
      const r = await withFetch(mode, 0, () => ce.evidenceFor(Q, null, {}, { bypassCache: true, deadlineMs: 18000 }));
      assert.equal(r.lastGoodFallback, true, 'last-good used: ' + JSON.stringify({ status: r.status, reason: r.reason }));
      assert.match(String(r.status), /LAST-GOOD county record from \d{4}-\d{2}-\d{2}/);
      assert.equal(r.subjectFacts.apn, 'R72 05204 0092');
      assert.ok(r.verifiedAnchorCount >= 3);
    } finally { ce.setEvidenceStoreForTest(null); }
  });
}

test('dayton: source failure with no last-good says source unavailable, not "parcel not found"', { timeout: 60000 }, async () => {
  const st = memStore(); ce.setEvidenceStoreForTest(st);
  try {
    const r = await withFetch('fail', 0, () => ce.evidenceFor(Q, null, {}, { bypassCache: true, deadlineMs: 18000 }));
    assert.equal(r.sourceUnavailable, true);
    assert.ok(!r.lastGoodFallback);
    assert.match(String(r.reason || r.status), /source unavailable/);
    assert.doesNotMatch(String(r.reason || ''), /subject parcel not found/);
  } finally { ce.setEvidenceStoreForTest(null); }
});

test('dayton: last-good older than 30 days is not served', { timeout: 60000 }, async () => {
  const st = memStore(); ce.setEvidenceStoreForTest(st);
  try {
    await ce.evidenceFor(Q, null, {}, { bypassCache: true, deadlineMs: 18000 });
    for (const [k, v] of st.m) if (k.startsWith('lastgood:')) { const o = JSON.parse(v); o._lastGoodAt = Date.now() - 31 * 864e5; st.m.set(k, JSON.stringify(o)); }
    const r = await withFetch('fail', 0, () => ce.evidenceFor(Q, null, {}, { bypassCache: true, deadlineMs: 18000 }));
    assert.ok(!r.lastGoodFallback);
  } finally { ce.setEvidenceStoreForTest(null); }
});

test('dayton: approval and caches refuse a last-good fallback payload', () => {
  const p = { status: 'ok', arv: 140900, mao: 88720, lao: 62104, stampable: true, headlineProvenance: 'exact3',
    exact3EvidenceComplete: true, anchorCount: 3, isLot: false, repairs: 30000,
    subject: { address: '1329 Lamar St, Dayton, OH 45404' }, best3: [],
    countyEvidence: { lastGoodFallback: true, lastGoodDate: '2026-12-31' } };
  assert.equal(gc._test.valuationApprovedFor(p), false);
  assert.equal(gc._test.screenFallbackRecord(Object.assign({}, p, { subject: { address: p.subject.address, apn: 'R72 05204 0092' } })), null);
});

test('dayton: end-to-end handler — source down after a good read shows last-good SCREEN, not Approved', { timeout: 120000 }, async () => {
  process.env.GATE_SECRET = process.env.GATE_SECRET || 'dayton-test';
  const crypto = require('node:crypto');
  const CompAI = require('../assets/comp-ai.js');
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const cookie = 'lm_auth=' + exp + '.' + crypto.createHmac('sha256', process.env.GATE_SECRET).update(String(exp)).digest('hex');
  const run = async () => {
    const body = CompAI.buildCompsRequest('1329 Lamar St, Dayton, OH 45404', { repairs: 30000, compAiFresh: true });
    const res = await gc.handler({ httpMethod: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
    return JSON.parse(res.body);
  };
  const st = memStore(); ce.setEvidenceStoreForTest(st);
  const realEv = ce.evidenceFor;
  try {
    // gemini-comps calls countyEvidence.evidenceFor with the Lambda event; give it one so the store engages.
    const good = await run();
    assert.equal(good.arv, 140900);
    const down = await withFetch('403', 0, run);
    console.log('[dayton e2e] good', good.arv, good.valuationApproved, '| down', down.arv, down.valuationApproved, down.panelStatus, down.countyEvidence && down.countyEvidence.lastGoodFallback);
    assert.equal(down.valuationApproved, false, 'last-good never approved');
    if (down.countyEvidence && down.countyEvidence.lastGoodFallback) assert.equal(down.arv, 140900);
  } finally { ce.setEvidenceStoreForTest(null); void realEv; }
});

test('dayton: 6 concurrent runs all settle APPROVED $140,900 / $88,720 / $62,104', { timeout: 120000 }, async () => {
  process.env.GATE_SECRET = process.env.GATE_SECRET || 'dayton-test';
  const crypto = require('node:crypto');
  const CompAI = require('../assets/comp-ai.js');
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const cookie = 'lm_auth=' + exp + '.' + crypto.createHmac('sha256', process.env.GATE_SECRET).update(String(exp)).digest('hex');
  const runOne = async () => {
    const body = CompAI.buildCompsRequest('1329 Lamar St, Dayton, OH 45404', { repairs: 30000, compAiFresh: true });
    const res = await gc.handler({ httpMethod: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
    return JSON.parse(res.body);
  };
  const results = await Promise.all([1, 2, 3, 4, 5, 6].map(runOne));
  for (const [i, d] of results.entries()) {
    assert.equal(d.arv, 140900, 'run ' + (i + 1) + ' arv ' + d.arv + ' status=' + (d.countyEvidence && d.countyEvidence.status));
    assert.equal(d.mao, 88720, 'run ' + (i + 1) + ' mao');
    assert.equal(d.lao, 62104, 'run ' + (i + 1) + ' lao');
    assert.equal(d.valuationApproved, true, 'run ' + (i + 1) + ' approved');
  }
});

test('dayton: slow-but-within-budget GIS (2s added latency per GIS call) still settles APPROVED $140,900', { timeout: 90000 }, async () => {
  process.env.GATE_SECRET = process.env.GATE_SECRET || 'dayton-test';
  const crypto = require('node:crypto');
  const CompAI = require('../assets/comp-ai.js');
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const cookie = 'lm_auth=' + exp + '.' + crypto.createHmac('sha256', process.env.GATE_SECRET).update(String(exp)).digest('hex');
  const body = CompAI.buildCompsRequest('1329 Lamar St, Dayton, OH 45404', { repairs: 30000, compAiFresh: true });
  const d = await withFetch('slow-gis', 2000, async () => {
    const res = await gc.handler({ httpMethod: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
    return JSON.parse(res.body);
  });
  assert.equal(d.arv, 140900, 'slow GIS arv=' + d.arv + ' status=' + (d.countyEvidence && d.countyEvidence.status));
  assert.equal(d.mao, 88720);
  assert.equal(d.lao, 62104);
  assert.equal(d.valuationApproved, true);
});

test('taylor: county normalization prevents "Beaufort County, NC County, NC" on second run', { timeout: 90000 }, async () => {
  process.env.GATE_SECRET = process.env.GATE_SECRET || 'dayton-test';
  const crypto = require('node:crypto');
  const CompAI = require('../assets/comp-ai.js');
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const cookie = 'lm_auth=' + exp + '.' + crypto.createHmac('sha256', process.env.GATE_SECRET).update(String(exp)).digest('hex');
  const runWithCounty = async (county) => {
    const body = CompAI.buildCompsRequest('1310 Taylor Rd, Chocowinity, NC 27817', {
      subject: { address: '1310 Taylor Rd, Chocowinity, NC 27817', county: county || null },
      repairs: 30000, compAiFresh: true
    });
    const res = await gc.handler({ httpMethod: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
    return JSON.parse(res.body);
  };
  const r1 = await runWithCounty(null);
  const r2 = await runWithCounty('Beaufort County, NC');
  assert.equal(r1.arv, 246000, 'r1 arv');
  assert.equal(r2.arv, 246000, 'r2 arv');
  assert.equal(r1.mao, null, 'r1 mao withheld');
  assert.equal(r2.mao, null, 'r2 mao withheld');
  assert.equal(r1.countyEvidence && r1.countyEvidence.county, 'Beaufort County, NC');
  assert.equal(r2.countyEvidence && r2.countyEvidence.county, 'Beaufort County, NC');
  assert.doesNotMatch(String(r2.countyEvidence && r2.countyEvidence.county), /County, NC County/i);
  const v = CompAI.validate(r2, { address: '1310 Taylor Rd, Chocowinity, NC 27817', county: 'Beaufort County, NC' });
  assert.equal(v.verdict, 'pass', 'Comp AI validate pass: ' + JSON.stringify(v.reasons));
});

test('shared display: listed shows Screen trio (not approved, LISTED), missing identity withholds, Taylor withholds MAO/LAO, pending shows Checking listing', () => {
  const Disp = require('../assets/cc-comps-display.js');
  const listed2224 = Disp.decide(
    { status: 'ok', arv: 110900, mao: 56630, lao: 39641, subject: { address: '2224 W 44th St, Jacksonville, FL 32209', apn: '044061-0000' } },
    { listing: { listed: true, status: 'active', price: 90000, mls: '2127173' } }
  );
  assert.equal(listed2224.showArv, true);
  assert.equal(listed2224.showMao, true);
  assert.equal(listed2224.showLao, true);
  assert.equal(listed2224.listed, true);
  assert.equal(listed2224.phase, 'screen');
  assert.match(listed2224.label, /NOT APPROVED.*LISTED/);

  const missing2207 = Disp.decide({ status: 'ok', arv: 252000, mao: 180930, lao: 126651, subject: { address: '2207 E 3rd St, Greenville, NC 27858', apn: null, legal: 'NOT FOUND' } });
  assert.equal(missing2207.showArv, false);
  assert.equal(missing2207.showMao, false);

  const taylor = Disp.decide({ status: 'ok', arv: 246000, mao: null, lao: null, maoWithheldReason: 'ambiguous owners', subject: { address: '1310 Taylor Rd, Chocowinity, NC 27817', legalAmbiguous: true } });
  assert.equal(taylor.showArv, true);
  assert.equal(taylor.withholdMao, true);
  assert.equal(taylor.showMao, false);

  const daytonPending = Disp.decide({ status: 'ok', arv: 140900, mao: 88720, lao: 62104, subject: { address: '1329 Lamar St, Dayton, OH 45404', apn: 'R72 05204 0092' } }, { approvalPending: true });
  assert.equal(daytonPending.checking, true);
  assert.equal(daytonPending.label, 'Checking listing…');
});
