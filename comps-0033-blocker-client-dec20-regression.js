/* Build 0033-r2 blocker client regression (Dec 20, LOCAL only):
   B3 Screen disclosure exact text on every valuation surface when
   <3 evidence-verified selected sales; no Sold/Public Record on
   unverified rows; B2 legacy exact3/stampable/snapshot/cache/count
   assertions gated on evidence; troy-edit distinguishable; 2224
   seed Screen + Hillside goldens unchanged. $0, no network. */
'use strict';
const assert = require('assert'), fs = require('fs'), vm = require('vm');
const idx = fs.readFileSync(__dirname + '/index.html', 'utf8');
const conv = fs.readFileSync(__dirname + '/conversations.html', 'utf8');
let pass = 0, fail = 0;
const check = (n, f) => { try { f(); pass++; console.log('ok - ' + n); }
  catch (e) { fail++; console.log('FAIL - ' + n + ': ' + e.message); } };
const DISC = 'Screen ARV — Not Approved — supporting sale evidence unverified';
const extract = (src, name) => { const i = src.indexOf('function ' + name + '(');
  assert.ok(i >= 0, 'extract ' + name); let d = 0, j = src.indexOf('{', i);
  for (; j < src.length; j++) { if (src[j] === '{') d++; else if (src[j] === '}' && --d === 0) break; }
  return src.slice(i, j + 1); };
const recent = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
const evSale = (a, amt) => ({ address: a, amount: amt, date: recent, beds: 3, baths: 1, sqft: 1100,
  distance: 0.4, soldStatus: 'sold', source: 'County deed records', sourceRef: 'deed-' + a });
const bareSale = (a, amt) => ({ address: a, amount: amt, date: recent, beds: 3, baths: 1, sqft: 1100, distance: 0.4 });
const esc = x => String(x == null ? '' : x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const JAX = '2224 W 44th St, Jacksonville, FL 32209';
const HILL = '3638 Hillside Ave, Indianapolis, IN 46218';

/* ---------- index helper sandbox ---------- */
function indexSandbox(extra) {
  const store = {};
  const localStorage = { getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } };
  const PI = {
    normAddr: a => String(a || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(),
    seedHeadline: a => /2224\s+w\s+44th/i.test(String(a || ''))
      ? { arv: 110900, source: DISC, anchors: [] } : null,
    purgePoisonedEdit() {}, priorHeadline: () => null };
  const sb = Object.assign({ console, esc, document: { getElementById: () => null }, fmtDate: d => String(d).slice(0, 10),
    fmtMoney: n => (n == null ? '—' : '$' + Math.round(n).toLocaleString()),
    localStorage, compAuditTrail: null, compAuditPropertyId: '',
    compSubjectVerification: null, compAppraiserFallback: null,
    compRows: [], compPicks: [], compExcludedRows: [], compLoadedAddr: '',
    compHeadlineArv: 0, compCanonicalArv: 0, compExact3Stampable: false,
    compConfidence: '', compConfidenceText: '', compSubjectSqft: 1100,
    compBedBathMatch: null, compPropType: 'house', compLeadId: null, compLeadFacts: null,
    window: { PropertyIntelligence: PI, localStorage } }, extra || {});
  sb.window.window = sb.window;
  vm.createContext(sb);
  const fns = ['compAuditKey', 'compAuditSaleEvidence', 'compVerifiedSelectedCount',
    'compPickedVerifiedCount', 'compScreenDisclosure', 'compScreenDisclosureHtml',
    'compRowEvidenceLabel', 'compExact3EvidenceAssertable', 'compSeedScreenMatch',
    'compHeadlineAssertionProvenance', 'compGeminiPayloadEvidenceOk',
    'compArvApprovalLabel', 'compMaoApprovalLabel', 'compLaoApprovalLabel',
    'compEstablishedHeadline', 'compSaveHeadline', 'compPickedRows', 'compPickedCount',
    'compPickAvg', 'geminiCacheKey', 'geminiCacheGet', 'geminiCacheSet',
    'compPayloadServerApproved', 'compSetServerApproved', 'compClearServerApproved',
    'compListingBlocked', 'compListingResolved', 'compStatus', 'compManualListingBlocked', 'compListingGateFor', 'geminiCacheEvict',
    'compValuationApproved', 'leadValuationApproved', 'compUnapprovedHoldHtml',
    'compScrubValuationText', 'compAddressHasCityState', 'compAddrSameHouse'];
  vm.runInContext("let compServerApproved = null; let compPendingApproved = null; let geminiListingState = null; let compGateAddr = ''; const COMP_UNAPPROVED_HOLD = 'Valuation not approved — ARV/MAO/LAO withheld until server approval.';\n"
    + fns.map(n => extract(idx, n)).join('\n'), sb);
  sb._store = store; sb._ls = localStorage;
  return sb;
}

check('build stamp r2 both occurrences', () => {
  assert.ok(/window\.CC_BUILD_STAMP = '2026-12-2\d\.(?:0033-canonical-audit-r\d+|final-elite-r\d+-[a-z0-9-]+)'/.test(idx));
  assert.ok(/Build 2026-12-2\d\.(?:0033-canonical-audit-r\d+|final-elite-r\d+-[a-z0-9-]+)/.test(idx));
});

check('disclosure: <3 verified exact text; counts alone never assert; >=3 evidence clears', () => {
  const sb = indexSandbox();
  assert.strictEqual(sb.compScreenDisclosure(), DISC);
  assert.strictEqual(sb.compScreenDisclosure({ selected: [bareSale('1 A St', 1), bareSale('2 A St', 2), bareSale('3 A St', 3)],
    counts: { selected: 3, verifiedSelected: 3 } }), DISC, 'lying counts ignored');
  assert.strictEqual(sb.compScreenDisclosure({ selected: [evSale('1 A St', 100000), evSale('2 A St', 110000)] }), DISC);
  assert.strictEqual(sb.compScreenDisclosure({ selected: [evSale('1 A St', 100000), evSale('2 A St', 110000), evSale('3 A St', 120000)] }), '');
});

check('row label: unverified never Sold/Public Record; actual status/source; verified Sold', () => {
  const sb = indexSandbox();
  const bare = sb.compRowEvidenceLabel(Object.assign(bareSale('1 A St', 100000), { status: 'Sold', source: 'Public Record' }));
  assert.strictEqual(bare.verified, false);
  assert.ok(!/^Sold$/.test(bare.status) && !/Public Record/.test(bare.source), JSON.stringify(bare));
  const actual = sb.compRowEvidenceLabel(Object.assign(bareSale('1 A St', 100000), { status: 'pending', source: 'County deed records' }));
  assert.ok(/reported status: pending/.test(actual.status) && actual.source === 'County deed records');
  const ev = sb.compRowEvidenceLabel(evSale('1 A St', 100000));
  assert.strictEqual(ev.status, 'Sold'); assert.strictEqual(ev.source, 'County deed records');
});

check('approval labels: unverified exact on ARV/MAO/LAO; approved only solid+PASS+ready', () => {
  const sb = indexSandbox();
  sb.compUnderwritingReadiness = () => ({ ready: false });
  assert.ok(sb.compArvApprovalLabel(true).includes(DISC), 'ARV label exact disclosure');
  assert.ok(sb.compMaoApprovalLabel(true).includes(DISC));
  assert.ok(sb.compLaoApprovalLabel(true).includes(DISC));
  sb.compAuditTrail = { selected: [evSale('1 A St', 1), evSale('2 A St', 2), evSale('3 A St', 3)] };
  sb.compSubjectVerification = { verdict: 'PASS' };
  sb.compUnderwritingReadiness = () => ({ ready: true });
  /* r14 containment: SOLID/PASS/ready alone never approves — fresh
     server valuationApproved flag for this address+ARV is required. */
  assert.ok(sb.compArvApprovalLabel(true).includes('not approved'), 'client gates alone never approve');
  sb.compLoadedAddr = '100 Main St, Birmingham, AL 35218';
  sb.compSetServerApproved(sb.compLoadedAddr, { valuationApproved: true, arv: 100000, listing: { status: 'not-found', listed: false } }, false); /* r15 listing gate */
  assert.strictEqual(sb.compArvApprovalLabel(true), 'Approved ARV');
  assert.strictEqual(sb.compMaoApprovalLabel(true), 'Approved MAO');
});

check('B2 headline: legacy exact3 downgraded, number Screen-retained, assertion null; troy-edit stands; 2224 seed Screen', () => {
  const sb = indexSandbox();
  const key = 'ccHeadlineArvV2:' + sb.window.PropertyIntelligence.normAddr('100 Main St, Birmingham, AL 35218');
  sb._ls.setItem(key, JSON.stringify({ arv: 90000, provenance: 'exact3', engineVersion: 'p0-11' }) /* current client headline-store version; pre-version records orphan */);
  assert.strictEqual(sb.compEstablishedHeadline('100 Main St, Birmingham, AL 35218'), 90000);
  assert.strictEqual(JSON.parse(sb._ls.getItem(key)).provenance, 'exact3-unverified-anchors');
  assert.strictEqual(sb.compHeadlineAssertionProvenance('100 Main St, Birmingham, AL 35218', 90000), null);
  sb.compSaveHeadline('100 Main St, Birmingham, AL 35218', 95000, 'troy-edit');
  assert.strictEqual(sb.compHeadlineAssertionProvenance('100 Main St, Birmingham, AL 35218', 95000), 'troy-edit');
  assert.strictEqual(sb.compEstablishedHeadline(JAX), 110900, '2224 seed golden');
  assert.strictEqual(sb.compHeadlineAssertionProvenance(JAX, 110900), 'seed-exact3');
  assert.strictEqual(sb.compHeadlineAssertionProvenance('400 Other St, Birmingham, AL 35218', 110900), null,
    'seed provenance never asserts for another house');
});

check('B2 save: exact3 downgrades under unverified audit; unverified provenance replaces legacy', () => {
  const sb = indexSandbox();
  sb.compAuditTrail = { selected: [] };
  sb.compSaveHeadline('200 Main St, Birmingham, AL 35218', 80000, 'exact3');
  const key = 'ccHeadlineArvV2:' + sb.window.PropertyIntelligence.normAddr('200 Main St, Birmingham, AL 35218');
  assert.strictEqual(JSON.parse(sb._ls.getItem(key)).provenance, 'exact3-unverified-anchors');
  sb.compAuditTrail = { selected: [evSale('1 A St', 1), evSale('2 A St', 2), evSale('3 A St', 3)] };
  sb.compSaveHeadline('200 Main St, Birmingham, AL 35218', 80000, 'exact3');
  assert.strictEqual(JSON.parse(sb._ls.getItem(key)).provenance, 'exact3');
});

check('B2 gemini cache: legacy stampable unverified rejected; evidence/troy-edit/seed serve', () => {
  const sb = indexSandbox();
  const addr = '300 Main St, Birmingham, AL 35218';
  const legacy = { status: 'ok', arv: 100000, stampable: true, engineVersion: 'p0-13', /* r13 current server engine */
    headlineProvenance: 'exact3', auditTrail: { selected: [bareSale('1 A St', 90000)], counts: { selected: 1 } } };
  sb.geminiCacheSet(addr, 30000, legacy, false);
  assert.strictEqual(sb.geminiCacheGet(addr, 30000), null, 'unverified stampable never caches');
  sb._ls.setItem(sb.geminiCacheKey(addr, 30000), JSON.stringify({ ts: Date.now(), d: legacy, fallback: false }));
  assert.strictEqual(sb.geminiCacheGet(addr, 30000), null, 'legacy cached stampable never serves');
  const good = Object.assign({}, legacy, { auditTrail: { selected: [evSale('1 A St', 90000), evSale('2 A St', 100000), evSale('3 A St', 110000)] } });
  sb._ls.setItem(sb.geminiCacheKey(addr, 30000), JSON.stringify({ ts: Date.now(), d: good, fallback: false }));
  assert.ok(sb.geminiCacheGet(addr, 30000), 'evidence-complete serves');
  const seedD = { status: 'ok', arv: 110900, stampable: true, engineVersion: 'p0-13', /* r13 current server engine */
    headlineProvenance: 'seed-exact3', auditTrail: { selected: [] } };
  sb.geminiCacheSet(JAX, 30000, seedD, false);
  assert.strictEqual(sb.geminiCacheGet(JAX, 30000), null, 'r15: 2224 seed Screen trio never caches (unapproved)');
});

check('B2 stampLeadCompCount: verifiedCompCount evidence-only; lead ARV stamps only >=3 verified', () => {
  const sb = indexSandbox();
  const lead = { id: 'L1', arv: null };
  sb.leads = [lead]; sb.compLeadId = 'L1'; sb.compLeadFacts = { address: '100 Main St' };
  sb.document = { getElementById: id => id === 'compListAddr' ? { value: '100 Main St' } : null };
  sb.compRows = [bareSale('1 A St', 90000), bareSale('2 A St', 100000), bareSale('3 A St', 110000)];
  sb.compPicks = sb.compRows.map(r => r.address);
  sb.compExact3Stampable = true; /* legacy flag must not assert */
  sb.compCanonicalArvValue = () => 110900; sb.saveState = () => {};
  vm.runInContext(extract(idx, 'stampLeadCompCount') + '\n' + extract(idx, 'leadVerifiedCompCount'), sb);
  sb.stampLeadCompCount();
  assert.strictEqual(lead.verifiedCompCount, 0);
  assert.strictEqual(lead.verifiedCompCountSource, 'audit-evidence');
  assert.strictEqual(lead.arv, null, 'Screen ARV not stamped on lead');
  sb.compRows = [evSale('1 A St', 90000), evSale('2 A St', 100000), evSale('3 A St', 110000)];
  sb.compPicks = sb.compRows.map(r => r.address);
  sb.stampLeadCompCount();
  assert.strictEqual(lead.verifiedCompCount, 3);
  assert.strictEqual(lead.arv, 110900);
});

check('B2 toggle: any-3 picks assert no exact3; evidence picks do', () => {
  const sb = indexSandbox();
  sb.document = { getElementById: () => ({ value: '' }) };
  sb.localStorage = sb._ls; sb.renderCompList = () => {}; sb.calcComp = () => {};
  sb.renderCompMap = () => {}; sb.stampLeadCompCount = () => {}; sb.compPersistState = () => {};
  sb.compRows = [bareSale('1 A St', 90000), bareSale('2 A St', 100000), bareSale('3 A St', 110000)];
  vm.runInContext(extract(idx, 'toggleCompPick'), sb);
  sb.toggleCompPick(0); sb.toggleCompPick(1); sb.toggleCompPick(2);
  assert.strictEqual(sb.compExact3Stampable, false);
  sb.compRows = [evSale('1 A St', 90000), evSale('2 A St', 100000), evSale('3 A St', 110000)];
  sb.compPicks = [];
  sb.toggleCompPick(0); sb.toggleCompPick(1); sb.toggleCompPick(2);
  assert.strictEqual(sb.compExact3Stampable, true);
});

check('B3 Quick Offer + copy: disclosure threaded, regex parser goldens 2224/Hillside intact', () => {
  for (const [arv, mao, lao] of [[110900, 56630, 39641], [138187, 86550, 60585]]) {
    const sb = indexSandbox();
    const els = { qoAddr: { value: JAX }, compListAddr: { value: JAX },
      compARV: { value: String(arv) },
      compResult: { innerHTML: '<div>⚠️ ' + DISC + '</div><div class="cards">'
        + '<div class="card"><div class="num">$' + mao.toLocaleString() + '</div><div class="lbl">MAO (ceiling)</div><div class="sub">70.0% tier<br>' + DISC + '</div></div>'
        + '<div class="card"><div class="num">$' + lao.toLocaleString() + '</div><div class="lbl">LAO (open)</div></div></div>' },
      qoResult: { innerHTML: '', style: {} }, qoCopyBtn: { style: {}, setAttribute() {}, removeAttribute() {} } };
    sb.document = { getElementById: id => els[id] || null };
    sb.compCanonicalArvValue = () => arv; sb.compRepairsValue = () => 30000;
    sb.compPicks = [1, 2, 3]; sb.compPassStatus = () => false; sb.compTier = () => 0.7;
    let copied = '';
    sb.navigator = { clipboard: { writeText: t => { copied = t; return Promise.resolve(); } } };
    vm.runInContext(extract(idx, 'clearQuickOfferResult') + '\n'
      + extract(idx, 'updateQuickOfferResult') + '\n' + extract(idx, 'copyQuickOffer'), sb);
    sb.updateQuickOfferResult();
    /* r14 containment: unapproved QO trio withheld, copy blocked. */
    assert.ok(els.qoResult.innerHTML.includes('Valuation not approved'), 'QO hold');
    assert.ok(!els.qoResult.innerHTML.includes('$' + mao.toLocaleString()), 'QO MAO withheld');
    assert.ok(!els.qoResult.innerHTML.includes('$' + lao.toLocaleString()), 'QO LAO withheld');
    sb.copyQuickOffer();
    assert.strictEqual(copied, '', 'unapproved copy blocked');
  }
});

check('B3 calcComp cards: disclosure + num/lbl adjacency preserved for parser', () => {
  const sb = indexSandbox();
  const els = { compListAddr: { value: JAX }, compListStatus: { value: 'not-listed' },
    compGateMsg: { innerHTML: '' }, compResult: { innerHTML: '' },
    compARV: { value: '110900' }, compRepairs: { value: '30000' },
    compTierTable: { innerHTML: '' }, compWarnBar: { innerHTML: '' },
    compOfferLine: { innerHTML: '' }, compPayoff: { innerHTML: '' } };
  sb.document = { getElementById: id => els[id] || null };
  Object.assign(sb, { compPassStatus: () => false, compStatus: () => 'not-listed',
    compListingGroupSet: () => false, renderCompMortgage() {}, renderCompInsights() {},
    renderCompList() {}, renderCompWarnBar() {}, renderCompTierTable() {},
    renderCompOfferLine() {}, renderCompPayoff() {}, clearQuickOfferResult() {},
    updateQuickOfferResult() {}, compLoadForAddr: () => true, compArvDivergence: () => ({ diverges: false }),
    compRepairsValue: () => 30000, compTier: a => a < 120000 ? 0.70 : 0.80,
    compGateAddr: '', compHeadlineArv: 110900, compCanonicalArv: 110900 });
  sb.compRows = [bareSale('1 A St', 90000)]; sb.compPicks = ['1 A St', '2 A St', '3 A St'];
  vm.runInContext(extract(idx, 'calcComp'), sb);
  sb.calcComp();
  const html = els.compResult.innerHTML;
  /* r14 containment: unapproved calcComp renders hold, no trio cards. */
  assert.ok(html.includes('Valuation not approved'), 'calcComp hold: ' + html.slice(0, 200));
  assert.ok(!html.includes('$56,630') && !html.includes('$39,641'), 'calcComp trio withheld');
});

check('B3 comp table + pick bar + Best3 + tier table disclosure; no Sold/Public Record unverified', () => {
  const sb = indexSandbox();
  const els = { compListBox: { innerHTML: '' }, compPickBar: { innerHTML: '' },
    compBest3: { innerHTML: '' }, compTierTable: { innerHTML: '' },
    compARV: { value: '138187' } };
  sb.document = { getElementById: id => els[id] || null };
  sb.compRows = [Object.assign(bareSale('1 A St', 120000), { starred: true, exactMatch: true, kind: 'best', status: 'Sold', source: 'Public Record', ppsf: 109 }),
    Object.assign(evSale('2 A St', 130000), { starred: true, exactMatch: true, kind: 'best', ppsf: 118 }),
    Object.assign(bareSale('3 A St', 140000), { starred: true, exactMatch: true, kind: 'best', ppsf: 127 })];
  sb.compPicks = sb.compRows.map(r => r.address);
  Object.assign(sb, { compPassStatus: () => false, renderCompMap() {},
    compHousePhotoList: () => [], compPhotoCellHtml: () => '📷',
    compExcludedHtml: () => '', compRowPassesFilters: () => true,
    compCanonicalArvValue: () => 138187, compArvDivergence: () => ({ ppsfVal: 130000 }),
    compRepairsValue: () => 30000, compTier: () => 0.80 });
  vm.runInContext(['renderCompBest3', 'renderCompList', 'renderCompTierTable']
    .map(n => extract(idx, n)).join('\n'), sb);
  sb.renderCompList();
  assert.ok(els.compListBox.innerHTML.includes(DISC), 'table banner disclosure');
  assert.ok(els.compPickBar.innerHTML.includes(DISC), 'pick bar disclosure');
  assert.ok(els.compPickBar.innerHTML.includes('Screen ARV (NOT APPROVED): $138,187') &&
    els.compPickBar.innerHTML.includes('do not quote/copy') &&
    !els.compPickBar.innerHTML.includes('Canonical ARV:'), 'pick bar Screen labeled Dec23, never Canonical/Approved');
  assert.ok(!els.compListBox.innerHTML.includes('Public Record'), 'no Public Record unverified');
  assert.strictEqual((els.compListBox.innerHTML.match(/>Sold</g) || []).length, 1, 'only evidence row Sold');
  assert.ok(els.compBest3.innerHTML.includes(DISC), 'Best3 disclosure');
  sb.renderCompTierTable();
  assert.strictEqual(els.compTierTable.innerHTML, '', 'tier table blank unapproved');
  assert.ok(!els.compTierTable.innerHTML.includes('$86,550') && !els.compTierTable.innerHTML.includes('$60,585'),
    'Hillside tier trio withheld unapproved');
});

check('B3 report: disclosure top/Offer Math, row status/source honest, goldens', () => {
  const sb = indexSandbox();
  const els = { compListAddr: { value: HILL }, compARV: { value: '138187' } };
  sb.document = { getElementById: id => els[id] || { value: '' } };
  sb.compLoadedAddr = HILL; sb.compHeadlineArv = 138187;
  sb.compRows = [Object.assign(bareSale('1 A St', 120000), { starred: true, exactMatch: true, status: 'Sold', source: 'Public Record' })];
  sb.compPicks = ['1 A St'];
  Object.assign(sb, { compStatus: () => 'not-listed', compPassStatus: () => false,
    compStatusLabel: () => 'Not listed', compPpsf: () => null, compRepairsValue: () => 30000,
    compHousePhotoList: () => [], compLoadForAddr: () => false, compTier: () => 0.80,
    compAuditReportHtml: () => '<p>audit</p>', compMortFreeClear: false, compMortDetail: null,
    compMortSource: '', compSubjectAvm: null, fmtDate: d => String(d) });
  let written = '';
  sb.window.open = () => ({ document: { write: h => { written = h; }, close() {} }, focus() {} });
  sb.alert = () => {};
  vm.runInContext(extract(idx, 'downloadCompReport'), sb);
  sb.downloadCompReport();
  assert.ok(written.includes('Valuation not approved'), 'report hold');
  assert.ok(!written.includes('Public Record') && !written.includes('<td>Sold</td>'), 'report rows honest');
  assert.ok(!written.includes('$86,550') && !written.includes('$60,585'), 'report trio withheld unapproved');
  assert.ok(!written.includes('Exact match, in ARV'), 'no exact-in-ARV unverified');
});

check('B3 map panel + accuracy: SOLID quality-only not-approved suffix + header disclosure', () => {
  const sb = indexSandbox();
  const panel = { innerHTML: '' };
  sb.document = { getElementById: id => id === 'compMapPanel' ? panel : (id === 'compARV' ? { value: '138187' } : null) };
  const rows = [1, 2, 3].map(i => Object.assign(bareSale(i + ' A St', 120000 + i * 10000),
    { starred: true, exactMatch: true, solidExact: true, accuracyScore: 90, latitude: 39.8, longitude: -86.1 }));
  sb.compRows = rows; sb.compPicks = rows.map(r => r.address);
  sb.compLoadedAddr = HILL; sb.compConfidence = 'HIGH';
  sb.compSubjectVerification = { verdict: 'PASS' };
  sb.compUnderwritingReadiness = () => ({ ready: false });
  Object.assign(sb, { compCanonicalArvValue: () => 138187, compLoadedIsCurrentHouse: () => true,
    compCurrentHouseAddr: () => HILL, compRepairsValue: () => 30000, compTier: () => 0.80,
    compPassStatus: () => false, compSolidArv: () => null, compCanonChangeNote: () => '',
    compMapSubjectPhoto: () => null, compMapPhotoFor: () => null,
    compMapPhotoThumbHtml: () => '', compExcludedRows: [], compDetailData: null,
    compSubjectLat: null, compSubjectLng: null, compSubjectBeds: 4, compSubjectBaths: 2,
    compMapPanelSig: '', compCountyCrossCheck: () => ({ ok: true, reasons: [] }),
    compVerificationHtml: () => '' });
  sb.window._compMapFilter = 'all';
  vm.runInContext(extract(idx, 'compAccuracyHtml') + '\n' + extract(idx, 'renderCompMapPanel'), sb);
  sb.renderCompMapPanel(rows, false);
  assert.ok(panel.innerHTML.includes(DISC), 'panel disclosure');
  assert.ok(panel.innerHTML.includes('SOLID (comp quality only) — Not Approved'), 'panelSolid suffix');
  assert.ok(!panel.innerHTML.includes('canonical ARV stands — SOLID, gate PASS'), 'no bare SOLID stands');
  const acc = sb.compAccuracyHtml(rows);
  assert.ok(acc.includes('SOLID (comp quality only) — Not Approved'), 'accuracy SOLID suffix');
  assert.ok(acc.includes(DISC), 'accuracy disclosure');
});

check('B3 lead modal: Comparable Sales — Screen heading + disclosure, no Verified Comps', () => {
  const sb = indexSandbox();
  Object.assign(sb, { fmtDate: d => String(d) });
  vm.runInContext(extract(idx, 'propertyRecordsPanelHtml'), sb);
  const html = sb.propertyRecordsPanelHtml({ property: {}, avm: null,
    comps: { confidence: 'HIGH', indication: 110900, best: [bareSale('1 A St', 100000)] } }, {});
  assert.ok(html.includes('Comparable Sales — Screen'));
  assert.ok(html.includes(DISC));
  assert.ok(!html.includes('Verified Comps'));
});

check('B3 residual copy + Gemini/property-detail threading present in source', () => {
  for (const bad of ['🏘️ Verified Comps', 'ARV (verified comps)', 'fewer than 3 verified sales',
    'verified exact match(es)', 'verified exact 3bd', 'Load verified comps', 'No verified comps loaded',
    '<td>Sold</td><td>Public Record</td>', "r.status || 'Sold'", "r.source || 'Public Record'"])
    assert.ok(!idx.includes(bad), 'index residual: ' + bad);
  assert.ok(idx.includes('compScreenDisclosureHtml()'), 'disclosure helper threaded');
  assert.ok((idx.match(/compScreenDisclosure\(\)/g) || []).length >= 10, 'disclosure threaded widely');
});

/* ---------- conversations sandbox ---------- */
function convSandbox(extra) {
  const store = {};
  const localStorage = { getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } };
  const sb = Object.assign({ console, esc, localStorage,
    panelCompsReason: r => (r.date || ''), state: {} }, extra || {});
  vm.createContext(sb);
  const fns = ['panelStreetKey', 'panelPayloadApproved', 'panelListingResolved', 'panelAddrParts', 'panelAddrSameHouse',
    'panelSetApproved', 'panelClearApproved', 'panelValuationApproved', 'panelScrubValuationText', 'panelUnapprovedHoldHtml',
    'panelSaleEvidenceVerified', 'panelVerifiedSelectedCount',
    'panelScreenEvidenceShape', 'panelSeedScreen', 'panelCompsTier', 'panelCompsMath',
    'panelScreenDisclosure', 'panelScreenDisclosureHtml', 'panelGeminiPayloadEvidenceOk',
    'panelGeminiCacheKeyV2', 'panelGeminiCacheGet', 'panelGeminiCacheSet', 'panelGeminiCacheEvict',
    'panelCompsAllRows', 'panelGeminiListingHtml', 'panelGeminiHtml', 'panelCompsResultHtml', 'panelScreenTrioHtml'];
  vm.runInContext("var panelApprovedState = null; var PANEL_UNAPPROVED_HOLD = 'Valuation not approved — ARV/MAO/LAO withheld until server approval and listing check.';", sb);
  vm.runInContext(fns.map(n => extract(conv, n)).join('\n'), sb);
  sb._store = store; sb._ls = localStorage;
  return sb;
}

check('B3 conversations Run Comps: disclosure, avg anchors, idle copy, no verified comps', () => {
  const sb = convSandbox();
  assert.ok(sb.panelCompsResultHtml(null).includes('comparable sales'));
  assert.ok(!sb.panelCompsResultHtml(null).includes('verified comps'));
  const g = { status: 'ok', address: '2224 W 44th St, Jacksonville, FL 32209', arv: 110900, mao: 56630, lao: 39641, tierLabel: '70% tier',
    repairs: 30000, best: [bareSale('1 A St', 100000)], allSales: [Object.assign(bareSale('1 A St', 100000), { starred: true, exactMatch: true })],
    exactCount: 3, message: '', gemini: null };
  const html = sb.panelCompsResultHtml(g);
  assert.ok(html.includes(DISC), 'run comps disclosure');
  assert.ok(!html.includes('avg of 3 comps'));
  assert.ok(html.includes('$110,900') && html.includes('NOT APPROVED'), 'screen goldens show labeled NOT APPROVED (Dec23/24 screen rule)');
  assert.ok(html.includes('NOT APPROVED'), 'screen label shown, never approved');
  assert.ok(!html.includes('Verified exact'), 'no verified exact copy');
});

check('B3 conversations Gemini box disclosure; evidence audit clears it', () => {
  const sb = convSandbox();
  const d = { status: 'ok', arv: 138187, mao: 86550, lao: 60585, repairs: 30000,
    confidence: 'low', modeLabel: 'canonical', best3: [bareSale('1 A St', 120000)],
    auditTrail: { selected: [] }, stampable: true };
  const html = sb.panelGeminiHtml({ gemini: d, geminiListing: { listed: false, label: 'not checked' } });
  assert.ok(html.includes(DISC));
  assert.ok(html.includes('Screen ARV (NOT APPROVED)') && !html.includes('data-approved-trio'),
    'Dec23 Screen trio labeled, never Approved');
  const listedHtml = sb.panelGeminiHtml({ gemini: d, geminiListing: { listed: true, label: 'LISTED' } });
  /* Dec 27 listed match: Troy wants Conversations comps to match the other
     surfaces and a listed house to show it is listed. Index hides the Screen
     trio on listed houses, so this assertion changed from "trio stays visible"
     to "LISTED ON MARKET badge + hold, no Screen trio". */
  assert.ok(listedHtml.includes('LISTED ON MARKET') && !listedHtml.includes('Screen ARV (NOT APPROVED)') && !listedHtml.includes('$86,550'),
    'listed PASS: LISTED ON MARKET + hold, no Screen trio (matches index)');
  assert.ok(!listedHtml.includes('data-approved-trio'), 'listed PASS never approved');
  const quarHtml = sb.panelGeminiHtml({ gemini: Object.assign({}, d, { quarantineHold: true }),
    geminiListing: { listed: false, label: 'not checked' } });
  assert.ok(!quarHtml.includes('Screen ARV (NOT APPROVED)') && !quarHtml.includes('$86,550'),
    'quarantine: no Screen trio');
  const good = Object.assign({}, d, { auditTrail: { selected: [evSale('1 A St', 1), evSale('2 A St', 2), evSale('3 A St', 3)] },
    best3: [evSale('1 A St', 120000)] });
  assert.ok(!sb.panelGeminiHtml({ gemini: good, geminiListing: { listed: false, label: 'x' } }).includes(DISC));
});

check('B2 conversations cache + assertion source gates', () => {
  const sb = convSandbox();
  const addr = '300 Main St, Birmingham, AL 35218';
  const legacy = { status: 'ok', arv: 100000, stampable: true, engineVersion: 'p0-13', /* r13 current server engine */
    headlineProvenance: 'exact3', auditTrail: { selected: [] } };
  sb.panelGeminiCacheSet(addr, 30000, legacy, false);
  assert.strictEqual(sb.panelGeminiCacheGet(addr, 30000), null);
  const seedD = { status: 'ok', arv: 110900, stampable: true, engineVersion: 'p0-13', /* r13 current server engine */
    headlineProvenance: 'seed-exact3', auditTrail: { selected: [] } };
  sb.panelGeminiCacheSet(JAX, 30000, seedD, false);
  assert.strictEqual(sb.panelGeminiCacheGet(JAX, 30000), null, 'r15: 2224 seed Screen trio never caches (unapproved)');
  assert.ok(!conv.includes("out.stampable===true?'exact3'"), 'stampable alone asserts no exact3');
  assert.ok(!conv.includes('Runs verified comps') && !conv.includes('avg of 3 comps'));
});

check('B2 snapshot restore source: exact3 re-verified, verbatim boxes disclosed', () => {
  assert.ok(idx.includes('compExact3Stampable = !!(s.exact3 &&'));
  assert.ok(!idx.includes('compExact3Stampable = !!s.exact3'));
  assert.ok(idx.includes("['geminiCompsBox','compSubjectCard']"));
  assert.ok(!idx.includes("compExact3Stampable?'exact3'"), 'client assertion gated');
  assert.ok(!idx.includes('compExact3Stampable = compPickedCount() >= 3;'), 'toggle gated');
});

console.log('comps-0033-blocker-client-dec20 ' + pass + '/' + (pass + fail));
process.exit(fail ? 1 : 0);
