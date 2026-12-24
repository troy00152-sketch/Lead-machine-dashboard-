/* Build 0033 SIGN-OFF regression matrix (Dec 20, LOCAL only, $0,
   no network, no production edits): the evidence/status contract
   that must hold before sign-off, exercised through the EXISTING
   exported helpers (gemini-comps _test, property-intelligence,
   data-api analyzeComps) and the pure evaluators extracted from
   shipped index.html / command-center.html.

   Matrix rows:
     verified sales 0 / 1 / 2 / 3 · listing-only · estimates ·
     seed-only · stale / future / dateless · missing/generic
     source · property switching · reload · corrupted cache ·
     2224 + Hillside goldens unchanged ·
     no false VERIFIED / SOLID / APPROVED anywhere.
   Positive controls are included (3 evidence-verified sales +
   every other gate green MAY read Approved; clean exact recent
   PASS set MAY read SOLID) so the matrix cannot pass by simply
   withholding every status.
   A failing row here is a sign-off blocker to fix in production,
   never a reason to weaken the row.
   Run: node comps-0033-signoff-dec20-regression.js */
'use strict';
process.env.CC_COUNTY_LEGAL_OFF = '1'; delete process.env.GEMINI_API_KEY;
const assert = require('assert'), fs = require('fs'), vm = require('vm');
const G = require('./netlify/functions/gemini-comps.js')._test;
const PI = require('./assets/property-intelligence.js');
const D = require('./netlify/functions/data-api.js')._test;
const idx = fs.readFileSync(__dirname + '/index.html', 'utf8');
const cc = fs.readFileSync(__dirname + '/command-center.html', 'utf8');
let pass = 0, fail = 0; const failures = [];
const check = (n, f) => { try { const r = f();
    if (r && r.then) return r.then(() => { pass++; console.log('ok - ' + n); },
      e => { fail++; failures.push(n + ': ' + e.message); console.log('FAIL - ' + n + ': ' + e.message); });
    pass++; console.log('ok - ' + n); }
  catch (e) { fail++; failures.push(n + ': ' + e.message); console.log('FAIL - ' + n + ': ' + e.message); } };
const extract = (src, name) => { let i = src.indexOf('function ' + name + '(');
  assert.ok(i >= 0, 'extract ' + name);
  if (src.slice(i - 6, i) === 'async ') i -= 6;
  let d = 0, j = src.indexOf('{', i);
  for (; j < src.length; j++) { if (src[j] === '{') d++; else if (src[j] === '}' && --d === 0) break; }
  return src.slice(i, j + 1); };

const DISC = 'Screen ARV — Not Approved — supporting sale evidence unverified';
const JAX = '2224 W 44th St, Jacksonville, FL 32209';
const HILL = '3638 Hillside Ave, Indianapolis, IN 46218';
const SUBJ = { address: '100 Test St, Birmingham, AL 35211', beds: 3, baths: 1, sqft: 1100, propertyType: 'Single Family' };
const OTHER = '200 Other St, Birmingham, AL 35211';
const recent = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
const today = new Date().toISOString().slice(0, 10);
/* Evidence-verified sale: sold status + identifiable source name +
   source record/reference + valid date (auditSaleEvidence). */
const evSale = (a, amt, extra) => Object.assign({ address: a, amount: amt, date: recent,
  beds: 3, baths: 1, sqft: 1100, distance: 0.4, propertyType: 'Single Family', soldStatus: 'sold',
  source: 'County deed records', sourceRef: 'deed-' + a, reason: 'fixture', effectOnArv: 'fixture' }, extra || {});
const bareSale = (a, amt, extra) => Object.assign({ address: a, amount: amt, date: recent,
  beds: 3, baths: 1, sqft: 1100, distance: 0.4, propertyType: 'Single Family', reason: 'fixture', effectOnArv: 'fixture' }, extra || {});
const trio = (make, extra) => [101, 102, 103].map((n, i) =>
  make(n + ' Test St, Birmingham, AL 35211', 100000 + i * 20000, extra));

/* ---------- index.html helper sandbox (fresh = reload) ---------- */
function indexSandbox(sharedStore) {
  const store = sharedStore || {};
  const localStorage = { getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } };
  const els = { compRepairs: { value: '30000', dataset: { conditionSet: '1' } },
    compListAddr: { value: SUBJ.address }, compARV: { value: '' },
    piOut: { innerHTML: '' } };
  ['piStreet', 'piCity', 'piState', 'piZip', 'piCounty', 'piArv'].forEach(id => { els[id] = { value: 'x' }; });
  const sb = { console, esc: s => String(s == null ? '' : s),
    fmtMoney: n => (n == null ? '—' : '$' + Math.round(Number(n)).toLocaleString()),
    localStorage, document: { getElementById: id => els[id] || null },
    compAuditTrail: null, compAuditPropertyId: '', compSubjectVerification: null,
    compAppraiserFallback: null, compLoadedAddr: SUBJ.address,
    compRows: [], compPicks: [], compHeadlineArv: 0, compCanonicalArv: 0,
    compSubjectBeds: 3, compSubjectBaths: 1, compSubjectSqft: 1100,
    compStatus: () => 'checked', compPassStatus: () => false,
    window: { PropertyIntelligence: PI, localStorage } };
  sb.window.window = sb.window; vm.createContext(sb);
  const a = idx.indexOf('var COMP_EVIDENCE_STALE_DAYS'), b = idx.indexOf('function compEvidenceState()');
  assert.ok(a > 0 && b > a, 'evidence evaluators present');
  vm.runInContext(idx.slice(a, b), sb);
  const fa = idx.indexOf('const COMP_FACTOR_LABELS'), fb = idx.indexOf('function compAuditRowNorm(');
  if (fa > 0 && fb > fa) vm.runInContext(idx.slice(fa, fb), sb);
  vm.runInContext(['compAuditKey', 'compAddrSameHouse', 'compAuditSameHouse',
    'compAuditSaleEvidence', 'compAuditRowNorm', 'compAuditNormalize', 'compAuditSnapshot',
    'compAuditMergeHistory', 'compAuditBuildFromCanonical', 'compAuditAdopt',
    'compPersistAuditTrail', 'compAuditComplete', 'compAuditStoreRead',
    'compAuditRestoreFor', 'compAuditLegacyRestore', 'compVerifiedSelectedCount',
    'compPickedRows', 'compPickedVerifiedCount', 'compScreenDisclosure',
    'compScreenDisclosureHtml', 'compRowEvidenceLabel', 'compExact3EvidenceAssertable',
    'compSeedScreenMatch', 'compHeadlineAssertionProvenance', 'compGeminiPayloadEvidenceOk',
    'compPayloadServerApproved', 'compSetServerApproved', 'compClearServerApproved',
    'compListingBlocked', 'compListingResolved', 'compStatus', 'compManualListingBlocked', 'compListingGateFor', 'geminiCacheEvict',
    'compValuationApproved', 'leadValuationApproved', 'compScrubValuationText',
    'compArvApprovalLabel', 'compMaoApprovalLabel', 'compLaoApprovalLabel',
    'compEvidenceState', 'compUnderwritingReadiness', 'compEstablishedHeadline',
    'compSaveHeadline', 'clearPiUnderwritingFor', 'compCurrentHouseAddr',
    'compLoadedIsCurrentHouse', 'compCanonicalArvValue', 'compTaxLikeValue',
    'leadCanonicalArv', 'leadVerifiedCompCount', 'compPriorVerifiedFacts', 'compSubjectRecordForGate',
    'compDeriveVerification', 'geminiCacheKey', 'geminiCacheGet', 'geminiCacheSet',
  ].map(n => extract(idx, n)).join('\n'), sb);
  vm.runInContext("let compServerApproved = null; let compPendingApproved = null; let geminiListingState = null; let compGateAddr = ''; const COMP_UNAPPROVED_HOLD = 'Valuation not approved — ARV/MAO/LAO withheld until server approval.';", sb);
  sb._store = store; sb._els = els;
  return sb;
}
const passGate = sb => { sb.compSubjectVerification = { verdict: 'PASS', retrievedAt: today,
  fields: Object.fromEntries(['beds', 'baths', 'sqft', 'propertyType', 'units', 'manufactured']
    .map(k => [k, { status: 'verified', value: 1 }])) }; };
const adoptSales = (sb, sales, addr) => {
  sb.compAuditTrail = sb.compAuditNormalize(
    { subject: addr || SUBJ.address, selected: sales, rejected: [] }, addr || SUBJ.address);
  sb.compAuditPropertyId = sb.compAuditKey(addr || SUBJ.address);
  return sb.compAuditTrail; };
const noApproved = label => !/^Approved\b/.test(String(label));

(async () => {

/* ================= 0 / 1 / 2 / 3 verified sales ================= */
for (let n = 0; n <= 3; n++) {
  const sales = [0, 1, 2].map(i => (i < n ? evSale : bareSale)(
    (101 + i) + ' Test St, Birmingham, AL 35211', 100000 + i * 20000));
  check('matrix ' + n + ' verified sale(s): server audit/exact3/provenance', () => {
    const det = G.deterministicComps(SUBJ, sales.map(s => ({ ...s })), null);
    const audit = G.canonicalAuditTrail(SUBJ, det, sales, []);
    assert.strictEqual(audit.counts.verifiedSelected, n, 'verifiedSelected');
    assert.strictEqual(audit.counts.selected, n, 'selected = verified only');
    assert.strictEqual(audit.selected.every(r => r.verificationStatus === 'Verified sold comp'), true);
    assert.strictEqual(det.best3.filter(x => x.verified === 'fed-sale').length, n, 'fed-sale rows');
    assert.strictEqual(det.best3.filter(x => /verified sold comp/.test(x.why || '')).length, n,
      'verified wording only on evidence rows');
    assert.strictEqual(G.exact3EvidenceComplete(sales), n === 3, 'exact3EvidenceComplete');
    assert.strictEqual(G.provenanceClaimTrusted('exact3', sales), n === 3);
    assert.strictEqual(G.headlineTrusted({ arv: 120000, provenance: 'exact3', anchors: sales }), n === 3);
    const served = G.downgradeServedProvenance(
      { headlineProvenance: 'exact3', stampable: true, subject: SUBJ, best3: sales.map(s => ({ ...s })) });
    /* r13: stampable claim below 3 verified downgrades to
       downgraded-unverified-anchors AND stampable=false (stronger). */
    assert.strictEqual(served.headlineProvenance, n === 3 ? 'exact3' : 'downgraded-unverified-anchors',
      'served provenance downgraded below 3 verified');
    assert.strictEqual(served.stampable, n === 3, 'stampable only at 3 verified+qualified');
  });
  check('matrix ' + n + ' verified sale(s): client disclosure + approval labels (SOLID claimed)', () => {
    const sb = indexSandbox(); passGate(sb); adoptSales(sb, sales);
    assert.strictEqual(sb.compVerifiedSelectedCount(), n);
    assert.strictEqual(sb.compScreenDisclosure(), n === 3 ? '' : DISC);
    /* solid=true is the strongest comp-quality claim; below 3
       evidence-verified sales it must still not read Approved. */
    const labels = [sb.compArvApprovalLabel(true), sb.compMaoApprovalLabel(true), sb.compLaoApprovalLabel(true)];
    if (n === 3) {
      labels.forEach(l => assert.ok(noApproved(l), 'client gates alone never approve (r14): ' + l));
      sb.compSetServerApproved(SUBJ.address, { valuationApproved: true, arv: 120000, listing: { status: 'not-found', listed: false } }, false); /* r15 listing gate */
      assert.deepStrictEqual([sb.compArvApprovalLabel(true), sb.compMaoApprovalLabel(true), sb.compLaoApprovalLabel(true)],
        ['Approved ARV', 'Approved MAO', 'Approved LAO'],
        'positive control: fresh server valuationApproved approves');
    }
    else labels.forEach(l => { assert.ok(noApproved(l), 'not approved: ' + l);
      assert.ok(/Screen|Not Approved|not approved/.test(l), 'screen wording: ' + l); });
    assert.strictEqual(sb.compExact3EvidenceAssertable(), n === 3);
    assert.strictEqual(sb.compHeadlineAssertionProvenance(SUBJ.address, 120000), n === 3 ? 'exact3' : null);
  });
  check('matrix ' + n + ' verified sale(s): readiness evaluator counts verified, not selected', () => {
    const sb = indexSandbox();
    const okSrc = { status: 'ok', retrievedAt: '2026-12-20' };
    const r = sb.compReadinessEvaluate({ identity: true,
      fields: Object.fromEntries(['beds', 'baths', 'sqft', 'propertyType', 'units', 'manufactured']
        .map(k => [k, { status: 'verified' }])),
      gateVerdict: 'PASS', solid: true, fallback: false,
      audit: { selected: 3, verifiedSelected: n, rejected: 0, complete: true },
      listing: { checked: true, listed: false }, condition: { known: true },
      evidence: sb.compEvidenceEvaluate({ county: okSrc, listing: okSrc, owned: okSrc }, '2026-12-20T12:00:00Z') });
    assert.strictEqual(r.ready, n === 3,
      'APPROVED-READY only at 3 verified (selected=3, verifiedSelected=' + n + ', missing=' + r.missing.join(';') + ')');
    if (n < 3) assert.notStrictEqual(r.verdict, 'APPROVED-READY');
  });
}

/* ============ listing-only / estimates / seed / missing source ============ */
for (const [name, sales, cls] of [
  ['listing-only', trio(evSale, { soldStatus: 'listed', source: 'MLS', sourceRef: 'mls-1' }), 'listing'],
  ['estimate-only', trio(evSale, { soldStatus: 'estimate', source: 'Zestimate', sourceRef: 'z-1' }), 'estimate'],
  ['appraised-only', trio(evSale, { soldStatus: 'appraised', source: 'County appraised value', sourceRef: 'a-1' }), 'estimate'],
  ['seed-only', trio(bareSale, { kind: 'seed', source: 'seed headline' }), 'seed'],
  ['missing-source sold claim', trio(bareSale, { soldStatus: 'sold' }), 'unverified'],
  ['generic-source sold claim', trio(bareSale, { soldStatus: 'sold', source: 'verified feed', sourceRef: 'x' }), 'unverified'],
  ['source without record ref', trio(bareSale, { soldStatus: 'sold', source: 'County deed records' }), 'unverified'],
  ['record ref without source', trio(bareSale, { soldStatus: 'sold', sourceRef: 'deed-9' }), 'unverified'],
]) check('matrix ' + name + ': never verified/exact3/approved', () => {
  sales.forEach(s => { assert.strictEqual(G.auditSaleEvidence(s).verified, false, JSON.stringify(s));
    assert.strictEqual(G.compEvidenceClass(s), cls); });
  assert.ok(/never a verified-sale substitute/.test(G.COMP_EVIDENCE_LABEL[cls]), 'label says so');
  const det = G.deterministicComps(SUBJ, sales.map(s => ({ ...s })), null);
  const audit = G.canonicalAuditTrail(SUBJ, det, sales, []);
  assert.strictEqual(audit.counts.verifiedSelected, 0, name + ' audit verifiedSelected');
  assert.strictEqual(audit.counts.selected, 0, name + ' audit selected');
  assert.strictEqual(det.best3.every(x => x.verified !== 'fed-sale' && !/verified sold comp/.test(x.why || '')), true,
    'no verified wording: ' + JSON.stringify(det.best3.map(x => x.why)));
  assert.strictEqual(G.exact3EvidenceComplete(sales), false);
  assert.strictEqual(G.provenanceClaimTrusted('exact3', sales), false);
  const sb = indexSandbox(); passGate(sb); adoptSales(sb, sales);
  assert.strictEqual(sb.compVerifiedSelectedCount(), 0);
  assert.strictEqual(sb.compScreenDisclosure(), DISC);
  assert.ok(noApproved(sb.compArvApprovalLabel(true)), sb.compArvApprovalLabel(true));
  sales.forEach(s => { const l = sb.compRowEvidenceLabel(s);
    assert.strictEqual(l.verified, false); assert.ok(!/^Sold$/.test(l.status), l.status); });
});
check('matrix missing/generic source is never laundered into verified on re-audit', () => {
  /* Regression shape: sold claim + a record ref but NO identifiable
     source name. Whatever placeholder the engine writes into
     best3.source, re-auditing those served rows (server audit
     trail, exact3 gate, client recount) must stay unverified. */
  for (const extra of [{ soldStatus: 'sold', sourceRef: 'deed-9' },
                       { soldStatus: 'sold', source: 'verified feed', sourceRef: 'x' },
                       { soldStatus: 'sold', source: 'source not recorded', sourceRef: 'x' }]) {
    const sales = trio(bareSale, extra);
    const det = G.deterministicComps(SUBJ, sales.map(s => ({ ...s })), null);
    assert.strictEqual(G.exact3EvidenceComplete(det.best3), false,
      'served best3 re-audit must not verify: ' + JSON.stringify(det.best3.map(x => x.source)));
    const audit = G.canonicalAuditTrail(SUBJ, det, sales, []);
    assert.strictEqual(audit.counts.verifiedSelected, 0, 'audit verifiedSelected');
    assert.strictEqual(audit.counts.selected, 0, 'audit selected');
    const sb = indexSandbox(); passGate(sb);
    sb.compAuditTrail = sb.compAuditNormalize(
      { subject: SUBJ.address, selected: audit.selected, rejected: audit.rejected }, SUBJ.address);
    assert.strictEqual(sb.compVerifiedSelectedCount(), 0, 'client recount of served audit');
    assert.strictEqual(sb.compScreenDisclosure(), DISC);
    assert.ok(noApproved(sb.compArvApprovalLabel(true)), 'never Approved on laundered source');
  }
});
check('matrix estimates: lead estimate/tax value alone never canonical ARV', () => {
  const sb = indexSandbox();
  assert.strictEqual(sb.leadCanonicalArv({ estimatedValue: 150000 }), null);
  assert.strictEqual(sb.leadCanonicalArv({ arv: 150000, estimatedValue: 150000, verifiedCompCount: 2 }), null);
  assert.strictEqual(sb.leadCanonicalArv({ arv: 150000, estimatedValue: 150000, verifiedCompCount: 3 }), null,
    'legacy stored count without audit-evidence source is historical only');
  assert.strictEqual(sb.leadCanonicalArv({ arv: 150000, estimatedValue: 140000, verifiedCompCount: 3, verifiedCompCountSource: 'audit-evidence' }), 150000,
    'positive control: audit-evidence-stamped 3 verified comps may carry it');
});

/* ================= stale / future / dateless ================= */
check('matrix stale verified-evidence sales: evidence yes, anchor/SOLID no', () => {
  const stale = trio(evSale, { date: '2020-01-15' });
  stale.forEach(s => assert.strictEqual(G.auditSaleEvidence(s).verified, true,
    'evidence completeness is not recency'));
  const det = G.deterministicComps(SUBJ, stale.map(s => ({ ...s })), null);
  /* Widened doctrine: verified stale sales may price a LOW widened
     close-match (120mo verified ultra-widen, honestly labeled) —
     thin, doNotStamp, never exact/SOLID/Approved. */
  assert.strictEqual(det.arv, 120000); assert.strictEqual(det.thin, true);
  assert.strictEqual(det.doNotStamp, true, 'stale widened never stamps');
  assert.ok(/120mo verified/.test(det.basis), 'stale widen honestly labeled: ' + det.basis);
  const r = D.analyzeComps({ address: SUBJ.address, beds: 3, baths: 1, sqft: 1100,
      propertyType: 'Single Family', factSource: 'county record (fixture)', retrievedAt: today },
    stale.map(s => ({ ...s, propertyType: 'Single Family', arms: 'Y', ppsf: s.amount / 1100 })),
    undefined, { allowFallback: true, widened: true, radiusMi: 2, months: 18 });
  assert.strictEqual(r.accuracy.solid, false); assert.notStrictEqual(r.accuracy.verdict, 'SOLID');
  assert.ok(r.accuracy.solidReasons.some(x => /12 mo/.test(x)), r.accuracy.solidReasons.join(';'));
});
check('matrix future/dateless sales: never verified anchors, never SOLID', () => {
  for (const extra of [{ date: '2099-01-01' }, { date: null }, { date: 'not-a-date' }]) {
    const sales = trio(evSale, extra);
    const det = G.deterministicComps(SUBJ, sales.map(s => ({ ...s })), null);
    assert.strictEqual(det.arv, null, JSON.stringify(extra));
    assert.strictEqual(det.anchorCount, 0);
    const audit = G.canonicalAuditTrail(SUBJ, det, sales, []);
    assert.strictEqual(audit.counts.selected, 0, 'dateless/future never selected');
  }
});
check('matrix stale evidence sources block readiness (county/listing/owned)', () => {
  const sb = indexSandbox();
  const ev = sb.compEvidenceEvaluate({ county: { status: 'ok', retrievedAt: '2026-10-01' },
    listing: { status: 'ok', retrievedAt: '2026-12-01' },
    owned: { status: 'unavailable', lastSuccessAt: '2026-12-18' } }, '2026-12-20T12:00:00Z');
  assert.strictEqual(ev.county.state, 'stale'); assert.strictEqual(ev.listing.state, 'stale');
  assert.strictEqual(ev.owned.state, 'unavailable'); assert.strictEqual(ev.allCurrent, false);
  const r = sb.compReadinessEvaluate({ identity: true,
    fields: Object.fromEntries(['beds', 'baths', 'sqft', 'propertyType', 'units', 'manufactured']
      .map(k => [k, { status: 'verified' }])),
    gateVerdict: 'PASS', solid: true, fallback: false,
    audit: { selected: 3, verifiedSelected: 3, rejected: 0, complete: true },
    listing: { checked: true, listed: false }, condition: { known: true }, evidence: ev });
  assert.strictEqual(r.ready, false, 'stale sources never APPROVED-READY');
});

/* ================= seed + goldens ================= */
check('matrix 2224 seed: $110,900/$56,630/$39,641 Screen, zero verified, unchanged', () => {
  const seed = G.seedHeadline({ address: JAX });
  assert.strictEqual(seed.arv, 110900);
  assert.ok(seed.source.includes(DISC), seed.source);
  const det = G.deterministicComps({ address: JAX, beds: 2, baths: 1, sqft: 888 }, seed.anchors, 110900);
  const locked = G.applyHeadlineLock({ address: JAX, beds: 2, baths: 1, sqft: 888 }, det, seed);
  assert.strictEqual(locked.arv, 110900);
  assert.deepStrictEqual([G.offerMath(110900, 30000).mao, G.offerMath(110900, 30000).lao], [56630, 39641]);
  const audit = G.canonicalAuditTrail({ address: JAX, beds: 2, baths: 1, sqft: 888 }, locked, [], []);
  assert.strictEqual(audit.counts.verifiedSelected, 0);
  assert.strictEqual(audit.counts.selected, 0, 'seed anchors are context, never selected');
  assert.strictEqual(G.headlineTrusted({ arv: 110900, provenance: 'seed-exact3', anchors: seed.anchors }), false);
  assert.strictEqual(G.provenanceClaimTrusted('seed-exact3', seed.anchors), false);
  const sb = indexSandbox(); passGate(sb);
  sb.compLoadedAddr = JAX; adoptSales(sb, seed.anchors, JAX);
  assert.strictEqual(sb.compSeedScreenMatch(JAX, 110900), true);
  assert.strictEqual(sb.compSeedScreenMatch(HILL, 110900), false, 'seed never matches another house');
  assert.strictEqual(sb.compScreenDisclosure(), DISC);
  assert.ok(noApproved(sb.compArvApprovalLabel(true)), 'seed never Approved');
  assert.strictEqual(PI.seedHeadline(JAX).arv, 110900);
  assert.strictEqual(PI.seedHeadline(HILL), null, 'Hillside has no seed');
});
check('matrix Hillside: $138,187/$86,550/$60,585 QUARANTINE Screen, unchanged', () => {
  assert.deepStrictEqual([G.offerMath(138187, 30000).mao, G.offerMath(138187, 30000).lao], [86550, 60585]);
  const sb = indexSandbox();
  const rec = sb.compSubjectRecordForGate(HILL, null, null);
  const gate = sb.compDeriveVerification(rec, null);
  assert.strictEqual(gate.verdict, 'QUARANTINE');
  assert.strictEqual(gate.fields.baths.status, 'assumed');
  assert.strictEqual(gate.fields.sqft.status, 'conflicting');
  assert.strictEqual(gate.solidEligible, false);
  sb.compSubjectVerification = gate; sb.compLoadedAddr = HILL;
  adoptSales(sb, [{ address: '1128 E 35th St, Indianapolis, IN 46218', amount: 166250 },
    { address: '2738 Schofield Ave, Indianapolis, IN 46218', amount: 170000 }], HILL);
  assert.strictEqual(sb.compVerifiedSelectedCount(), 0);
  assert.strictEqual(sb.compScreenDisclosure(), DISC);
  [sb.compArvApprovalLabel(true), sb.compMaoApprovalLabel(true), sb.compLaoApprovalLabel(true)]
    .forEach(l => assert.ok(noApproved(l), l));
  assert.ok(/QUARANTINE/.test(sb.compArvApprovalLabel(true)), sb.compArvApprovalLabel(true));
});

/* ================= property switching ================= */
check('matrix switching: audit/headline/cache/PI/canonical never cross houses', () => {
  const store = {}; const sb = indexSandbox(store);
  const salesA = trio(evSale);
  sb.compAuditTrail = sb.compAuditAdopt(SUBJ.address,
    { subject: SUBJ.address, selected: salesA, rejected: [] }, null);
  assert.strictEqual(sb.compVerifiedSelectedCount(), 3);
  /* Switch to B: B has no trail; A's verified set must not follow. */
  sb.compLoadedAddr = OTHER;
  sb.compAuditTrail = sb.compAuditRestoreFor(OTHER);
  assert.strictEqual(sb.compAuditTrail, null, 'no cross-house audit attach');
  assert.strictEqual(sb.compVerifiedSelectedCount(), 0);
  assert.strictEqual(sb.compScreenDisclosure(), DISC);
  /* Cross-property incoming trail is refused outright. */
  const refused = sb.compAuditAdopt(OTHER,
    { subject: SUBJ.address, selected: salesA, rejected: [] }, null);
  assert.ok(!refused || sb.compVerifiedSelectedCount() === 0, 'foreign trail refused');
  /* Back to A: A's own history returns. */
  sb.compLoadedAddr = SUBJ.address;
  sb.compAuditTrail = sb.compAuditRestoreFor(SUBJ.address);
  assert.ok(sb.compAuditTrail && sb.compAuditTrail.selected.length === 3, 'same-house history rows preserved');
  assert.strictEqual(sb.compVerifiedSelectedCount(), 0, 'restored trail is historical: current verified withheld until fresh adopt');
  /* Headline + gemini cache are address-keyed. */
  sb.compSaveHeadline(SUBJ.address, 120000, 'exact3');
  assert.strictEqual(sb.compEstablishedHeadline(OTHER), 0, 'headline never headlines another house');
  const payload = { status: 'ok', arv: 120000, stampable: true, valuationApproved: true, engineVersion: 'p0-13', /* r15: only approved trio caches */
    headlineProvenance: 'exact3',
    auditTrail: { selected: salesA, rejected: [] } };
  sb.geminiCacheSet(SUBJ.address, 30000, payload, false);
  assert.ok(sb.geminiCacheGet(SUBJ.address, 30000), 'approved evidence-ok cache serves same house');
  assert.ok(!sb.geminiCacheGet(SUBJ.address, 30000).d.valuationApproved, 'cached copy approval flag stripped');
  assert.strictEqual(sb.geminiCacheGet(OTHER, 30000), null, 'cache never serves another house');
  /* Canonical value dies on switch; PI underwriting clears. */
  sb.compHeadlineArv = 120000; sb.compCanonicalArv = 120000;
  sb._els.compListAddr.value = OTHER;
  assert.strictEqual(sb.compCanonicalArvValue(), 0, 'canonical ARV not inherited by new house');
  sb.window.__pi = { addr: SUBJ.address };
  sb.clearPiUnderwritingFor(OTHER);
  assert.strictEqual(sb.window.__pi, null, 'PI underwriting cleared on switch');
  assert.strictEqual(sb._els.piOut.innerHTML, '');
});

/* ================= reload ================= */
check('matrix reload: audit/headline/cache re-verify, legacy exact3 downgraded', () => {
  const store = {};
  let sb = indexSandbox(store);
  sb.compAuditTrail = sb.compAuditAdopt(SUBJ.address,
    { subject: SUBJ.address, selected: trio(evSale), rejected: trio(bareSale) }, null);
  sb.compSaveHeadline(SUBJ.address, 120000, 'exact3');
  /* Reload = fresh sandbox over the same storage. */
  sb = indexSandbox(store); passGate(sb);
  sb.compAuditTrail = sb.compAuditRestoreFor(SUBJ.address);
  assert.ok(sb.compAuditTrail && sb.compAuditTrail.selected.length === 3, 'audit history survives reload');
  assert.strictEqual(sb.compVerifiedSelectedCount(), 0, 'restored trail historical: current verified withheld until fresh adopt');
  assert.strictEqual(sb.compScreenDisclosure(), DISC);
  /* Legacy stored exact3 with no live verified audit: number may
     stand as Screen, provenance assertion must not. */
  const legacyStore = {};
  sb = indexSandbox(legacyStore);
  const norm = PI.normAddr(SUBJ.address);
  legacyStore['ccHeadlineArvV2:' + norm] = JSON.stringify(
    { arv: 120000, provenance: 'exact3', engineVersion: 'p0-11' }); /* client headline-store version */
  assert.strictEqual(sb.compEstablishedHeadline(SUBJ.address), 120000, 'screen number retained');
  const rec = JSON.parse(legacyStore['ccHeadlineArvV2:' + norm]);
  assert.strictEqual(rec.provenance, 'exact3-unverified-anchors', 'legacy provenance downgraded on restore');
  assert.strictEqual(sb.compHeadlineAssertionProvenance(SUBJ.address, 120000), null,
    'legacy exact3 asserts nothing after reload');
  assert.strictEqual(sb.compScreenDisclosure(), DISC);
  /* Snapshot-style unverified selected rows downgrade on adopt. */
  const adopted = sb.compAuditAdopt(SUBJ.address,
    { subject: SUBJ.address, selected: trio(bareSale), rejected: [] }, null);
  assert.strictEqual(adopted.counts.selected, 0);
  assert.strictEqual(adopted.counts.rejected, 3);
  assert.ok(adopted.rejected.every(r => /Unverified/.test(r.classification)));
});

/* ================= corrupted cache ================= */
check('matrix corrupted cache: garbage/poison never serves, never verified', () => {
  const store = { ccCompAuditTrailV1: '{not json', ccEvidenceSourcesV1: '][',
    ['ccHeadlineArvV2:' + PI.normAddr(SUBJ.address)]: '{broken' };
  const sb = indexSandbox(store);
  assert.strictEqual(sb.compAuditRestoreFor(SUBJ.address), null, 'malformed audit store = no trail');
  assert.strictEqual(sb.compEstablishedHeadline(SUBJ.address), 0, 'malformed headline = none');
  assert.strictEqual(sb.compScreenDisclosure(), DISC);
  /* Corrupt gemini cache entries: garbage, pre-canonical engine,
     unverified stampable, withheld ARV. */
  const key = sb.geminiCacheKey(SUBJ.address, 30000);
  for (const bad of ['{garbage',
    JSON.stringify({ ts: Date.now(), d: { status: 'ok', arv: 120000, stampable: true, engineVersion: 'old' } }),
    JSON.stringify({ ts: Date.now(), d: { status: 'ok', arv: 120000, stampable: true, engineVersion: 'p0-5',
      headlineProvenance: 'exact3', auditTrail: { selected: trio(bareSale), rejected: [] } } }),
    JSON.stringify({ ts: Date.now(), d: { status: 'ok', arv: null, stampable: true, engineVersion: 'p0-5' } }),
    JSON.stringify({ ts: Date.now() - 25 * 3600e3, d: { status: 'ok', arv: 120000, stampable: true,
      engineVersion: 'p0-5', headlineProvenance: 'troy-edit' } })]) {
    store[key] = bad;
    assert.strictEqual(sb.geminiCacheGet(SUBJ.address, 30000), null, 'corrupt cache refused: ' + bad.slice(0, 60));
  }
  /* Server cache/freeze poison shapes. */
  for (const bad of [null, {}, { status: 'ok' },
    { status: 'ok', deterministic: true, engineVersion: 'old', arv: 120000 },
    { status: 'ok', deterministic: true, engineVersion: G.ENGINE_VERSION, arv: 'x' },
    { status: 'ok', deterministic: true, engineVersion: G.ENGINE_VERSION, arv: 22075,
      arvLow: 138548, arvHigh: 185830, best3: [{ amount: 150000 }] },
    { status: 'ok', deterministic: true, engineVersion: G.ENGINE_VERSION, arv: 120000,
      best3: [{ amount: 100000, adjustedAmount: 300000 }] }]) {
    assert.strictEqual(G.cachePayloadValid(bad), false, 'cache poison refused');
    assert.strictEqual(G.freezePayloadValid(bad), false, 'freeze poison refused');
  }
  /* Pre-review saved trail: unverified selected downgraded on serve. */
  const served = G.ensureCanonicalAudit({ status: 'ok', arv: 120000,
    auditTrail: { subject: SUBJ.address, selected: trio(bareSale), rejected: [] } }, SUBJ, [], []);
  assert.strictEqual(served.auditTrail.counts.selected, 0);
  assert.strictEqual(served.auditTrail.counts.verifiedSelected, 0);
  assert.strictEqual(served.auditTrail.counts.rejected, 3);
});

/* ============ SOLID positive/negative controls ============ */
check('matrix SOLID: clean exact recent PASS may be SOLID; thin/stale/assumed never', () => {
  const mk = (subj, sales) => D.analyzeComps(Object.assign(
      { address: SUBJ.address, factSource: 'county record (fixture)', retrievedAt: today }, subj),
    sales, undefined, { allowFallback: true, widened: true, radiusMi: 2, months: 18 });
  const clean = [120000, 122400, 117600].map((amt, i) => ({ address: 'c' + i, amount: amt,
    beds: 3, baths: 1, sqft: 1100 + i * 10, distance: 0.3, date: recent,
    propertyType: 'Single Family', arms: 'Y', ppsf: amt / 1100 }));
  const good = mk({ beds: 3, baths: 1, sqft: 1100, propertyType: 'Single Family' }, clean);
  assert.strictEqual(good.accuracy.solid, true, 'positive control SOLID');
  assert.strictEqual(good.accuracy.verdict, 'SOLID');
  for (const [name, subj, sales] of [
    ['2 comps', { beds: 3, baths: 1, sqft: 1100, propertyType: 'Single Family' }, clean.slice(0, 2)],
    ['1 comp', { beds: 3, baths: 1, sqft: 1100, propertyType: 'Single Family' }, clean.slice(0, 1)],
    ['0 comps', { beds: 3, baths: 1, sqft: 1100, propertyType: 'Single Family' }, []],
    ['assumed baths', { beds: 3, baths: null, sqft: 1100, propertyType: 'Single Family' }, clean],
    ['missing beds/baths', { beds: null, baths: null, sqft: null, propertyType: '' }, clean],
    ['far comps', { beds: 3, baths: 1, sqft: 1100, propertyType: 'Single Family' },
      clean.map(s => ({ ...s, distance: 5 }))],
  ]) { const r = mk(subj, sales.map(s => ({ ...s })));
    assert.strictEqual(r.accuracy.solid, false, name + ' never SOLID');
    assert.notStrictEqual(r.accuracy.verdict, 'SOLID', name); }
});

/* ============ Check-a-House surface (command-center.html) ============ */
check('matrix Check-a-House render: unverified canonical carries Screen disclosure', () => {
  const els = { subjResult: { innerHTML: '' }, subjRepairs: { value: '30000' },
    subjAddr: { value: SUBJ.address } };
  const sb = { console, document: { getElementById: id => els[id] || null },
    esc: s => String(s == null ? '' : s),
    fmtMoney: n => (n == null ? '—' : '$' + Math.round(Number(n)).toLocaleString()),
    drawArvChart() {}, addMapPin() {} };
  sb.window = sb; vm.createContext(sb);
  vm.runInContext(['calcMAO', 'ccIsLotRecord', 'ccValueLabel', 'ccLotCalc',
    'ccAuditSaleEvidence', 'ccAddrNormKey', 'ccVerifiedSelectedCount', 'ccEvidenceStatus',
    'ccScreenDisclosureHtml', 'ccCompsSourceLabel', 'ccValuationApproved', 'ccHoldHtml', 'ccScrubDollars', 'isListedProperty', 'marketFromAddress', 'repairsLabel',
    'ccCanonicalSales', 'renderSubjectAnalysis'].map(n => extract(cc, n)).join('\n'), sb);
  sb.renderSubjectAnalysis({ property: { address: SUBJ.address, beds: 3, baths: 1,
      sqft: 1100, owner1: 'Owner', marketValue: 90000 },
    comps: { best: trio(bareSale), range: { low: 100000, high: 140000 },
      confidence: 'HIGH', basis: 'sold' },
    _ccCanonical: { arv: 120000, stampable: true, headlineProvenance: 'exact3-unverified-anchors',
      best3: trio(bareSale) },
    _ccListed: false, _ccListingNote: '' }, SUBJ.address);
  const html = els.subjResult.innerHTML;
  assert.ok(!/\bSOLID\b|\bAPPROVED\b/.test(html.replace(/panels are SOLID/, '')), 'no SOLID/APPROVED');
  assert.ok(html.includes(DISC) || /Screen ARV[^<]*Not Approved/.test(html),
    'unverified Check-a-House ARV/MAO/LAO must carry the Screen disclosure, got: ' +
    html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 400));
  assert.ok(!/HIGH confidence/.test(html),
    'inherited HIGH confidence must not display on unverified anchors');
  assert.ok(!/prior verified|Canonical exact comps/.test(html), 'no prior-verified/exact claim');
  assert.ok(!cc.includes("headlineProvenance:d.headlineProvenance||'exact3'") &&
    !cc.includes("headlineProvenance:d._ccCanonical.headlineProvenance||'exact3'"),
    'no exact3 default provenance in Check-a-House stamps');
  assert.ok(!cc.includes('prior verified/deal-room ARV'), 'no prior verified/deal-room wording');
});

console.log('\ncomps-0033-signoff-dec20: ' + pass + ' pass / ' + fail + ' fail');
if (fail) { console.log('SIGN-OFF BLOCKERS:\n- ' + failures.join('\n- ')); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
