'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ROOT = path.resolve(__dirname, '..');
process.env.GATE_SECRET = process.env.GATE_SECRET || 'local-test-secret';
const exp = String(Math.floor(Date.now() / 1000) + 3600);
const cookie = 'lm_auth=' + exp + '.' + crypto.createHmac('sha256', process.env.GATE_SECRET).update(exp).digest('hex');
const gc = require(path.join(ROOT, 'netlify/functions/gemini-comps.js'));
const ce = require(path.join(ROOT, 'netlify/functions/cc-county-evidence.js'));

test('p0-22: Dayton fresh result approves; same-day cached repeat keeps approval only when evidence still passes', async () => {
  const body = JSON.stringify({ address: '1329 Lamar St, Dayton, OH 45404', repairs: 30000 });
  const a = JSON.parse((await gc.handler({ httpMethod: 'POST', headers: { cookie }, body })).body);
  const b = JSON.parse((await gc.handler({ httpMethod: 'POST', headers: { cookie }, body })).body);
  assert.equal(a.arv, 140900);
  assert.equal(b.arv, 140900);
  const fresh = a.cached ? b : a;
  const repeat = a.cached ? a : b;
  assert.equal(fresh.valuationApproved, true, 'fresh Dayton read is approved');
  if (repeat.cached) {
    assert.equal(repeat.cachedApprovalRevalidated, true);
    assert.equal(repeat.valuationApproved, true, 'same-day cached Dayton keeps recomputed approval');
    assert.equal(repeat.panelStatus, 'APPROVED');
  }
});

test('p0-22: cached revalidation refuses screen/stale fallbacks, Troy edits, and thin reads', () => {
  const f = gc._test.cachedApprovalRevalidated;
  assert.equal(f(null), false);
  assert.equal(f({ status: 'ok', arv: 140900, staleFallback: true }), false);
  assert.equal(f({ status: 'ok', arv: 140900, screenFallback: true }), false);
  assert.equal(f({ status: 'ok', arv: 140900, headlineProvenance: 'troy-edit' }), false);
  assert.equal(f({ status: 'ok', arv: 74323, deterministic: true, stampable: false, thin: true, best3: [{}] }), false);
});

test('p0-22: Birmingham thin read stays unapproved on fresh and cached repeat', async () => {
  const body = JSON.stringify({ address: '1309 1st Ct W, Birmingham, AL 35208', repairs: 30000 });
  for (let i = 0; i < 2; i++) {
    const d = JSON.parse((await gc.handler({ httpMethod: 'POST', headers: { cookie }, body })).body);
    assert.equal(d.valuationApproved, false);
  }
});

test('p0-22: Greenville 2110 E 3rd St is ambiguous, never Parcel B', async () => {
  const ev = await ce.evidenceFor({ street: '2110 E 3rd St', city: 'Greenville', state: 'NC', zip: '27858', address: '2110 E 3rd St, Greenville, NC 27858' }, null, null, { bypassCache: true });
  const f = ev && ev.subjectFacts;
  assert.ok(f, 'subject facts');
  assert.equal(f.legalAmbiguous, true);
  assert.equal(f.apn, null);
  assert.ok(Array.isArray(f.legalCandidates) && f.legalCandidates.length === 2);
  const d = JSON.parse((await gc.handler({ httpMethod: 'POST', headers: { cookie }, body: JSON.stringify({ address: '2110 E 3rd St, Greenville, NC 27858', repairs: 30000 }) })).body);
  assert.ok(d.subject.legalAmbiguous === true || /^AMBIGUOUS/i.test(String(d.subject.legalStatus || '')), 'ambiguous');
  assert.ok(!d.subject.apn, 'no single APN');
  assert.equal(d.arv, 175183);
});

test('p0-22: source guards for client fixes kept from review', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.equal(html.includes('legalDescription: p.legalDescription, legalAmbiguous: !!(prop && prop.legalAmbiguous)'), false);
  assert.equal(html.includes('cachedApprovalRevalidated !== true'), true);
  assert.equal(html.includes("const _isCompAiBlocked = !!(d &&"), false);
});
