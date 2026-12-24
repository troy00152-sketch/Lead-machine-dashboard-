/* Dec 19 2026 comps sweep breaks — regression.
   Fixture: 3638 Hillside, 79 sales (3 starred best + 76 context),
   canonical ARV $139,227, picks avg $163k context, stale alert
   $156,479, My Leads tax $3,500. Golden 2224 $110,900/$56,630/$39,641.
   Run: node comps-sweep-dec19-regression.js */
'use strict';
const fs = require('fs');
const assert = require('assert');
const idx = fs.readFileSync('index.html', 'utf8');
const imagery = fs.readFileSync('cc-imagery.js', 'utf8');
let pass = 0, fail = 0;
const check = (n, fn) => { try { fn(); pass++; console.log('ok - ' + n); }
  catch (e) { fail++; console.log('FAIL - ' + n + ': ' + e.message); } };

function extractFn(src, name) {
  const start = src.indexOf('function ' + name + '(');
  assert.ok(start >= 0, name + ' present');
  let i = src.indexOf('{', start), depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}') { depth--; if (!depth) return src.slice(start, j + 1); }
  }
  throw new Error('unbalanced ' + name);
}
const HILLSIDE = '3638 Hillside Ave, Indianapolis, IN 46218';
const rows79 = () => {
  const rows = [190000, 156000, 143000].map((amount, i) => ({
    address: (3500 + i) + ' Hillside Ave', amount, beds: 4, baths: 1, sqft: 1100,
    kind: 'best', starred: true, exactMatch: true, date: '2026-11-01', distance: 0.5,
    adjustedAmount: amount - 5000, accuracyScore: 90 })); /* scored picks: unscored never restore (Dec20) */
  for (let i = 0; i < 76; i++) rows.push({
    address: (3600 + i) + ' Context St', amount: 120000 + i * 1000, beds: 3, baths: 1,
    sqft: 900, kind: 'context', date: '2026-10-01', distance: 1 });
  return rows;
};

/* --- source-level pins per sweep item --- */
check('fly-around: real transform animation + honest stills label + loaded-only swaps', () => {
  assert.ok(imagery.includes('Animated aerial fly-in — still aerial photos zooming in, not 3D video'));
  assert.ok(imagery.includes("img.style.transform = 'scale(1.85)"));
  assert.ok(imagery.includes('if (loaded[idx]'));
});
check('persist: sessionStorage + hash, restore on enter/reload/popstate, external click snapshot', () => {
  for (const s of ["sessionStorage.setItem('ccCompsStateV1'", "'#comps/' + encodeURIComponent",
    'compRestoreState()', "addEventListener('popstate'", "addEventListener('pagehide'",
    "closest('a[href]')", 'if(wasComps && name !== \'comps\''])
    assert.ok(idx.includes(s), s);
  assert.ok(!idx.includes("if(wasComps && name !== 'comps') resetCompsPage()"), 'wipe on leave gone');
});
check('land: filters stay, land-only view, no house-derived Land Value', () => {
  assert.ok(idx.includes('beds/sqft filters STAY visible in land mode'));
  assert.ok(idx.includes('compLandPickedRows()'));
  assert.ok(idx.includes('No land/lot comps in this loaded set'));
  assert.ok(!idx.includes('Auto-fill land value from comp picks average'));
});
check('subject popup same Street View source, no street slot contradiction', () => {
  assert.ok(idx.includes('compSubjectStreetView(subjLat, subjLng, addr)'));
  assert.ok(idx.includes('compPhotoPopupHtml(subjPhotos, addr, null, null)'));
});
check('lightbox address caption + current-gallery handlers', () => {
  assert.ok(idx.includes('id="lightboxCaption"'));
  assert.ok(idx.includes('window._compLbState'));
  assert.ok(idx.includes('window._compGalleryAddr[gid] = showAddr'));
});
check('Target/Buyer Match route: persist + stale price cleared + record prefill', () => {
  const fn = extractFn(idx, 'detailGoBuyerMatch');
  assert.ok(fn.includes('compPersistState()') && fn.includes("bp.value = ''"));
  assert.ok(fn.includes('city: prop.city'));
});
check('all rows pickable: no kind guard in toggle or render', () => {
  assert.ok(!extractFn(idx, 'toggleCompPick').includes("r.kind !== 'best') return"));
  assert.ok(idx.includes('const pickable = !listed;'));
});
check('canonical ARV: avg labeled context, warn uses canonical, tax never ARV', () => {
  assert.ok(idx.includes('picks average $'));
  assert.ok(idx.includes('Canonical ARV $'));
  assert.ok(idx.includes('provider estimate/tax value is never stamped as ARV'));
  assert.ok(!idx.includes('l.arv = d.estimatedValue'));
});
check('adjusted: no raw field name user-visible, Gemini reconciles to table', () => {
  assert.ok(!/→ adjustedAmount/.test(idx));
  assert.ok(idx.includes("money(tableAdj[String(b.address).toLowerCase()]) + ' (table)</span>'"));
  assert.ok(idx.includes("' (Gemini)</span>'"));
});
check('LOA typo gone, LAO mobile CSS, loading cleared on settle', () => {
  assert.ok(!/\bLOA\b/.test(idx.replace(/LOADING|LOAD/g, '')));
  assert.ok(idx.includes('#compResult .card .num'));
  assert.ok(idx.includes('loading text never sticks'));
});

/* --- functional: land classification + canonical/tax --- */
check('land rows: house sales are not land, lot sales are', () => {
  const compRows = rows79().concat([
    { address: '1 Lot Ln', amount: 20000, beds: null, baths: null, sqft: null, propertyType: 'Vacant Land' },
    { address: '2 Lot Ln', amount: 25000, beds: 0, baths: 0, sqft: 0, lotAcres: 0.2 }]);
  const src = extractFn(idx, 'compIsLandRow') + extractFn(idx, 'compLandRows') + extractFn(idx, 'compLandPickedRows');
  const compPicks = ['3500 Hillside Ave', '1 Lot Ln'];
  const f = eval(src + '; ({ compIsLandRow, compLandRows, compLandPickedRows })');
  assert.strictEqual(f.compLandRows().length, 2);
  assert.deepStrictEqual(f.compLandPickedRows().map(r => r.address), ['1 Lot Ln'],
    'house pick never prices land');
});
check('leadCanonicalArv: $3,500 tax never ARV, canonical $139,227 stands', () => {
  const src = extractFn(idx, 'compTaxLikeValue') + extractFn(idx, 'leadCanonicalArv');
  const leadCanonicalArv = eval(src + '; leadCanonicalArv');
  assert.strictEqual(leadCanonicalArv({ arv: 3500, estimatedValue: 3500, assessedValue: 3500, bedrooms: 4, sqft: 754 }), null);
  assert.strictEqual(leadCanonicalArv({ arv: 139227, arvSource: 'canonical-comps', estimatedValue: 3500, verifiedCompCount: 3 }), 139227);
  assert.strictEqual(leadCanonicalArv({ arv: 110900, estimatedValue: null }), 110900, 'Troy hand-typed');
});

/* --- functional: renderCompList pickable 79 + land view --- */
function renderList(propType) {
  const els = { compListBox: { innerHTML: '' }, compPickBar: { innerHTML: '' } };
  const document = { getElementById: id => els[id] || null };
  const compRows = rows79();
  const compPicks = compRows.slice(0, 3).map(r => r.address);
  const compPropType = propType, compAppraiserFallback = null, compBedBathMatch = null;
  const compConfidence = '', compConfidenceText = '', compSubjectSqft = 754;
  const compHeadlineArv = 139227, compCanonicalArv = 139227;
  const esc = s => String(s), fmtDate = d => d;
  const compPassStatus = () => false, renderCompMap = () => {}, renderCompBest3 = () => {};
  const compPhotoList = () => [], compHousePhotoList = () => [], compPhotoCellHtml = () => '📷'; /* compHousePhotoList: photo-intelligence render dep */
  const compExcludedHtml = () => '', compRowPassesFilters = () => true;
  const compIsLandRow = eval(extractFn(idx, 'compIsLandRow') + '; compIsLandRow');
  const compLandRows = () => compRows.filter(compIsLandRow);
  const compPickedRows = () => compRows.filter(r => compPicks.includes(r.address));
  const compPickAvg = () => 163000;
  const compArvDivergence = () => ({ ppsfVal: 156479 });
  const compCanonicalArvValue = () => 139227;
  const compValuationApproved = () => false; /* Screen state */
  const compScrubValuationText = t => String(t == null ? '' : t).replace(/\$[\d,]+/g, '[withheld]');
  const COMP_UNAPPROVED_HOLD = 'Valuation not approved — ARV/MAO/LAO withheld until server approval and listing check.';
  const renderCompList = eval(extractFn(idx, 'renderCompList') + '; renderCompList');
  renderCompList();
  return els;
}
check('Hillside table: all 79 rows pickable (not 3 + 76 dashes)', () => {
  const els = renderList('house');
  const boxes = (els.compListBox.innerHTML.match(/type="checkbox"/g) || []).length;
  assert.strictEqual(boxes, 79, 'checkboxes=' + boxes);
  assert.ok(els.compPickBar.innerHTML.includes('Screen ARV (NOT APPROVED): $139,227'),
    'Dec23 pick bar Screen labeled: ' + els.compPickBar.innerHTML.slice(0, 240));
  assert.ok(!els.compPickBar.innerHTML.includes('Canonical ARV:'));
  assert.ok(els.compPickBar.innerHTML.includes('picks average $163,000 (context only, NOT ARV)'));
});
check('Hillside land mode: 79 house sales hidden, honest no-land-comps', () => {
  const els = renderList('land');
  assert.ok(els.compListBox.innerHTML.includes('no land/lot sales in this loaded set'));
  assert.ok(!els.compListBox.innerHTML.includes('3500 Hillside Ave'), 'house rows hidden');
});

/* --- functional: persist/restore round-trip (Buyer Match return) --- */
check('persist/restore: table, mortgage, fields back; restored trio blank until fresh approval (r15)', () => {
  const store = {};
  const sessionStorage = { getItem: k => store[k] || null, setItem: (k, v) => { store[k] = v; },
    removeItem: k => { delete store[k]; } };
  const mkEl = () => ({ value: '', innerHTML: '', textContent: '', style: {} });
  const els = {};
  const document = { getElementById: id => els[id] || (els[id] = mkEl()),
    querySelector: () => ({ id: 'page-comps' }), addEventListener: () => {} };
  const location = { hash: '' };
  const history = { replaceState: (a, b, url) => { location.hash = url; } };
  const window = { addEventListener: () => {} };
  let compRows = rows79(), compPicks = compRows.slice(0, 3).map(r => r.address);
  let compExcludedRows = [], compLoadedAddr = HILLSIDE, compLastAddr = HILLSIDE;
  let compGateAddr = HILLSIDE, compListingAddr = HILLSIDE;
  let compHeadlineArv = 139227, compCanonicalArv = 139227, compExact3Stampable = true;
  let compScreenPayload = null, compScreenPayloadAddr = ''; /* Dec24 main-cards */
  let compConfidence = 'HIGH', compConfidenceText = '', compBedBathMatch = { matched: 3 };
  let compAppraiserFallback = null, compSubjectIsLot = false, compLotMarketValue = null;
  let compLotAcres = null, compSubjectSqft = 754, compSubjectAvm = null;
  let compSubjectBeds = 4, compSubjectBaths = null, compDetailData = { property: { city: 'Indianapolis' } };
  let compStabilityWarns = [], compSubjectLat = 39.822524, compSubjectLng = -86.123282;
  let compFilters = { radius: 0, recency: 0, beds: 'any', sqft: 'any' }, compPropType = 'house';
  let compLeadId = null, compLeadFacts = null;
  let compSubjectVerification = null, compAuditTrail = null; /* persist v8 deps */
  let compMortFreeClear = false, compMortLoadedAddr = HILLSIDE, compMortSource = 'records';
  let compMortDetail = { lender: 'Test Bank', amount: 50000 }, compMortManualMode = false;
  let compMortRecordsTried = true, compMortRecordsEmpty = false;
  const syncCompFilterChips = () => {}, updateCompLinks = () => {}, setCompPropType = v => { compPropType = v; };
  /* Approved-state precondition: pin restore only carries an
     approved trio (r15 snapshot blanks unapproved). */
  const compValuationApproved = () => true;
  const compUnapprovedHoldHtml = () => '<div>hold</div>';
  const compAddrSameHouse = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  const compExact3EvidenceAssertable = () => true;
  const compClearServerApproved = () => {};
  const compAuditAdopt = (a, t) => t || null;
  const renderCompInsights = () => {}, renderCompMortgage = () => {}, renderCompList = () => {};
  const calcComp = () => {}, renderCompMap = () => {}, updateQuickOfferResult = () => {};
  const compDeriveVerification = () => null; /* restore v8 dep */
  document.getElementById('compListAddr').value = HILLSIDE;
  document.getElementById('compARV').value = '139227';
  document.getElementById('compListStatus').value = 'not-listed';
  document.getElementById('compMortAmt').value = '50000';
  document.getElementById('compMortLender').value = 'Test Bank';
  document.getElementById('compSubjectCard').innerHTML = '<b>subject</b>';
  document.getElementById('compSubjectCard').style.display = 'block';
  const fieldsDecl = idx.match(/const COMP_PERSIST_FIELDS = \[[^\]]*\];/)[0];
  const src = fieldsDecl + 'let compRestoring = false;'
    + extractFn(idx, 'compHashFor') + extractFn(idx, 'compPersistState') + extractFn(idx, 'compRestoreState');
  const api = eval(src + '; ({ compPersistState, compRestoreState })');
  api.compPersistState();
  assert.ok(location.hash.startsWith('#comps/'), 'hash set: ' + location.hash);
  /* Simulate Buyer Match return / reload: wipe live state + fields. */
  compRows = []; compPicks = []; compLoadedAddr = ''; compHeadlineArv = 0; compCanonicalArv = 0;
  compMortDetail = null; compMortSource = '';
  document.getElementById('compARV').value = '131000'; /* the $131k avg re-read */
  document.getElementById('compListStatus').value = '';
  document.getElementById('compMortAmt').value = '';
  assert.strictEqual(api.compRestoreState(), true);
  assert.strictEqual(compRows.length, 79, 'verified table back');
  assert.strictEqual(compHeadlineArv, 0, 'restored headline blank — re-earn fresh, never $131k avg');
  assert.strictEqual(compCanonicalArv, 0, 'restored canonical blank');
  assert.strictEqual(document.getElementById('compARV').value, '', 'restored ARV field blank until fresh server approval');
  assert.strictEqual(document.getElementById('compListStatus').value, 'not-listed', 'fields back');
  assert.strictEqual(document.getElementById('compMortAmt').value, '50000', 'mortgage back');
  assert.strictEqual(compMortDetail.lender, 'Test Bank');
});

/* --- golden 2224 unchanged --- */
check('golden 2224 $110,900 / $56,630 / $39,641 unchanged', () => {
  const gem = require('./netlify/functions/gemini-comps.js')._test;
  const s = { address: '2224 W 44th St, Jacksonville, FL 32209', beds: 2, baths: 1, sqft: 888 };
  const seed = gem.seedHeadline(s);
  const fed = seed.anchors.map(a => Object.assign({}, a, { distance: 0.2, exactMatch: true, kind: 'best' }));
  const det = gem.applyHeadlineLock(s, gem.deterministicComps(s, fed, null), seed);
  assert.strictEqual(det.arv, 110900);
  const m = gem.offerMath(det.arv, 30000);
  assert.strictEqual(m.mao, 56630); assert.strictEqual(m.lao, 39641);
});

console.log('\n' + pass + '/' + (pass + fail) + ' passed');
process.exit(fail ? 1 : 0);
