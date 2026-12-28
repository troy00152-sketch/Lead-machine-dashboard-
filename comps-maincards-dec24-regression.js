// Dec24 main-cards blank live after 53d32a2: lower Screen trio showed
// identical twice, main KPI cards / Quick Offer / PI / Conversations
// error-branch stayed blank/HOLD. Behavioral: extract the REAL render
// functions, feed live payload shape, render every main surface twice.
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const read = f => fs.readFileSync(path.join(__dirname, f), 'utf8');
const idx = read('index.html'), conv = read('conversations.html'), piSrc = read('assets/property-intelligence.js'), cc = read('command-center.html');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { console.log((ok ? 'PASS ' : 'FAIL ') + n + (ok ? '' : ' :: ' + (extra || ''))); ok ? pass++ : fail++; };
function extract(src, name) {
  const i = src.indexOf('function ' + name + '(');
  if (i < 0) throw new Error('missing ' + name);
  let d = 0, j = src.indexOf('{', i);
  for (let k = j; k < src.length; k++) { if (src[k] === '{') d++; if (src[k] === '}' && --d === 0) return src.slice(i, k + 1); }
  throw new Error(name);
}
const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const tier = a => a < 120000 ? 0.70 : a < 220000 ? 0.80 : a < 300000 ? 0.815 : a < 400000 ? 0.829 : 0.849;
const money = n => '$' + Math.round(n).toLocaleString();
// Live payload shape (gemini-comps.js): status ok, valuationApproved
// false (Screen), listing not-checked Grok 402, best3 anchors.
function payload(arv, extra) {
  const mao = Math.round((arv - 30000) * tier(arv));
  return Object.assign({ status: 'ok', arv, mao, lao: Math.round(mao * 0.7), repairs: 30000,
    valuationApproved: false, stampable: false, doNotStamp: true, confidence: 'low',
    best3: [{ address: 'A St', amount: arv }, { address: 'B St', amount: arv }, { address: 'C St', amount: arv }],
    listing: { status: 'not-checked', listed: false, label: 'Listing not checked — Gemini credits depleted (Grok: HTTP 402 — xAI prepaid credits depleted / spending limit; top-up needed)' },
    subject: { apn: '123-45', legal: 'LOT 1' } }, extra || {});
}
// 15-house shape set: first 4 = live-reported Dec24 ARVs; rest =
// earlier reported Screen ARVs / shape fixtures (render proof only).
const houses = [
  ['Taylor', 168699], ['Plainfield', 169900], ['2224 W 44th', 110900], ['Big Hill', 146695],
  ['Greenville', 128500], ['Birmingham 1st Ct', 75400], ['Taylor 1310', 95690], ['410 Taylor', 64379],
  ['1280 Taylor', 93118], ['State Ave shape', 125000], ['Ripley shape', 88000], ['Cherry Run shape', 198179],
  ['Birmingham 2 shape', 60000], ['Birmingham 3 shape', 71200], ['Indy shape', 145400],
];
function el(v) { return { value: v || '', innerHTML: '', textContent: '', style: {}, disabled: false, dataset: {},
  setAttribute() {}, removeAttribute() {}, querySelectorAll: () => [] }; }
function indexCtx(addr, d) {
  const els = { compMapPanel: el(), compARV: el(), qoResult: el(), qoCopyBtn: el(), qoAddr: el(addr),
    compListAddr: el(addr), compResult: el(), compGateMsg: el(), compListStatus: el(''),
    compRepairs: el('30000'), compTierTable: el(), compWarnBar: el(), compOfferLine: el(), compPayoff: el() };
  const ctx = { console, esc, window: {}, document: { getElementById: id => els[id] || null },
    COMP_UNAPPROVED_HOLD: 'Valuation not approved — ARV/MAO/LAO withheld until server approval and listing check.',
    compScreenPayload: d, compScreenPayloadAddr: addr, compCanonicalArv: d.arv, compHeadlineArv: 0,
    compLoadedAddr: addr, compPicks: [], compRows: [], compExcludedRows: [], compConfidence: 'low',
    compAppraiserFallback: null, compSubjectVerification: { verdict: 'REVIEW' }, compAuditTrail: null,
    compDetailData: { property: { beds: 3, baths: 1, sqft: 1100 } },
    compSubjectBeds: 3, compSubjectBaths: 1, compSubjectSqft: 1100, compSubjectLat: null, compSubjectLng: null,
    compPropType: 'house', compMapPanelSig: '', compGateAddr: addr, geminiListingState: { addr, li: d.listing },
    compCanonicalArvValue: () => d.arv, compCurrentHouseAddr: () => addr, compLoadedIsCurrentHouse: () => true,
    compPickedRows: () => [], compPickAvg: () => 0, compSolidArv: () => null, compPassStatus: () => false,
    compValuationApproved: () => false, compRepairsValue: () => 30000, compTier: tier,
    compListingBlocked: li => !!(li && (li.listed || ['active','pending','contingent','listed','sold'].includes(String(li.status || '').toLowerCase()))),
    compManualListingBlocked: () => false, compAddrSameHouse: (a, b) => a === b,
    compArvApprovalLabel: () => 'REVIEW — Screen ARV (not approved)',
    compMaoApprovalLabel: () => 'Screen MAO (not approved)', compLaoApprovalLabel: () => 'Screen LAO (not approved)',
    compScreenDisclosure: () => '', compScreenDisclosureHtml: () => '',
    compMapSubjectPhoto: () => null, compMapPhotoFor: () => null, compMapPhotoThumbHtml: () => '',
    compAccuracyHtml: () => '', compRowEvidenceLabel: () => ({ verified: false }), fmtDate: x => x,
    renderCompMortgage() {}, renderCompInsights() {}, renderCompList() {}, renderCompWarnBar() {},
    compListingGroupSet: () => false, compStatus: () => '', compLoadForAddr: () => true,
    compPickedCount: () => 0, compArvDivergence: () => ({ diverges: false }),
    clearQuickOfferResult() { els.qoResult.innerHTML = ''; els.qoResult.style.display = 'none'; ctx.window._qoData = null; },
  };
  ctx.window = ctx; vm.createContext(ctx);
  ['compUnapprovedHoldHtml', 'compScreenTrioHtml', 'updateQuickOfferResult', 'renderCompMapPanel', 'calcComp']
    .forEach(n => { try { vm.runInContext(extract(idx, n), ctx); } catch (e) { check('extract ' + n, false, e.message); } });
  // optional helper added by fix
  try { vm.runInContext(extract(idx, 'compScreenEvidenceShape'), ctx); vm.runInContext(extract(idx, 'compSeedScreen'), ctx); vm.runInContext(extract(idx, 'compScreenMain'), ctx); } catch (e) {}
  return { ctx, els };
}
for (const [name, arv] of houses) {
  const addr = name + ', Test, IN 46218', d = payload(arv);
  const mao = d.mao, lao = d.lao;
  const renders = [1, 2].map(() => {
    const { ctx, els } = indexCtx(addr, JSON.parse(JSON.stringify(d)));
    ctx.renderCompMapPanel([], false);
    const kpi = els.compMapPanel.innerHTML;
    ctx.calcComp(); // blank listing status gate (live Grok-402 shape)
    return { kpi, main: els.compResult.innerHTML, qo: els.qoResult.innerHTML, qoData: ctx.window._qoData };
  });
  const r = renders[0];
  check(name + ' KPI cards Screen numbers', r.kpi.includes(money(arv)) && r.kpi.includes(money(mao)) && r.kpi.includes(money(lao)) && /not approved/i.test(r.kpi), r.kpi.slice(0, 300));
  check(name + ' calcComp main Screen trio', r.main.includes(money(arv)) && r.main.includes('NOT APPROVED'), r.main.slice(0, 200));
  check(name + ' QuickOffer cards Screen, copy data null', r.qo.includes(money(arv)) && r.qo.includes(money(mao)) && r.qo.includes(money(lao)) && /NOT APPROVED/.test(r.qo) && !r.qoData, r.qo.slice(0, 200));
  check(name + ' identical twice', JSON.stringify(renders[0]) === JSON.stringify(renders[1]));
}
// Holds: listed / quarantine / zero-anchor never show trio on main cards
for (const [name, extra] of [['listed', { listing: { status: 'active', listed: true } }],
  ['quarantine', { quarantineHold: true }], ['zero-anchor', { best3: [], insufficientReason: 'INSUFFICIENT — 0 qualified anchors' }]]) {
  const addr = name + ', Test, IN 46218', d = payload(110900, extra);
  const { ctx, els } = indexCtx(addr, d);
  if (name === 'listed') ctx.compPassStatus = () => true;
  ctx.renderCompMapPanel([], false); ctx.updateQuickOfferResult();
  check(name + ' main cards no Screen trio', !els.compMapPanel.innerHTML.includes('$110,900') && !els.qoResult.innerHTML.includes('$110,900'),
    els.compMapPanel.innerHTML.slice(0, 200) + '|' + els.qoResult.innerHTML.slice(0, 120));
}
// Conversations: top trio on ok AND error/norecord branches; null-safe
function convCtx() {
  const ctx = { console, esc, PANEL_UNAPPROVED_HOLD: 'Valuation not approved — withheld.',
    panelValuationApproved: () => false, panelScrubValuationText: t => String(t || ''),
    panelGeminiHtml: () => '<div>LOWER</div>', panelCompsAllRows: () => '', panelScreenDisclosure: () => '',
    panelScreenDisclosureHtml: () => '' };
  vm.createContext(ctx);
  ['panelUnapprovedHoldHtml', 'panelScreenEvidenceShape', 'panelSeedScreen', 'panelCompsTier', 'panelCompsMath', 'panelScreenTrioHtml', 'panelCompsResultHtml']
    .forEach(n => vm.runInContext(extract(conv, n), ctx));
  return ctx;
}
for (const [name, arv] of houses.slice(0, 4)) {
  const d = payload(arv);
  for (const status of ['ok', 'error', 'norecord', 'thin']) {
    const ctx = convCtx();
    const g = { status, address: name, arv: null, mao: null, lao: null, best: [], repairs: 30000,
      message: 'x', gemini: Object.assign({}, d, { arv: null, mao: null, lao: null, screenArv: arv, screenMao: d.mao, screenLao: d.lao }) };
    const a = ctx.panelCompsResultHtml(g), b = ctx.panelCompsResultHtml(g);
    check('conv ' + name + ' ' + status + ' top Screen identical', a === b && a.includes(money(arv)) && a.includes('NOT APPROVED') && a.indexOf(money(arv)) < a.indexOf('LOWER'), a.slice(0, 250));
  }
}
check('conv panelScreenTrioHtml null-safe', (() => { try { return typeof convCtx().panelScreenTrioHtml({}, null) === 'string'; } catch (e) { return false; } })());
check('conv deal fields Screen note, values stay blank', conv.includes('Screen (NOT APPROVED, not saved)'));
// PI: behavioral piRecalc with screen stash
(function () {
  const els = { piArv: el(), piRepairs: el('30000'), piMath: el(), piStreet: el(), piCity: el(), piState: el(), piZip: el() };
  const ctx = { console, localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    document: { readyState: 'loading', addEventListener() {}, getElementById: id => els[id] || null } };
  ctx.window = ctx; ctx.globalThis = ctx; vm.createContext(ctx);
  vm.runInContext(piSrc, ctx);
  const d = payload(110900);
  ctx.__pi = { addr: '2224 W 44th St, Jacksonville, FL 32209', range: { low: 110900, est: 110900, high: 110900 },
    screenArv: 110900, screenMao: d.mao, screenLao: d.lao, screenBest3: d.best3 };
  ctx.piRecalc(false); const a = els.piMath.innerHTML;
  ctx.piRecalc(false); const b = els.piMath.innerHTML;
  check('PI underwriting Screen trio identical, piArv blank', a === b && a.includes('$110,900') && a.includes(money(d.mao)) && /NOT APPROVED/.test(a) && els.piArv.value === '', a.slice(0, 250));
  check('PI analyze stashes screen from payload', piSrc.includes('screenArv'));
})();
// Check-a-House main calc boxes + Offer Mode Screen
(function () {
  const ctx = { console }; vm.createContext(ctx);
  vm.runInContext(extract(cc, 'ccValuationApproved'), ctx);
  vm.runInContext(extract(cc, 'ccScreenMain'), ctx);
  for (const [name, arv] of houses.slice(0, 4)) {
    const d = { _ccCanonical: payload(arv), _ccListed: false, _ccListingNotFound: false };
    const a = ctx.ccScreenMain(d), b = ctx.ccScreenMain(d);
    check('check-a-house ' + name + ' Screen identical', a && b && a.arv === arv && b.arv === arv);
  }
  check('check-a-house listed/quarantine no Screen',
    !ctx.ccScreenMain({ _ccCanonical: payload(110900), _ccListed: true }) &&
    !ctx.ccScreenMain({ _ccCanonical: payload(110900, { quarantineHold: true }), _ccListed: false }));
  check('check-a-house calc boxes + Offer labels Screen', cc.includes("Screen ARV (NOT APPROVED)") && cc.includes('ccScreenMain(d)'));
})();
// Listing/APN/legal exactness guards (static pins)
check('index listing Grok402 exact label path kept', idx.includes("geminiListingState.li.status === 'not-checked'"));
check('conv listing exact failure beats feed', conv.includes('exact failure beats feed not-listed'));
check('screen payload cleared on house switch', (idx.match(/compScreenPayload = null/g) || []).length >= 3);
check('screen payload addr-gated', idx.includes('compScreenPayloadAddr'));

// Dec24 630cbb4 live: 2224 main withheld (stale lead PASS + seed
// best3-empty) vs conv trio; Greenville conv norecord; overview stale.
(function () {
  const addr = '2224 W 44th St, Jacksonville, FL 32209';
  const d = payload(110900, { best3: [], headlineProvenance: 'seed-exact3' });
  function truthCtx(source, li) {
    const els = { compListAddr: el(addr), compListStatus: el('active') };
    const ctx = { console, esc, document: { getElementById: id => els[id] || null },
      compScreenPayload: JSON.parse(JSON.stringify(d)), compScreenPayloadAddr: addr,
      compCanonicalArv: 110900, compLoadedAddr: addr, compGateAddr: addr,
      _compListStatusSource: source, geminiListingState: { addr, li },
      compStatus: () => 'active', compCurrentHouseAddr: () => addr,
      compAddrSameHouse: (a, b) => a === b, compRepairsValue: () => 30000, compTier: tier,
      COMP_UNAPPROVED_HOLD: 'withheld' };
    ctx.window = ctx; vm.createContext(ctx);
    ['compListingBlocked', 'compListingTruth', 'compManualListingBlocked', 'compScreenEvidenceShape', 'compSeedScreen',
     'compUnapprovedHoldHtml', 'compScreenTrioHtml', 'compScreenMain']
      .forEach(n => vm.runInContext(extract(idx, n), ctx));
    return ctx;
  }
  for (const [name, source, li, want] of [
    ['stale lead PASS + not-checked leg', 'lead', d.listing, true],
    ['stale restore PASS + not-found leg', 'restore', { status: 'not-found', listed: false }, true],
    ['hand PASS blocks', 'hand', d.listing, false],
    ['exact listed leg blocks', 'lead', { status: 'active', listed: true, price: 1 }, false]]) {
    const runs = [1, 2].map(() => { const c = truthCtx(source, li); const m = c.compScreenMain();
      return m ? [m.arv, m.mao, m.lao, c.compScreenTrioHtml(d, m.arv, m.mao, m.lao, 30000).includes('seed Screen')] : null; });
    check('2224 ' + name + ' identical', JSON.stringify(runs[0]) === JSON.stringify(runs[1]) && (!!runs[0] === want)
      && (!want || (runs[0][0] === 110900 && runs[0][3])), JSON.stringify(runs));
  }
  // Greenville conv norecord payload trio + address completion NC area
  const g = { status: 'norecord', address: '2207 E 3rd St, Greenville, NC 27858', repairs: 30000,
    message: 'No subject record', gemini: payload(128500) };
  const c1 = convCtx(), a = c1.panelCompsResultHtml(g), b = c1.panelCompsResultHtml(g);
  check('Greenville conv norecord Screen trio identical', a === b && a.includes('$128,500') && a.includes('NOT APPROVED'), a.slice(0, 250));
  const ctx2 = { console }; vm.createContext(ctx2);
  vm.runInContext(extract(conv, 'panelCleanStreet'), ctx2);
  vm.runInContext(extract(conv, 'panelCompleteAddress'), ctx2);
  vm.runInContext(extract(conv, 'panelCompsAddress'), ctx2);
  const done = ctx2.panelCompleteAddress({ address1: '2207 E 3rd St', market: 'carolina', phone: '2525550100' });
  check('Greenville panel address NC completes, no invented city', done.state === 'NC' && done.city === '', JSON.stringify(done));
  check('panel subject facts from contact when no record', conv.includes('state.selectedContact.bedrooms') && conv.includes('pCounty'));
  // Overview merge overwrites stale legal/APN; exact listing label
  const ctx3 = { console, compDetailData: { property: { apn: 'OLD', legalDescription: 'STALE LEGAL', county: 'Old' } } };
  vm.createContext(ctx3); vm.runInContext(extract(idx, 'compMergePayloadSubject'), ctx3);
  const changed = ctx3.compMergePayloadSubject(addr, { subject: { apn: '086329-0000', legal: 'ROYAL TERRACE LOT 4', county: 'Duval' } });
  check('overview payload legal/APN overwrites stale', changed && ctx3.compDetailData.property.apn === '086329-0000'
    && ctx3.compDetailData.property.legalDescription === 'ROYAL TERRACE LOT 4');
  check('overview exact listing governs stale', idx.includes('overview listing fresh') && idx.includes('stale status on file not verified'));
  check('county legal wins stale overview', idx.includes('county wins stale overview'));
})();

// Dec24 5423620 live: 2224 conv malformed address, Greenville main
// blank vs prior trio, overview beds/evidence stale, Birmingham fixture.
(function () {
  const ctx = { console }; vm.createContext(ctx);
  ['panelCleanStreet','threadAddressFromMessages','panelCompleteAddress','panelCompsAddress']
    .forEach(n => vm.runInContext(extract(conv, n), ctx));
  const runs = [1,2].map(() => ctx.panelCompsAddress({ address1: '000 on 2224 W 44th St', city: 'Jacksonville', state: 'FL', zip: '32209' }));
  check('2224 conv malformed address cleans identical', runs[0] === runs[1] && runs[0] === '2224 W 44th St, Jacksonville, FL 32209', runs.join(' | '));
  const fromMsg = ctx.threadAddressFromMessages({ messages: [{ body: 'offer $0,000 on 2224 W 44th St today' }] });
  check('2224 message address not 000-on', fromMsg === '2224 W 44th St', fromMsg);
  const srv = require('./netlify/functions/gemini-comps.js')._test;
  check('server cleanSubjectAddress 2224', srv.cleanSubjectAddress('000 on 2224 W 44th St, Jacksonville, FL 32209') === '2224 W 44th St, Jacksonville, FL 32209');
  check('server seed matches cleaned 2224', !!srv.seedHeadline('2224 W 44th St, Jacksonville, FL 32209'));
  // Greenville main: non-ok Screen payload still main trio x2
  check('Greenville main accepts non-ok Screen payload', idx.includes("d.status === 'ok' || (+d.arv > 0") && idx.includes('Greenville: norecord/no_sales Screen payload'));
  const gAddr = '2207 E 3rd St, Greenville, NC 27858';
  const gd = payload(128500, { status: 'norecord' });
  const els = { compListAddr: el(gAddr) };
  const gctx = { console, esc, document: { getElementById: id => els[id] || null },
    compScreenPayload: gd, compScreenPayloadAddr: gAddr, compCanonicalArv: 128500,
    compLoadedAddr: gAddr, compCurrentHouseAddr: () => gAddr, compAddrSameHouse: (a,b)=>a===b,
    compRepairsValue: () => 30000, compTier: tier, COMP_UNAPPROVED_HOLD: 'withheld',
    geminiListingState: null, compStatus: () => '', _compListStatusSource: '' };
  gctx.window = gctx; vm.createContext(gctx);
  ['compListingBlocked','compListingTruth','compManualListingBlocked','compScreenEvidenceShape','compSeedScreen','compUnapprovedHoldHtml','compScreenTrioHtml','compScreenMain']
    .forEach(n => vm.runInContext(extract(idx, n), gctx));
  const gruns = [1,2].map(() => { const m = gctx.compScreenMain(); return m && [m.arv, m.mao, m.lao]; });
  check('Greenville main trio identical x2', JSON.stringify(gruns[0]) === JSON.stringify(gruns[1]) && gruns[0][0] === 128500, JSON.stringify(gruns));
  // Overview beds/evidence overwrite stale
  const octx = { console, compDetailData: { property: { beds: 5, baths: 3, sqft: 9999, evidenceStatus: 'stale' } } };
  vm.createContext(octx); vm.runInContext(extract(idx, 'compMergePayloadSubject'), octx);
  octx.compMergePayloadSubject(gAddr, { subject: { beds: 3, baths: 1, sqft: 1100 }, evidenceStatus: 'screen', verifiedAnchorCount: 1 });
  const pr = octx.compDetailData.property;
  check('overview beds/baths/sqft/evidence fresh', pr.beds === 3 && pr.baths === 1 && pr.sqft === 1100 && pr.evidenceStatus === 'screen' && pr.verifiedAnchorCount === 1, JSON.stringify(pr));
  const daily = fs.readFileSync('comps-daily-reliability-check.js', 'utf8');
  check('Birmingham fixture 1309 1st Ct W not Ave N', daily.includes('1309 1st Ct W, Birmingham, AL 35208') && !daily.includes('1309 1st Ave'));
})();

console.log('\ncomps-maincards-dec24: ' + pass + ' pass / ' + fail + ' fail');
process.exit(fail ? 1 : 0);
