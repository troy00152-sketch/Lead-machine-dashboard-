'use strict';
/* Dec31 comps regressions ported from Allister's dec31 suite, adapted to this design.
   Skipped on purpose: his same-day partial SCREEN freeze (replaced by the
   all-or-nothing un-enriched rule, partial never cached) and his server
   mode=cached-read (Conversations hydrates from the shared browser cache instead). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.resolve(__dirname, '..');
process.env.GATE_SECRET = process.env.GATE_SECRET || 'dec31-local-test';
const gc = require(path.join(ROOT, 'netlify/functions/gemini-comps.js'));
const ce = require(path.join(ROOT, 'netlify/functions/cc-county-evidence.js'));
const det = require(path.join(ROOT, 'netlify/functions/cc-comps-deterministic.js'));

test('dec31: mergePittNcpts ambiguity sticky — single parcel never fills ambiguous', () => {
  const pitt = { subjectFacts: { beds: 2, baths: 2, sqft: 940, apn: null, legal: null, owner: null,
      legalAmbiguous: true, legalCandidates: [{ apn: 'A1', legal: 'LOT A' }, { apn: 'A2', legal: 'LOT B' }],
      legalStatus: 'AMBIGUOUS — 2 county parcels match this address' }, anchors: [] };
  const fb = { subjectFacts: { beds: 2, baths: 2, sqft: 940, apn: 'A1', legal: 'LOT A', owner: 'X' }, anchors: [] };
  const m = ce.mergePittNcpts(pitt, fb);
  assert.equal(m.subjectFacts.legalAmbiguous, true);
  assert.equal(m.subjectFacts.apn, null);
  assert.equal(m.subjectFacts.legal, null);
  assert.equal(m.subjectFacts.owner, null);
  assert.equal(m.subjectFacts.legalCandidates.length, 2);
  const pittOnly = { subjectFacts: null, anchors: [] };
  const m2 = ce.mergePittNcpts(Object.assign({}, pittOnly, { subjectFacts: fb.subjectFacts }),
    { subjectFacts: pitt.subjectFacts, anchors: [] }); // fallback side ambiguous
  assert.equal(m2.subjectFacts.apn, null);
  assert.equal(m2.subjectFacts.legalAmbiguous, true);
  const clean = ce.mergePittNcpts({ subjectFacts: { beds: 2, apn: null, legal: null }, anchors: [] }, fb);
  assert.equal(clean.subjectFacts.apn, 'A1', 'non-ambiguous gap fill unchanged');
});

test('dec31: screen fallback refuses partial-enrichment and ambiguous reads', () => {
  const base = { arv: 100000, repairs: 30000, best3: [{ address: '1 A St', amount: 100000 }],
    subject: { address: '2 B St, X, NC 27858', apn: '12345-1', legal: 'LOT 1' } };
  assert.ok(gc._test.screenFallbackRecord(base), 'clean screen saves');
  assert.equal(gc._test.screenFallbackRecord(Object.assign({}, base,
    { countyEvidence: { enrichmentPartial: true } })), null, 'partial never saves');
  assert.equal(gc._test.screenFallbackRecord(Object.assign({}, base,
    { subject: Object.assign({}, base.subject, { legalAmbiguous: true }) })), null, 'ambiguous never saves');
});

test('dec31: cache validity rejects ambiguous-with-guessed-parcel poison', () => {
  const subj = { address: '1310 Taylor Rd, Chocowinity, NC 27817' };
  const poison = { status: 'ok', deterministic: true, engineVersion: gc._test.ENGINE_VERSION, arv: 90000, mao: 40000,
    subject: { address: subj.address, legalAmbiguous: true, apn: '5654-54-8024.001', legal: 'DW/MH ON LEASED LAND' },
    best3: [{ address: '1 A St', amount: 90000 }] };
  assert.equal(gc._test.serverCacheEntryValid(poison, subj, false), false);
  assert.equal(gc._test.serverCacheEntryValid(poison, subj, true), false);
});

test('dec31: valuationApprovedFor blocks ambiguous, Stage-3, partial, listed', () => {
  const ok = { status: 'ok', arv: 140900, mao: 88720, lao: 62104, stampable: true,
    headlineProvenance: 'exact3', exact3EvidenceComplete: true, anchorCount: 3, isLot: false, repairs: 30000,
    subject: { address: '1329 Lamar St, Dayton, OH 45404', beds: 2, baths: 1 },
    best3: [1, 2, 3].map(i => ({ address: i + ' Brandt St, Dayton, OH 45404', amount: 140000,
      date: '2026-11-01', beds: 2, baths: 1, sqft: 900, soldStatus: 'recorded sale',
      source: 'Montgomery County OH Auditor', sourceRef: 'parcel ' + i })) };
  for (const mut of [
    { subject: Object.assign({}, ok.subject, { legalAmbiguous: true }) },
    { deterministicRefactor: { stage: 3 } },
    { countyEvidence: { enrichmentPartial: true } },
    { listing: { status: 'listed', listed: true, pass: true, price: 90000, mls: '2127173' } },
  ]) assert.equal(gc._test.valuationApprovedFor(Object.assign({}, ok, mut)), false);
});

test('dec31: deterministic pool order-invariance incl. duplicate house copies', () => {
  const subject = { address: '100 Main St, Dayton, OH 45404', beds: 3, baths: 2, sqft: 1200 };
  const mk = (n, amt, d) => ({ address: n + ' Oak St, Dayton, OH 45404', amount: amt, date: d,
    beds: 3, baths: 2, sqft: 1200, distance: 0.3, soldStatus: 'recorded sale',
    source: 'Montgomery County OH Auditor', sourceRef: 'parcel ' + n, exactMatch: true });
  const pool = [mk(101, 150000, '2026-10-01'), mk(102, 155000, '2026-09-01'), mk(103, 160000, '2026-11-01'),
    mk(104, 152000, '2026-08-01'), mk(105, 158000, '2026-10-15'),
    { address: '101 Oak St, Dayton, OH 45404', amount: 150000 }];
  const a = gc._test.deterministicComps(subject, pool, null);
  const b = gc._test.deterministicComps(subject, pool.slice().reverse(), null);
  const rot = pool.slice(3).concat(pool.slice(0, 3));
  const c = gc._test.deterministicComps(subject, rot, null);
  assert.equal(b.arv, a.arv);
  assert.equal(c.arv, a.arv);
  assert.deepEqual((b.best3 || []).map(x => x.address), (a.best3 || []).map(x => x.address));
  assert.deepEqual((c.best3 || []).map(x => x.address), (a.best3 || []).map(x => x.address));
  const dup = (a.best3 || []).filter(x => /^101 Oak/.test(x.address));
  if (dup.length) assert.ok(dup[0].date, 'duplicate house keeps the complete copy');
});

test('dec31: deterministic stage rules — Stage3 never approved-eligible, listings never anchor', () => {
  const subject = { address: '100 Main St', beds: 3, baths: 2, sqft: 1000, yearBuilt: 1960 };
  const now = Date.parse('2026-12-31T12:00:00Z');
  const mk = (n, amt, days, dist, extra) => Object.assign({ address: n + ' Oak St', amount: amt,
    date: new Date(now - days * 864e5).toISOString().slice(0, 10), beds: 3, baths: 2, sqft: 1000,
    distance: dist, yearBuilt: 1960, soldStatus: 'recorded sale', source: 'county' }, extra || {});
  const s3 = det.deterministicRefactor(subject, [mk(1, 100000, 300, 0.3), mk(2, 110000, 320, 0.4), mk(3, 120000, 340, 0.2)], { now });
  assert.equal(s3.stage, 3); assert.equal(s3.approvedEligible, false);
  const listed = det.deterministicRefactor(subject,
    [mk(1, 100000, 30, 0.3, { soldStatus: 'active' }), mk(2, 110000, 40, 0.4), mk(3, 120000, 50, 0.2)], { now });
  assert.ok(!(listed.surviving || []).some(r => /^1 Oak/.test(String(r.address || ''))), 'active listing never anchors');
});

test('dec31: listing gate — lookalike / no price / no MLS+source never LISTED', () => {
  const g = gc._test.gateListing;
  const addr = '2224 W 44th St, Jacksonville, FL 32209';
  for (const bad of [
    { found: true, address: '2226 W 44th St, Jacksonville, FL 32209', status: 'active', price: 90000, mls: '1', source: 'MLS' },
    { found: true, address: addr, status: 'active', price: null, mls: '2127173', source: 'MLS' },
    { found: false, address: '', status: 'unknown', price: null, mls: '', source: '' },
  ]) {
    const r = g(bad, addr, 'listing');
    assert.notEqual(r.listed, true, JSON.stringify(bad));
    assert.notEqual(r.pass, true, JSON.stringify(bad));
  }
});

test('dec31: client guards — hand-set wording honest, listed sync fills fields', () => {
  const idx = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.match(idx, /Not listed \(hand-set\) — not verified clear/);
  assert.doesNotMatch(idx, /Not listed — clear to comp/);
  assert.match(idx, /setF\('compListPrice', li\.price\)/);
  assert.match(idx, /setF\('compListMls', li\.mls\)/);
});
